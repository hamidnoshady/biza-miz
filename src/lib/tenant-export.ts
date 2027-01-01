/**
 * Phase 17 — per-tenant export. The Phase 10 backup system's `pg_dump` is a
 * whole-database artifact with no per-business slicing (documented as a v1
 * assumption in docs/phases/Phase-10-Backup-System.md), and pg_dump has no
 * row-level filter to retrofit one. This builds a per-tenant *logical* dump
 * instead: walk every tenant table, read it inside `withTenant(businessId)`
 * so RLS itself does the filtering (every shape — direct business_id,
 * location_id-via-locations, EXISTS-based child traversal — for free,
 * without re-encoding which shape each table uses), then serialize the
 * result either as restorable SQL (INSERT statements, in dependency order)
 * or as a business-readable Excel workbook (one sheet per table).
 *
 * This is the **export** half of the Phase 17 scope item, and — since issue
 * #807 — the artifact a central deployment writes as a tenant's backup. The
 * other half, replaying this SQL into a live database, is still not built: the
 * dashboard's restore card drives the shared *physical* restore engine
 * (`restore-engine.ts`) and refuses a logical snapshot with
 * `artifact_is_logical_snapshot` rather than pretending to restore it.
 */
import { getBusinessDek } from "./business-keys";
import { query, withTenant } from "./db";
import { decryptOptional } from "./field-crypto";
import { ENCRYPTED_TABLES } from "./encrypted-columns";
import { cellValue } from "./report-export";
import { sheetsToXlsxBuffer } from "./data-transfer/codecs";
import { selfReferencingColumns, sortRowsByParent, tenantTablesInDependencyOrder, listForeignKeys } from "./tenant-tables";

export interface TenantExportTable {
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

/** Columns that only mean something inside the database that wrote them (sync feed positions). */
const TRANSPORT_LOCAL_COLUMNS: Record<string, readonly string[]> = {
  sync_events: ["txid"],
  sync_row_clocks: ["txid"],
};

/**
 * Columns that point at a platform row which is itself never exported.
 *
 * Issue #902 §5: a business's message copy records which library entry it came
 * from (`master_template_id`). The library is platform data in `EXEMPT_TABLES`,
 * so its rows are not in the artifact — and their ids are minted per deployment,
 * which means a kept reference would either dangle or, on restore, collide with
 * whatever entry the target seeded. Dropped like a derived column: the copy keeps
 * its own approved text and its `master_version`, and only loses the pointer.
 */
const PLATFORM_REFERENCE_COLUMNS: Record<string, readonly string[]> = {
  kavenegar_lookup_templates: ["master_template_id"],
};

/**
 * Global-identity secret and personal-PII columns that must never leave the
 * platform in a tenant export or archive (ESH-199 / #1384).
 *
 * `platform_users` is included in logical tenant exports only so `users.platform_user_id`
 * foreign keys remain restorable in a clean database; a business owner must
 * never receive a member's password hash or personal national-ID ciphertext /
 * blind index (which are encrypted under the platform master key, not the
 * business DEK). All three columns are nullable, so omitting them preserves
 * clean-database SQL restore compatibility.
 */
const PLATFORM_SECRET_COLUMNS: Record<string, readonly string[]> = {
  platform_users: ["password_hash", "national_id_ciphertext", "national_id_bidx"],
};

/** Postgres identifiers can't be parameterised; table/column names here come only from information_schema, but validate anyway rather than trust that blindly. */
function assertSafeIdentifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsafe_identifier: ${name}`);
  return name;
}

/** Generated ALWAYS columns, which an explicit INSERT cannot target. */
export async function loadGeneratedColumns(): Promise<Map<string, Set<string>>> {
  // A generated column (e.g. accounts.normal_balance) can't be targeted by
  // an explicit INSERT — Postgres computes it itself from the row's other
  // columns — so it's excluded here up front rather than special-cased per
  // table; any future generated column is handled the same way for free.
  const { rows: generatedRows } = await query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND is_generated = 'ALWAYS'`,
  );
  const generatedByTable = new Map<string, Set<string>>();
  for (const r of generatedRows) {
    if (!generatedByTable.has(r.table_name)) generatedByTable.set(r.table_name, new Set());
    generatedByTable.get(r.table_name)!.add(r.column_name);
  }
  return generatedByTable;
}

