/**
 * «دفتر روزنامه» — the DB-touching half.
 *
 * One query builder serves the screen's page, the export's complete result and
 * the filter pickers, so «خروجی کامل» can never answer a different question
 * than the list above it. The rules it applies (what a valid filter is, what a
 * cursor means, how an exact BIGINT total is summed) are the framework-free
 * `journal-filters.ts`; this module only turns them into SQL.
 *
 * DB-touching, so per repo convention it has no direct unit test — its rules
 * are tested through `journal-filters.test.ts`, its route through
 * `src/app/api/ledger/entries/route.test.ts`, and its behaviour end to end
 * through `integration/manual-journal.integration.test.ts`.
 */
import { query } from "./db";
import { resolveBusinessBranding } from "./business-branding";
import { fiscalYearLabelForIsoDate } from "./voucher-numbering-service";
import { documentTypeForSourceType, parseVoucherNumber } from "./voucher-numbering";
import {
  encodeJournalCursor,
  JOURNAL_EXPORT_ROW_CAP,
  journalEntryTotalText,
  type JournalFilters,
} from "./journal-filters";
import { DIMENSION_KINDS, type DimensionKind } from "./accounting-dimensions";
import { journalMemoSearchAliases } from "./journal-memo";

/** One attribution a line carries (issue #868), labelled so the journal can show it. */
export interface JournalLineDimension {
  kind: DimensionKind;
  valueId: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface JournalLineRecord {
  entryId: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  financialAccount?: { id: string; name: string; bankName: string | null; terminalNumber: string | null } | null;
  /** Exact Rial, as a decimal string — `journal_lines.debit` is BIGINT. */
  debit: string;
  credit: string;
  /**
   * Multicurrency (issue #863): the foreign side of the leg, in minor units of
   * the entry's transaction currency. Both zero on a base-only leg (an FX
   * gain/loss line) and on every pre-multicurrency line.
   */
  foreignDebit: string;
  foreignCredit: string;
  /** The party a foreign receivable/payable leg belongs to, when attributed. */
  partyId: string | null;
  /** Empty for a line that carries no attribution — most lines (issue #868). */
  dimensions: JournalLineDimension[];
}

/**
 * A journal document with the audit metadata the model already carries.
 *
 * The compact list shows a handful of these; the rest are what the entry's
 * detail panel exists to answer — "which branch", "which source document",
 * "who reversed it and when". They were in the table all along and the screen
 * simply never returned them.
 */
export interface JournalEntryRecord {
  voucherNumber?: string | null;
  voucherReference?: string | null;
  id: string;
  entryDate: string;
  postedAt: string;
  memo: string | null;
  sourceType: string | null;
  sourceId: string | null;
  locationId: string | null;
  locationName: string | null;
  projectId: string | null;
  projectName: string | null;
  createdBy: string | null;
  createdByName: string | null;
  /** Set on a reversing document: the original it reverses. */
  reversesEntryId: string | null;
  /** Set on an original that has been reversed: the reversing document. */
  reversedByEntryId: string | null;
  reversedAt: string | null;
  reversedBy: string | null;
  reversedByName: string | null;
  /** Exact Rial, as a decimal string: by double entry, the sum of the debit column. */
  totalDebit: string;
  /**
   * Multicurrency snapshot (issue #863) — null currency means a base-only
   * entry. A foreign entry carries the currency, the frozen rate (row id and
   * value), the base it converted into, the rounding policy version and the
   * base-rial rounding delta it absorbed.
   */
  currencyCode: string | null;
  baseCurrencyCode: string | null;
  exchangeRateId: string | null;
  exchangeRate: string | null;
  roundingVersion: number | null;
  roundingDelta: string | null;
  lines: JournalLineRecord[];
}

export interface JournalPage {
  entries: JournalEntryRecord[];
  hasMore: boolean;
  /** Opaque boundary for the next page, or `null` when this is the last one. */
  nextCursor: string | null;
  /**
   * The real number of documents the filter matches — not the number loaded.
   * Counted only on the first page (a cursor request already knows it), so the
   * screen can say «۱۲٬۴۰۳ سند» rather than calling a loaded page a total.
   */
  totalCount: number | null;
}

interface EntryRow extends Record<string, unknown> {
  id: string;
  voucher_number: string | null;
  voucher_reference: string | null;
  entry_date: string;
  posted_at: string;
  memo: string | null;
  source_type: string | null;
  source_id: string | null;
  location_id: string | null;
  location_name: string | null;
  project_id: string | null;
  project_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  reverses_entry_id: string | null;
  reversed_by_entry_id: string | null;
  reversed_at: string | null;
  reversed_by: string | null;
  reversed_by_name: string | null;
  total_debit: string;
  currency_code: string | null;
  base_currency_code: string | null;
  exchange_rate_id: string | null;
  exchange_rate: string | null;
  rounding_version: number | null;
  rounding_delta: string | null;
}

interface LineRow extends Record<string, unknown> {
  entry_id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  debit: string;
  credit: string;
  foreign_debit: string;
  foreign_credit: string;
  party_id: string | null;
  financial_account_id: string | null;
  financial_account_name: string | null;
  bank_name: string | null;
  terminal_number: string | null;
  cc_id: string | null;
  cc_code: string | null;
  cc_name: string | null;
  cc_active: boolean | null;
  pc_id: string | null;
  pc_code: string | null;
  pc_name: string | null;
  pc_active: boolean | null;
  dp_id: string | null;
  dp_code: string | null;
  dp_name: string | null;
  dp_active: boolean | null;
  dt_id: string | null;
  dt_code: string | null;
  dt_name: string | null;
  dt_active: boolean | null;
}

/** A line's labelled attributions, in the fixed kind order the screen shows them in. */
function lineDimensionsOf(line: LineRow): JournalLineDimension[] {
  const byKind: Record<DimensionKind, { id: string | null; code: string | null; name: string | null; active: boolean | null }> = {
    cost_center: { id: line.cc_id, code: line.cc_code, name: line.cc_name, active: line.cc_active },
    profit_center: { id: line.pc_id, code: line.pc_code, name: line.pc_name, active: line.pc_active },
    department: { id: line.dp_id, code: line.dp_code, name: line.dp_name, active: line.dp_active },
    detail: { id: line.dt_id, code: line.dt_code, name: line.dt_name, active: line.dt_active },
  };
  const out: JournalLineDimension[] = [];
  for (const kind of DIMENSION_KINDS) {
    const entry = byKind[kind];
    if (entry.id) {
      out.push({ kind, valueId: entry.id, code: entry.code ?? "", name: entry.name ?? "", isActive: entry.active ?? false });
    }
  }
  return out;
}


/**
 * The shared FROM/WHERE, with every filter bound as a parameter.
 *
 * `$1` is always the business — tenancy is a WHERE clause here as well as an
 * RLS policy, the way every other ledger read in this codebase states it.
 */
function journalScope(businessId: string, filters: JournalFilters): { sql: string; args: unknown[] } {
  const args: unknown[] = [
    businessId,
    filters.dateFrom,
    filters.dateTo,
    filters.sourceType,
    filters.q,
    filters.locationId,
    filters.accountId,
    filters.createdBy,
    filters.projectId,
    filters.reversalState,
    filters.entryKind,
    filters.amountMin,
    filters.amountMax,
    filters.entryId,
    // Issue #868: one value per kind, matched on a single line (see JournalFilters.dimensions).
    filters.dimensions?.cost_center ?? null,
    filters.dimensions?.profit_center ?? null,
    filters.dimensions?.department ?? null,
    filters.dimensions?.detail ?? null,
    // Issue #1060: the other spelling of a system memo named by `q` — Persian
    // as displayed ↔ the English rows persisted before the fix, and back.
    // Search runs on the raw stored memo; this only widens the `q` arm below
    // to exact whole-memo equivalents, never to a fragment.
    journalMemoSearchAliases(filters.q),
  ];
  const sql = `FROM journal_entries je
         LEFT JOIN users u ON u.id = je.created_by
         LEFT JOIN locations loc ON loc.id = je.location_id
         LEFT JOIN ai_projects proj ON proj.id = je.project_id
         LEFT JOIN journal_entries rev ON rev.reverses_entry_id = je.id
         LEFT JOIN users ru ON ru.id = je.reversed_by
         LEFT JOIN LATERAL (
           SELECT coalesce(sum(jl.debit), 0)::bigint AS total_debit
             FROM journal_lines jl WHERE jl.entry_id = je.id
         ) totals ON true
        WHERE je.business_id = $1
          AND ($2::date IS NULL OR je.entry_date >= $2::date)
          AND ($3::date IS NULL OR je.entry_date <= $3::date)
          AND ($4::text IS NULL OR je.source_type = $4::text)
          AND (
            $5::text IS NULL
            OR je.memo ILIKE '%' || $5::text || '%'
            OR (je.memo = ANY($19::text[]) AND (je.source_type IS NULL OR je.source_type <> 'manual'))
            OR u.full_name ILIKE '%' || $5::text || '%'
            OR EXISTS (
              SELECT 1 FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
               WHERE jl.entry_id = je.id
                 AND (a.code ILIKE '%' || $5::text || '%' OR a.name ILIKE '%' || $5::text || '%')
            )
          )
          AND ($6::uuid IS NULL OR je.location_id = $6::uuid)
          AND ($7::uuid IS NULL OR EXISTS (
                SELECT 1 FROM journal_lines jl
                 WHERE jl.entry_id = je.id AND jl.account_id = $7::uuid
              ))
          AND ($8::uuid IS NULL OR je.created_by = $8::uuid)
          AND ($9::uuid IS NULL OR je.project_id = $9::uuid)
          AND (
            $10::text IS NULL OR $10::text = 'any'
            OR ($10::text = 'reversal' AND je.reverses_entry_id IS NOT NULL)
            OR ($10::text = 'reversed' AND je.reversed_at IS NOT NULL)
            OR ($10::text = 'none' AND je.reverses_entry_id IS NULL AND je.reversed_at IS NULL)
          )
          AND (
            $11::text IS NULL OR $11::text = 'any'
            OR ($11::text = 'manual' AND je.source_type = 'manual')
            OR ($11::text = 'system' AND (je.source_type IS NULL OR je.source_type <> 'manual'))
          )
          AND ($12::bigint IS NULL OR totals.total_debit >= $12::bigint)
          AND ($13::bigint IS NULL OR totals.total_debit <= $13::bigint)
          AND ($14::uuid IS NULL OR je.id = $14::uuid)
          AND (
            ($15::uuid IS NULL AND $16::uuid IS NULL AND $17::uuid IS NULL AND $18::uuid IS NULL)
            OR EXISTS (
              SELECT 1 FROM journal_lines jl
               WHERE jl.entry_id = je.id
                 AND ($15::uuid IS NULL OR jl.cost_center_id = $15::uuid)
                 AND ($16::uuid IS NULL OR jl.profit_center_id = $16::uuid)
                 AND ($17::uuid IS NULL OR jl.department_id = $17::uuid)
                 AND ($18::uuid IS NULL OR jl.detail_dimension_id = $18::uuid)
            )
          )`;
  return { sql, args };
}

const ENTRY_COLUMNS = `je.id, je.voucher_number, je.voucher_reference, je.entry_date::text AS entry_date, je.posted_at::text AS posted_at, je.memo,
          je.source_type, je.source_id::text AS source_id,
          je.location_id, loc.name AS location_name,
          je.project_id, proj.name AS project_name,
          je.created_by, u.full_name AS created_by_name,
          je.reverses_entry_id, rev.id AS reversed_by_entry_id,
          je.reversed_at::text AS reversed_at, je.reversed_by, ru.full_name AS reversed_by_name,
          totals.total_debit::text AS total_debit,
          je.currency_code, je.base_currency_code,
          je.exchange_rate_id::text AS exchange_rate_id,
          je.exchange_rate::text AS exchange_rate,
          je.rounding_version, je.rounding_delta::text AS rounding_delta`;

/**
 * The journal's stable read order: the document's own date first, then when it
 * was recorded, then its id as the tie-break that makes the tuple unique.
 *
 * A journal is read by document date — an amendment or an imported sale
 * carries the date it happened, so ordering purely by `posted_at` filed it at
 * the top of today instead of on its own day. The accounting dashboard's
 * «اسناد اخیر» still orders by `posted_at`: that list answers "what was entered
 * last", a different question.
 */
const ORDER_BY = "ORDER BY je.entry_date DESC, je.posted_at DESC, je.id DESC";

async function attachLines(entries: EntryRow[]): Promise<JournalEntryRecord[]> {
  if (entries.length === 0) return [];
  const { rows: lines } = await query<LineRow>(
    `SELECT jl.entry_id, jl.account_id, a.code AS account_code, a.name AS account_name,
            jl.debit::text AS debit, jl.credit::text AS credit,
            jl.foreign_debit::text AS foreign_debit, jl.foreign_credit::text AS foreign_credit,
            jl.party_id,
            jl.financial_account_id, fa.name AS financial_account_name, fa.bank_name, fa.terminal_number,
            cc.id AS cc_id, cc.code AS cc_code, cc.name AS cc_name, cc.is_active AS cc_active,
            pc.id AS pc_id, pc.code AS pc_code, pc.name AS pc_name, pc.is_active AS pc_active,
            dp.id AS dp_id, dp.code AS dp_code, dp.name AS dp_name, dp.is_active AS dp_active,
            dt.id AS dt_id, dt.code AS dt_code, dt.name AS dt_name, dt.is_active AS dt_active
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       LEFT JOIN financial_accounts fa ON fa.id = jl.financial_account_id AND fa.business_id = a.business_id
       LEFT JOIN accounting_dimension_values cc ON cc.id = jl.cost_center_id
       LEFT JOIN accounting_dimension_values pc ON pc.id = jl.profit_center_id
       LEFT JOIN accounting_dimension_values dp ON dp.id = jl.department_id
       LEFT JOIN accounting_dimension_values dt ON dt.id = jl.detail_dimension_id
      WHERE jl.entry_id = ANY($1::uuid[]) ORDER BY jl.entry_id, jl.id`,
    [entries.map((e) => e.id)],
  );
  const byEntry = new Map<string, JournalLineRecord[]>();
  for (const line of lines) {
    const list = byEntry.get(line.entry_id) ?? [];
    list.push({
      entryId: line.entry_id,
      accountId: line.account_id,
      accountCode: line.account_code,
      accountName: line.account_name,
      financialAccount: line.financial_account_id && line.financial_account_name ? {
        id: line.financial_account_id, name: line.financial_account_name,
        bankName: line.bank_name, terminalNumber: line.terminal_number,
      } : null,
      debit: line.debit,
      credit: line.credit,
      foreignDebit: line.foreign_debit,
      foreignCredit: line.foreign_credit,
      partyId: line.party_id,
      dimensions: lineDimensionsOf(line),
    });
    byEntry.set(line.entry_id, list);
  }
  return entries.map((row) => {
    const entryLines = byEntry.get(row.id) ?? [];
    return {
      id: row.id,
      voucherNumber: row.voucher_number,
      voucherReference: row.voucher_reference,
      entryDate: row.entry_date,
      postedAt: row.posted_at,
      memo: row.memo,
      sourceType: row.source_type,
      sourceId: row.source_id,
      locationId: row.location_id,
      locationName: row.location_name,
      projectId: row.project_id,
      projectName: row.project_name,
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      reversesEntryId: row.reverses_entry_id,
      reversedByEntryId: row.reversed_by_entry_id,
      reversedAt: row.reversed_at,
      reversedBy: row.reversed_by,
      reversedByName: row.reversed_by_name,
      // The aggregate is authoritative; the fallback keeps a document whose
      // lines failed to load from reading as «۰».
      totalDebit: row.total_debit ?? journalEntryTotalText(entryLines),
      currencyCode: row.currency_code,
      baseCurrencyCode: row.base_currency_code,
      exchangeRateId: row.exchange_rate_id,
      exchangeRate: row.exchange_rate,
      roundingVersion: row.rounding_version,
      roundingDelta: row.rounding_delta,
      lines: entryLines,
    };
  });
}

interface VoucherAudit extends EntryRow {
  proposedByName: string | null;
  proposedAt: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  originalEntryId: string | null;
  originalNumber: string | null;
  reversalNumber: string | null;
}

/** A single scoped read, independent of register dates, paging and journal filters.
 * Do not join evidence here: its metadata and bytes require separate media rights. */
export async function readPostedVoucher(businessId: string, id: string, locations: readonly string[]) {
  const { rows } = await query<VoucherAudit>(
    `SELECT ${ENTRY_COLUMNS}, proposer.full_name AS "proposedByName", je.proposed_at::text AS "proposedAt",
            approver.full_name AS "approvedByName", je.approved_at::text AS "approvedAt",
            original.id AS "originalEntryId", original.voucher_number AS "originalNumber", rev.voucher_number AS "reversalNumber"
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by
       LEFT JOIN users proposer ON proposer.id = je.proposed_by
       LEFT JOIN users approver ON approver.id = je.approved_by
       LEFT JOIN users ru ON ru.id = je.reversed_by
       LEFT JOIN locations loc ON loc.id = je.location_id AND loc.business_id = je.business_id
       LEFT JOIN ai_projects proj ON proj.id = je.project_id AND proj.business_id = je.business_id
       LEFT JOIN journal_entries original ON original.id = je.reverses_entry_id AND original.business_id = je.business_id
          AND (original.location_id IS NULL OR original.location_id = ANY($3::uuid[]))
       LEFT JOIN journal_entries rev ON rev.reverses_entry_id = je.id AND rev.business_id = je.business_id
          AND (rev.location_id IS NULL OR rev.location_id = ANY($3::uuid[]))
       LEFT JOIN LATERAL (SELECT sum(debit) AS total_debit FROM journal_lines WHERE entry_id = je.id) totals ON true
      WHERE je.business_id = $1 AND je.id = $2 AND (je.location_id IS NULL OR je.location_id = ANY($3::uuid[]))`,
    [businessId, id, locations],
  );
  const row = rows[0];
  if (!row) return null;
  const [entry] = await attachLines([row]);
  const branding = await resolveBusinessBranding(businessId, entry.locationId);
  const parsed = parseVoucherNumber(entry.voucherNumber);
  const parties = [...new Set(entry.lines.flatMap(line => line.partyId ? [line.partyId] : []))];
  const names = parties.length ? (await query<{ id: string; name: string }>(
    "SELECT id, name FROM parties WHERE business_id = $1 AND id = ANY($2::uuid[])", [businessId, parties],
  )).rows : [];
  const partyNames = new Map(names.map(p => [p.id, p.name]));
  return {
    ...entry,
    businessName: branding.businessName, logo: branding.logoDataUrl ?? null,
    documentType: parsed?.documentType ?? documentTypeForSourceType(entry.sourceType),
    fiscalYearLabel: parsed?.fiscalYearLabel ?? fiscalYearLabelForIsoDate(entry.entryDate),
    proposedByName: row.proposedByName, proposedAt: row.proposedAt,
    approvedByName: row.approvedByName, approvedAt: row.approvedAt,
    isReversal: entry.reversesEntryId !== null,
    reversesEntryId: row.originalEntryId, originalNumber: row.originalNumber, reversalNumber: row.reversalNumber,
    lines: entry.lines.map(line => ({ ...line, partyName: line.partyId ? partyNames.get(line.partyId) ?? null : null })),
  };
}

export type PostedVoucher = NonNullable<Awaited<ReturnType<typeof readPostedVoucher>>>;

/** One keyset page of the journal, plus the filter's true total on the first page. */
export async function listJournalEntries(
  businessId: string,
  filters: JournalFilters,
): Promise<JournalPage> {
  const { sql, args } = journalScope(businessId, filters);
  const cursorArgs = [
    filters.cursor?.entryDate ?? null,
    filters.cursor?.postedAt ?? null,
    filters.cursor?.id ?? null,
  ];
  const base = args.length;
  // Row comparison against the exact ordering tuple: "strictly older than the
  // last document shown". New postings between pages can no longer shift a row
  // across the boundary the way `OFFSET` let them.
  const keyset = `AND (
      $${base + 1}::date IS NULL
      OR (je.entry_date, je.posted_at, je.id) < ($${base + 1}::date, $${base + 2}::timestamptz, $${base + 3}::uuid)
    )`;
  const { rows } = await query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} ${sql} ${keyset} ${ORDER_BY} LIMIT $${base + 4}`,
    [...args, ...cursorArgs, filters.limit + 1],
  );

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  const last = page[page.length - 1];

  // Counted only when the reader is on the first page: a «بیشتر» request
  // already has the number, and a count over a wide filter is the expensive
  // half of this endpoint.
  let totalCount: number | null = null;
  if (!filters.cursor) {
    const { rows: countRows } = await query<{ total: string }>(`SELECT count(*)::text AS total ${sql}`, args);
    totalCount = Number(countRows[0]?.total ?? "0");
  }

  return {
    entries: await attachLines(page),
    hasMore,
    nextCursor:
      hasMore && last
        ? encodeJournalCursor({ entryDate: last.entry_date, postedAt: last.posted_at, id: last.id })
        : null,
    totalCount,
  };
}

/**
 * The complete filtered result for an export — pagination deliberately
 * ignored, bounded by `JOURNAL_EXPORT_ROW_CAP`.
 */
export async function listJournalEntriesForExport(
  businessId: string,
  filters: JournalFilters,
): Promise<{ entries: JournalEntryRecord[]; truncated: boolean }> {
  const { sql, args } = journalScope(businessId, filters);
  const { rows } = await query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS} ${sql} ${ORDER_BY} LIMIT $${args.length + 1}`,
    [...args, JOURNAL_EXPORT_ROW_CAP + 1],
  );
  const truncated = rows.length > JOURNAL_EXPORT_ROW_CAP;
  return {
    entries: await attachLines(truncated ? rows.slice(0, JOURNAL_EXPORT_ROW_CAP) : rows),
    truncated,
  };
}

