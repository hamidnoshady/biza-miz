/**
 * Bounded streaming writer for a managed tenant backup archive.
 *
 * The nightly central snapshot used to materialise every tenant table in JS
 * memory (`SELECT *` → array of rows → archive object → giant JSON string),
 * which OOMed the serving process when a business had a large
 * `integration_wp_content` mirror. This writer walks one table at a time in
 * small keyset-paginated batches (by `ctid`, inside one REPEATABLE READ
 * snapshot), normalizes each row and streams it to disk, yielding to the
 * event loop between batches. Only one batch of rows is ever live in memory.
 */
import type { WriteStream } from "node:fs";
import { createTenantArchiveOutput } from "./tenant-archive-output";
import { query, withTenantTransaction } from "./db";
import { getBusinessDek } from "./business-keys";
import {
  decryptTenantExportRow,
  loadGeneratedColumns,
  tenantExportColumns,
} from "./tenant-export";
import {
  TENANT_ARCHIVE_MAGIC,
  TENANT_ARCHIVE_VERSION,
  normalizeTenantArchiveRow,
} from "./tenant-archive";
import {
  listForeignKeys,
  selfReferencingColumns,
  sortRowsByParent,
  tenantTablesInDependencyOrder,
} from "./tenant-tables";

export const TENANT_ARCHIVE_BATCH_ROWS = 500;
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

export interface WrittenTenantArchive {
  payloadBytes: number;
  payloadFormat: "tenant_archive_v1";
  tables: { name: string; rows: number }[];
  schemaVersion: number;
}

function assertIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`unsafe_identifier:${name}`);
  return name;
}

function writeChunk(
  out: WriteStream,
  streamState: { error: Error | null },
  text: string,
): Promise<number> {
  if (streamState.error) return Promise.reject(streamState.error);
  const buffer = Buffer.from(text, "utf8");
  if (out.write(buffer)) return Promise.resolve(buffer.byteLength);
  return new Promise<number>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      if (streamState.error) reject(streamState.error);
      else resolve(buffer.byteLength);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      out.off("drain", onDrain);
      out.off("error", onError);
    };
    out.once("drain", onDrain);
    out.once("error", onError);
  });
}