/** Columns a tenant export carries for one table (everything except generated/derived columns). */
export function tenantExportColumns(
  name: string,
  fieldNames: readonly string[],
  generatedByTable: Map<string, Set<string>>,
): string[] {
  const generated = generatedByTable.get(name);
  const encrypted = ENCRYPTED_TABLES[name]?.columns ?? [];
  // The ciphertext twins and blind indexes are dropped from the artifact
  // rather than exported: both are meaningless under any other business's
  // key, and a restore that carried them would produce rows whose `_enc`
  // cannot be decrypted while the plaintext beside it is correct — the one
  // state the dual-write window must never be left in. A restored install
  // re-encrypts with `npm run db:encrypt-fields`.
  const derived = new Set(encrypted.flatMap((c) => [c.encColumn, c.bidxColumn].filter(Boolean) as string[]));
  // Migration 0190: a transaction id is a position in *this* database's
  // commit order and means nothing in another. Restored rows take a fresh
  // one from the column default instead of scrambling the target's sync
  // feed order.
  for (const column of TRANSPORT_LOCAL_COLUMNS[name] ?? []) derived.add(column);
  for (const column of PLATFORM_REFERENCE_COLUMNS[name] ?? []) derived.add(column);
  for (const column of PLATFORM_SECRET_COLUMNS[name] ?? []) derived.add(column);
  return fieldNames.filter((c) => !generated?.has(c) && !derived.has(c));
}

/**
 * Decrypt a row's dual-write encrypted columns in place.
 *
 * Phase 24 Wave 3 — the export has to decrypt. A `SELECT *` on an encrypted
 * table otherwise dumps a `bytea` blob where the customer's phone should be:
 * unreadable in the Excel workbook, and unrestorable from the SQL on any
 * install that does not hold this business's key. Owner-only is already the
 * highest bar in the application, and Wave 1's `?encrypt=1` protects the
 * resulting *file* — that is where the confidentiality of an export lives, not
 * in shipping ciphertext nobody can open.
 */
export function decryptTenantExportRow(
  name: string,
  row: Record<string, unknown>,
  dek: Buffer | null,
): void {
  for (const col of ENCRYPTED_TABLES[name]?.columns ?? []) {
    row[col.column] = decryptOptional(row[col.encColumn] as string, dek, (row[col.column] as string) ?? null);
  }
}

/**
 * Reads every row belonging to `businessId` from every tenant table. RLS
 * (running as the caller's own tenant scope) is what actually restricts each
 * SELECT — this never has to know which of the RLS shapes any given table
 * uses. Empty tables are omitted.
 *
 * NOTE: this materialises the whole business in memory for interactive
 * SQL/XLSX exports; the scheduled backup path uses the bounded streaming
 * writer in `tenant-archive-writer.ts` instead.
 */
export async function exportTenantData(businessId: string): Promise<TenantExportTable[]> {
  const [order, edges] = await Promise.all([tenantTablesInDependencyOrder(), listForeignKeys()]);
  const selfRefs = selfReferencingColumns(edges);

  return withTenant(businessId, async () => {
    const generatedByTable = await loadGeneratedColumns();
    const dek = await getBusinessDek(businessId);

    const out: TenantExportTable[] = [];
    for (const name of order) {
      const safeName = assertSafeIdentifier(name);
      const { rows, fields } = await query(`SELECT * FROM "${safeName}"`);
      if (rows.length === 0) continue;
      const parentColumn = selfRefs.get(name);
      const orderedRows = parentColumn ? sortRowsByParent(rows, "id", parentColumn) : rows;
      for (const row of orderedRows) decryptTenantExportRow(name, row, dek);
      const columns = tenantExportColumns(name, fields.map((f) => f.name), generatedByTable);
      out.push({ name, columns, rows: orderedRows });
    }
    return out;
  });
}