export interface JournalFilterOptions {
  sourceTypes: string[];
  locations: { id: string; name: string }[];
  creators: { id: string; name: string }[];
  projects: { id: string; name: string }[];
}

/**
 * The values this business's journal actually contains.
 *
 * Built from the book rather than from the full label table or the whole
 * org chart, for the reason the source-type list was always built this way: a
 * café has never posted a `gold_sale`, and offering fifty codes of which six
 * can match is a worse filter than six that all can. Codes come back raw; the
 * screen labels them through `ledgerSourceLabel`, the one place a code becomes
 * Persian.
 */
export async function listJournalFilterOptions(businessId: string): Promise<JournalFilterOptions> {
  const [sourceTypes, locations, creators, projects] = await Promise.all([
    query<{ source_type: string | null }>(
      `SELECT DISTINCT source_type FROM journal_entries
        WHERE business_id = $1 AND source_type IS NOT NULL ORDER BY source_type`,
      [businessId],
    ),
    query<{ id: string; name: string }>(
      `SELECT DISTINCT loc.id, loc.name
         FROM journal_entries je JOIN locations loc ON loc.id = je.location_id
        WHERE je.business_id = $1 ORDER BY loc.name`,
      [businessId],
    ),
    query<{ id: string; name: string }>(
      `SELECT DISTINCT u.id, u.full_name AS name
         FROM journal_entries je JOIN users u ON u.id = je.created_by
        WHERE je.business_id = $1 ORDER BY u.full_name`,
      [businessId],
    ),
    query<{ id: string; name: string }>(
      `SELECT DISTINCT p.id, p.name
         FROM journal_entries je JOIN ai_projects p ON p.id = je.project_id
        WHERE je.business_id = $1 ORDER BY p.name`,
      [businessId],
    ),
  ]);
  return {
    sourceTypes: sourceTypes.rows.map((r) => r.source_type).filter((s): s is string => !!s),
    locations: locations.rows,
    creators: creators.rows,
    projects: projects.rows,
  };
}