export async function writeTenantArchiveFile(input: {
  businessId: string;
  outPath: string;
  capturedAt: Date;
  schemaVersion: number;
  excludeTables?: ReadonlySet<string>;
  batchRows?: number;
}): Promise<WrittenTenantArchive> {
  const batchRows = Math.max(1, Math.min(5000, Math.floor(input.batchRows ?? TENANT_ARCHIVE_BATCH_ROWS)));
  const [order, edges, dek] = await Promise.all([
    tenantTablesInDependencyOrder(),
    listForeignKeys(),
    getBusinessDek(input.businessId),
  ]);
  const selfRefs = selfReferencingColumns(edges);

  const output = createTenantArchiveOutput(input.outPath);
  const out = output.stream;
  const streamState: { error: Error | null } = { error: null };
  out.on("error", (error) => {
    streamState.error = error;
  });

  let payloadBytes = 0;
  const write = async (text: string) => {
    payloadBytes += await writeChunk(out, streamState, text);
  };
  const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));
  const tableCounts: { name: string; rows: number }[] = [];

  try {
    await write(
      JSON.stringify({
        magic: TENANT_ARCHIVE_MAGIC,
        version: TENANT_ARCHIVE_VERSION,
        businessId: input.businessId,
        capturedAt: input.capturedAt.toISOString(),
        schemaVersion: input.schemaVersion,
      }).replace(/}$/, ',"tables":['),
    );

    await withTenantTransaction(
      input.businessId,
      async () => {
        const generatedByTable = await loadGeneratedColumns();
        let wroteAnyTable = false;

        for (const name of order) {
          if (input.excludeTables?.has(name)) continue;
          const safeName = assertIdentifier(name);
          const meta = await query<Record<string, unknown>>(`SELECT * FROM "${safeName}" LIMIT 0`);
          const fieldNames = meta.fields.map((field) => field.name);
          const columns = tenantExportColumns(name, fieldNames, generatedByTable);
          const parentColumn = selfRefs.get(name);

          let tableStarted = false;
          let rowCount = 0;
          const emit = async (row: Record<string, unknown>) => {
            if (!tableStarted) {
              tableStarted = true;
              if (wroteAnyTable) await write(",");
              wroteAnyTable = true;
              await write(JSON.stringify({ name, columns }).replace(/}$/, ',"rows":['));
            }
            decryptTenantExportRow(name, row, dek);
            const normalized = normalizeTenantArchiveRow(row, columns);
            await write(`${rowCount === 0 ? "" : ","}${JSON.stringify(normalized)}`);
            rowCount += 1;
          };
          const finishTable = async () => {
            if (!tableStarted) return;
            await write("]}");
            tableCounts.push({ name, rows: rowCount });
          };

          if (!parentColumn) {
            const ctidAlias = fieldNames.includes("__archive_ctid") ? "__archive_ctid_" : "__archive_ctid";
            let cursor = "(0,0)";
            for (;;) {
              const { rows } = await query<Record<string, unknown>>(
                `SELECT *, ctid::text AS "${ctidAlias}" FROM "${safeName}" WHERE ctid > $1::tid ORDER BY ctid LIMIT $2`,
                [cursor, batchRows],
              );
              if (rows.length === 0) break;
              const nextCursor = rows.at(-1)![ctidAlias] as string;
              for (const row of rows) {
                delete row[ctidAlias];
                await emit(row);
              }
              await yieldToLoop();
              if (rows.length < batchRows) break;
              cursor = nextCursor;
            }
          } else {
            // Self-referencing tables need parent-before-child ordering. Hold
            // only lightweight id/parent pairs (never row payloads), sort them,
            // then fetch and stream the actual rows in ordered chunks.
            const idAlias = fieldNames.includes("__archive_id") ? "__archive_id_" : "__archive_id";
            const parentAlias = fieldNames.includes("__archive_parent") ? "__archive_parent_" : "__archive_parent";
            const ctidAlias = fieldNames.includes("__archive_ctid") ? "__archive_ctid_" : "__archive_ctid";
            const pairs: Record<string, unknown>[] = [];
            let cursor = "(0,0)";
            for (;;) {
              const { rows } = await query<Record<string, unknown>>(
                `SELECT id AS "${idAlias}", "${assertIdentifier(parentColumn)}" AS "${parentAlias}", ctid::text AS "${ctidAlias}"
                   FROM "${safeName}" WHERE ctid > $1::tid ORDER BY ctid LIMIT $2`,
                [cursor, batchRows],
              );
              if (rows.length === 0) break;
              for (const row of rows) {
                pairs.push({ id: row[idAlias], [parentAlias]: row[parentAlias] });
              }
              cursor = rows.at(-1)![ctidAlias] as string;
              await yieldToLoop();
              if (rows.length < batchRows) break;
            }
            const ordered = sortRowsByParent(pairs, "id", parentAlias);
            for (let offset = 0; offset < ordered.length; offset += batchRows) {
              const ids = ordered.slice(offset, offset + batchRows).map((pair) => String(pair.id));
              const result = await query<Record<string, unknown>>(
                `SELECT *, id::text AS "${idAlias}" FROM "${safeName}" WHERE id::text = ANY($1::text[])`,
                [ids],
              );
              const byId = new Map(result.rows.map((row) => [String(row[idAlias]), row]));
              for (const row of result.rows) delete row[idAlias];
              for (const id of ids) {
                const row = byId.get(id);
                if (row) await emit(row);
              }
              await yieldToLoop();
            }
          }
          await finishTable();
        }
      },
      { isolationLevel: "repeatable read" },
    );

    await write("]}");
    await new Promise<void>((resolve, reject) => {
      out.once("error", reject);
      out.end(() => resolve());
    });
    return {
      payloadBytes,
      payloadFormat: "tenant_archive_v1",
      tables: tableCounts,
      schemaVersion: input.schemaVersion,
    };
  } catch (error) {
    out.destroy();
    await output.removeIfCreated();
    throw error;
  }
}