/**
 * Postgres's own `'{a,b}'` array-literal text format — used instead of
 * `ARRAY[...]` because `ARRAY[]` (an empty array, e.g. invitations'
 * default `location_ids`) can't be typed without a cast, while `'{}'` parses
 * fine via assignment cast into any array column type, same as every other
 * scalar value here.
 */
function arrayLiteral(values: unknown[]): string {
  const elements = values.map((v) => {
    if (v === null || v === undefined) return "NULL";
    return `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  });
  return `'{${elements.join(",")}}'`;
}

/** A single value as a literal Postgres understands in an INSERT, relying on assignment casts (text -> uuid/timestamptz/jsonb/etc.) for anything beyond the JS-visible type. */
export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return String(value);
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (Array.isArray(value)) return arrayLiteral(value);
  if (typeof value === "object") return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Renders an export as a restorable SQL script: one INSERT per row, tables and (within a self-referencing table) rows in dependency order, wrapped in one transaction. */
export function tenantDataToSql(tables: TenantExportTable[]): string {
  const lines: string[] = [
    "-- Per-tenant data export (Phase 17). Restore into an already-migrated,",
    "-- otherwise-empty database — this carries data only, no schema.",
    "BEGIN;",
    // Business-rule triggers (e.g. "an order's items can't change once it's
    // no longer open") police live mutations — every row here already passed
    // through them once, in whatever order produced this exact final state,
    // before export. Replaying that state can hit them anyway (a completed
    // order's items, restored after the order itself, momentarily look like
    // an edit to a closed order). `session_replication_role = replica` is the
    // standard mechanism logical replication itself uses to skip ordinary
    // triggers during a data load; SET LOCAL keeps it scoped to this
    // transaction, reverting automatically on COMMIT or ROLLBACK.
    "SET LOCAL session_replication_role = replica;",
  ];
  for (const table of tables) {
    const safeName = assertSafeIdentifier(table.name);
    const columnList = table.columns.map((c) => `"${assertSafeIdentifier(c)}"`).join(", ");
    for (const row of table.rows) {
      const values = table.columns.map((c) => sqlLiteral(row[c])).join(", ");
      // OVERRIDING SYSTEM VALUE: several tables (stock_movements, journal_lines,
      // audit_log, ...) use `bigint GENERATED ALWAYS AS IDENTITY`, which refuses
      // an explicit id without this clause. Harmless (a no-op) on every other
      // table, so it's simplest to always include it rather than special-case
      // which tables need it.
      lines.push(`INSERT INTO "${safeName}" (${columnList}) OVERRIDING SYSTEM VALUE VALUES (${values});`);
    }
  }
  lines.push("COMMIT;");
  return lines.join("\n");
}

/**
 * Renders an export as one Excel workbook, one sheet per non-empty table.
 *
 * The workbook itself is built by the platform's one XLSX writer
 * (`data-transfer/codecs.ts`); this function's job is only the projection —
 * which sheets, which columns, and each cell through `cellValue`. It used to
 * carry its own `ExcelJS` loop, identical to the report exporter's except for
 * the details each had drifted on (sheet-name sanitisation, the empty-workbook
 * case). One writer, one set of those decisions.
 */
export async function tenantDataToXlsxBuffer(tables: TenantExportTable[]): Promise<Buffer> {
  return sheetsToXlsxBuffer(
    tables.map((table) => ({
      name: table.name,
      columns: table.columns.map((column) => ({ key: column, label: column })),
      rows: table.rows.map((row) =>
        Object.fromEntries(table.columns.map((column) => [column, cellValue(row[column])])),
      ),
    })),
  );
}
