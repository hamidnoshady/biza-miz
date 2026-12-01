/**
 * The import engine: upload → analyse → map → validate → preview → perform.
 *
 * ## The split, and why it is the whole design
 *
 * `createImportJob` parses and stores the file's rows and writes **nothing**
 * to the business's own tables. `previewImportJob` re-validates against the
 * current mapping, still writing nothing. `runImportJob` is the only function
 * that touches tenant data, and it re-derives everything from the stored rows
 * rather than trusting a plan the client computed.
 *
 * That is not ceremony. An import is the fastest way to destroy a customer
 * directory: one mis-mapped column and three thousand records get a phone
 * number in the name field, with no undo. Showing exactly what will happen —
 * how many created, matched, rejected, and why, row by row — converts an
 * irreversible bulk write into a decision somebody can actually make. And
 * re-deriving at perform time is what stops a stale approval from being
 * executed against data that moved underneath it.
 *
 * ## Row-at-a-time, not one transaction
 *
 * Each row is its own write. A 5,000-row import in a single transaction holds
 * locks for minutes and rolls the whole batch back over one bad row — whereas
 * partial success is exactly what the reported counts describe, and re-running
 * the file is safe because the rows that landed now *match* instead of
 * creating.
 *
 * ## Consent is never imported
 *
 * There is no consent column anywhere in the registry and no way to add one
 * through a mapping. A spreadsheet of names is not permission to text those
 * people; consent is a legal record with a source and a timestamp, and a CSV
 * cell is not that.
 */

import { query, withoutTenantScope, withTenant } from "../db";
import { partyWriteAudienceForActor } from "../member-access";
import { SERVICE_STATES, SERVICE_STATE_META } from "../service-activation/catalog";
import { importAccessForTarget, importFallbackApps } from "../import-access-service";
import type { ImportAccessDecision } from "../import-access";
import { DATA_ENTITIES, findEntity, requireEntity } from "./registry";
import { ensureAdaptersRegistered } from "./entities";
import { RowRejection, requireAdapter, type AdapterContext, type WriteOptions } from "./adapters";
import {
  jsonToRows,
  parseCsv,
  pdfToRows,
  toCsv,
  xlsxToRows,
} from "./codecs";
import {
  missingRequiredFields,
  sheetFromRows,
  suggestMapping,
  unmappedColumns,
  validateSheet,
} from "./mapping";
import { applyLegacyInvoiceRowRules, previewLegacyInvoices } from "./legacy-invoice";
import { recordDataTransferAudit } from "./audit";
import { isRetailCatalogueIndustry } from "../industries";
import {
  completePartyDiscovery,
  completeProductDiscovery,
  getRunSummary,
  openRun as openReconciliationRun,
  stageParties as stageReconciliationParties,
  stageProducts as stageReconciliationProducts,
} from "../import-reconciliation/service";
import type { IncomingParty, IncomingProduct } from "../import-reconciliation/types";
import type {
  EntityDefinition,
  ImportFormat,
  ImportJobFormat,
  ImportJobStatus,
  ProviderJobMetadata,
  ImportMapping,
  ImportOptions,
  ParsedSheet,
  RowMessage,
  ValidatedRow,
} from "./types";

/** Beyond this a preview is unusable and a single job is the wrong unit. */
export const MAX_IMPORT_ROWS = 50_000;
/** Rows returned inline with a preview; the rest stay in `data_import_rows`. */
export const PREVIEW_ROW_LIMIT = 200;
export const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;

export class ImportError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ImportError";
  }
}

/**
 * The effective access for one entity's service, asked at every write boundary
 * (#1580).
 *
 * The route has already authorized the member (two-key rule in `api/data/
 * guard.ts`), so this asks the *service* axis only: was the app selected, and is
 * it effective right now — through a paid activation or a #1579 complimentary
 * grant — with a usable deployment and, for Workspace, an eligible industry
 * and enabled capability. No money, no selection-only proxy.
 */
async function importEntityAccess(
  businessId: string,
  entity: EntityDefinition,
): Promise<ImportAccessDecision> {
  return importAccessForTarget({
    businessId,
    module: entity.module,
    requiredPermission: entity.importPermission,
    permissions: new Set<string>(),
    importable: true,
    permissionAlreadyEnforced: true,
    fallbackAppKeys: importFallbackApps(entity.key),
    // The HTTP route already applied the install's deployment gate. The worker
    // must not re-litigate a property of the *install* (and #1110's runtime
    // decision is unchanged by an import); industry eligibility and service
    // state are still read from the canonical axes.
    deploymentAgnostic: true,
  });
}

/** Does this job look like a legacy catalogue (no SKU, group/subgroup columns)? */
function isLegacyItemImport(job: ImportJob): boolean {
  return (
    job.entityKey === "inventory.items" &&
    (job.sourceColumns.includes("رديف") ||
      job.mapping.columns.some((column) =>
        ["legacyCode", "groupName", "subgroupName"].includes(column.field),
      ))
  );
}

/** The engine's stable error code for a service that cannot receive a write. */
function importAccessErrorCode(decision: ImportAccessDecision): string {
  switch (decision.reason) {
    case "app_not_selected":
      return "service_not_selected";
    case "awaiting_activation":
      return "service_not_activated";
    case "grant_inactive":
      return "service_grant_inactive";
    case "service_suspended":
      return "service_suspended";
    case "service_disabled":
    case "service_purged":
      return "service_disabled";
    case "app_unavailable":
    case "deployment_unsupported":
      return "service_unavailable";
    case "workspace_unavailable":
      return "workspace_not_available";
    default:
      return "service_not_activated";
  }
}

/** Staging only writes the engine's own job rows, never tenant domain data. */
async function assertImportStagingAllowed(
  businessId: string,
  entity: EntityDefinition,
): Promise<void> {
  const decision = await importEntityAccess(businessId, entity);
  if (!decision.stagingAllowed) {
    throw new ImportError(importAccessErrorCode(decision));
  }
}

export class ImportAccessDeniedError extends ImportError {
  constructor(
    readonly decision: ImportAccessDecision,
    readonly entityKey: string,
  ) {
    super(importAccessErrorCode(decision));
  }
}

/**
 * Refuse a mutating boundary (queue, run, retry, resumed job) unless the owning
 * service is effective for this business at this instant.
 */
export async function assertImportServiceOperational(
  businessId: string,
  entity: EntityDefinition,
): Promise<void> {
  const decision = await importEntityAccess(businessId, entity);
  if (!decision.allowed) {
    throw new ImportAccessDeniedError(decision, entity.key);
  }
}

/**
 * The service that owns each importable entity, for the worker's claim query:
 * jobs whose owning service is deliberately customer-disabled stay parked
 * instead of being claimed forever.
 */
const IMPORT_SERVICE_MAP = DATA_ENTITIES.flatMap((entity) => {
  if (!entity.importPermission) return [];
  const service =
    entity.module === "workspace"
      ? { service_kind: "workspace", service_key: "projects" }
      : {
          service_kind: "app",
          service_key: entity.module === "crm" ? "crm" : entity.module === "website" ? "website" : "accounting",
        };
  return [{ entity_key: entity.key, ...service }];
});

const CUSTOMER_DISABLED_SERVICE_STATES = SERVICE_STATES.filter(
  (state) => SERVICE_STATE_META[state].customerDisabled,
);

export interface ImportJob {
  id: string;
  entityKey: string;
  entityLabel: string;
  status: ImportJobStatus;
  fileName: string;
  fileFormat: ImportJobFormat;
  fileSizeBytes: number;
  providerMetadata: ProviderJobMetadata | null;
  sourceColumns: string[];
  mapping: ImportMapping;
  options: ImportOptions;
  totalRows: number;
  validRows: number;
  warningRows: number;
  errorRows: number;
  createdRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
  error: string | null;
  createdByName: string;
  reconciliationRunId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface JobRow extends Record<string, unknown> {
  id: string;
  entity_key: string;
  status: ImportJobStatus;
  file_name: string;
  file_format: ImportJobFormat;
  file_size_bytes: string | number;
  provider_metadata: unknown;
  source_columns: unknown;
  mapping: unknown;
  options: unknown;
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  created_rows: number;
  updated_rows: number;
  skipped_rows: number;
  failed_rows: number;
  error: string | null;
  created_by_name: string;
  reconciliation_run_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

function normaliseProviderMetadata(value: unknown): ProviderJobMetadata | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try { candidate = JSON.parse(candidate); } catch { return null; }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const metadata = candidate as Record<string, unknown>;
  if (
    typeof metadata.provider !== "string" ||
    typeof metadata.sourceFormat !== "string" ||
    typeof metadata.connectionId !== "string" ||
    typeof metadata.profileKey !== "string" ||
    typeof metadata.profileVersion !== "number" ||
    !Array.isArray(metadata.selectedScopes)
  ) return null;
  return metadata as unknown as ProviderJobMetadata;
}

function toJob(row: JobRow): ImportJob {
  const providerMetadata = normaliseProviderMetadata(row.provider_metadata);
  return {
    id: row.id,
    entityKey: row.entity_key,
    entityLabel: providerMetadata?.provider === "holoo" ? "انتقال هلو" : findEntity(row.entity_key)?.label ?? row.entity_key,
    status: row.status,
    fileName: row.file_name,
    fileFormat: row.file_format,
    fileSizeBytes: Number(row.file_size_bytes ?? 0),
    providerMetadata,
    sourceColumns: Array.isArray(row.source_columns) ? (row.source_columns as string[]) : [],
    mapping: normaliseMapping(row.mapping),
    options: (row.options ?? {}) as ImportOptions,
    totalRows: row.total_rows,
    validRows: row.valid_rows,
    warningRows: row.warning_rows,
    errorRows: row.error_rows,
    createdRows: row.created_rows,
    updatedRows: row.updated_rows,
    skippedRows: row.skipped_rows,
    failedRows: row.failed_rows,
    error: row.error,
    createdByName: row.created_by_name,
    reconciliationRunId: row.reconciliation_run_id ?? null,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

function normaliseMapping(value: unknown): ImportMapping {
  if (!value || typeof value !== "object") return { columns: [] };
  const columns = (value as { columns?: unknown }).columns;
  if (!Array.isArray(columns)) return { columns: [] };
  return {
    columns: columns.filter(
      (column): column is ImportMapping["columns"][number] =>
        typeof column === "object" &&
        column !== null &&
        typeof (column as { field?: unknown }).field === "string",
    ),
  };
}

const JOB_COLUMNS = `id, entity_key, status, file_name, file_format, file_size_bytes, provider_metadata,
  source_columns, mapping, options, total_rows, valid_rows, warning_rows, error_rows,
  created_rows, updated_rows, skipped_rows, failed_rows, error, created_by_name,
  reconciliation_run_id, created_at, started_at, finished_at`;

/** The format a filename implies. Content sniffing would be worse: a `.csv` that is really XLSX is a user error worth naming. */
export function formatForFileName(fileName: string): ImportFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt") || lower.endsWith(".tsv")) return "csv";
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) return "xlsx";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".pdf")) return "pdf";
  return null;
}

/** Parse a file into a sheet, in whichever of the four formats it is. */
export async function parseImportFile(
  buffer: ArrayBuffer,
  format: ImportFormat,
): Promise<ParsedSheet> {
  let rows: string[][];
  switch (format) {
    case "csv":
      rows = parseCsv(new TextDecoder("utf-8").decode(buffer));
      break;
    case "xlsx":
      rows = await xlsxToRows(buffer);
      break;
    case "json":
      rows = jsonToRows(new TextDecoder("utf-8").decode(buffer));
      break;
    case "pdf":
      rows = await pdfToRows(buffer);
      break;
    default:
      throw new ImportError("unsupported_format");
  }
  return sheetFromRows(rows);
}

export interface CreateImportJobInput {
  businessId: string;
  locationId: string | null;
  entityKey: string;
  fileName: string;
  format: ImportFormat;
  buffer: ArrayBuffer;
  actorUserId: string | null;
  actorName: string;
  /** A saved mapping template to start from; otherwise suggestions. */
  mapping?: ImportMapping | null;
  options?: ImportOptions;
}

/**
 * Parse an upload, store its rows, and propose a mapping.
 *
 * Nothing about the business's own data is touched: this writes only to
 * `data_import_jobs` and `data_import_rows`, which is what makes the preview
 * the operator approves meaningful.
 */
export async function createImportJob(input: CreateImportJobInput): Promise<{
  job: ImportJob;
  sheet: ParsedSheet;
}> {
  ensureAdaptersRegistered();
  const entity = findEntity(input.entityKey);
  if (!entity) throw new ImportError("unknown_entity");
  if (!entity.importPermission) throw new ImportError("entity_not_importable");
  if (entity.locationScoped && !input.locationId) throw new ImportError("location_required");
  // Staging (this function) writes only the engine's own job/row tables, so it
  // is allowed whenever the destination could ever accept a write. The apply
  // boundaries below demand full effective access.
  await assertImportStagingAllowed(input.businessId, entity);

  const sheet = await parseImportFile(input.buffer, input.format);
  if (sheet.columns.length === 0) throw new ImportError("empty_file");
  if (sheet.rows.length === 0) throw new ImportError("no_rows");
  if (sheet.rows.length > MAX_IMPORT_ROWS) throw new ImportError("too_many_rows");

  const mapping =
    input.mapping && input.mapping.columns.length > 0
      ? input.mapping
      : suggestMapping(entity, sheet);
  const options: ImportOptions = {
    duplicateStrategy: "skip",
    validOnly: true,
    ...input.options,
  };
  if (!options.moneyUnit && entity.defaultMoneyUnit) {
    options.moneyUnit = entity.defaultMoneyUnit;
  }

  const { rows } = await query<JobRow>(
    `INSERT INTO data_import_jobs
       (business_id, location_id, entity_key, status, file_name, file_format,
        file_size_bytes, source_columns, mapping, options, total_rows,
        created_by, created_by_name)
     VALUES ($1, $2::uuid, $3, 'pending', $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10,
             $11::uuid, $12)
     RETURNING ${JOB_COLUMNS}`,
    [
      input.businessId,
      input.locationId,
      entity.key,
      input.fileName.slice(0, 300),
      input.format,
      input.buffer.byteLength,
      JSON.stringify(sheet.columns),
      JSON.stringify(mapping),
      JSON.stringify(options),
      sheet.rows.length,
      input.actorUserId,
      input.actorName,
    ],
  );
  const job = toJob(rows[0]);

  // The raw rows, stored once. Every later step — preview, perform, retry,
  // failed-row report — reads these rather than asking for the file again,
  // which is what makes "retry the failed rows" possible days later.
  await insertRows(job.id, entity, sheet, mapping, options);
  const counts = await recount(job.id);
  const updated = await updateJob(input.businessId, job.id, {
    status: "ready",
    ...counts,
  });

  await recordDataTransferAudit({
    businessId: input.businessId,
    action: "data.import.created",
    entityKey: entity.key,
    entityId: job.id,
    actorUserId: input.actorUserId,
    payload: {
      fileName: input.fileName,
      format: input.format,
      totalRows: sheet.rows.length,
    },
  });

  return { job: updated ?? job, sheet };
}

/** Store the validated rows of a job, replacing whatever was there. */
async function insertRows(
  jobId: string,
  entity: EntityDefinition,
  sheet: ParsedSheet,
  mapping: ImportMapping,
  options: ImportOptions,
): Promise<ValidatedRow[]> {
  const validated = entity.documentGrouping
    ? applyLegacyInvoiceRowRules(validateSheet(entity, sheet, mapping, options))
    : validateSheet(entity, sheet, mapping, options);
  await query(`DELETE FROM data_import_rows WHERE job_id = $1`, [jobId]);

  // One multi-row INSERT per chunk: 5,000 individual statements is a minute of
  // round trips, and a single 5,000-row VALUES list exceeds the parameter
  // limit (65,535 / 6 columns).
  const CHUNK = 500;
  for (let start = 0; start < validated.length; start += CHUNK) {
    const chunk = validated.slice(start, start + CHUNK);
    const values: unknown[] = [];
    const tuples = chunk.map((row, index) => {
      const base = index * 6;
      values.push(
        jobId,
        row.rowNumber,
        rowStatus(row),
        JSON.stringify(row.raw),
        JSON.stringify(row.values),
        JSON.stringify(row.messages),
      );
      return `($${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}::jsonb, $${base + 5}::jsonb, $${base + 6}::jsonb)`;
    });
    await query(
      `INSERT INTO data_import_rows (job_id, row_number, status, raw, mapped, messages)
       VALUES ${tuples.join(", ")}`,
      values,
    );
  }
  return validated;
}

function rowStatus(row: ValidatedRow): "valid" | "warning" | "error" | "skipped" {
  if (row.stagedStatus) return row.stagedStatus;
  if (row.messages.some((message) => message.severity === "error")) return "error";
  if (row.messages.length > 0) return "warning";
  return "valid";
}

async function recount(jobId: string): Promise<{
  totalRows: number;
  validRows: number;
  warningRows: number;
  errorRows: number;
}> {
  const { rows } = await query<{
    total: string;
    valid: string;
    warning: string;
    error: string;
  }>(
    `SELECT count(*)::text AS total,
            count(*) FILTER (WHERE status = 'valid')::text AS valid,
            count(*) FILTER (WHERE status = 'warning')::text AS warning,
            count(*) FILTER (WHERE status = 'error')::text AS error
       FROM data_import_rows WHERE job_id = $1`,
    [jobId],
  );
  const row = rows[0];
  return {
    totalRows: Number(row?.total ?? 0),
    validRows: Number(row?.valid ?? 0),
    warningRows: Number(row?.warning ?? 0),
    errorRows: Number(row?.error ?? 0),
  };
}

async function updateJob(
  businessId: string,
  jobId: string,
  patch: Partial<{
    status: ImportJobStatus;
    mapping: ImportMapping;
    options: ImportOptions;
    totalRows: number;
    validRows: number;
    warningRows: number;
    errorRows: number;
    createdRows: number;
    updatedRows: number;
    skippedRows: number;
    failedRows: number;
    error: string | null;
    startedAt: "now" | null;
    finishedAt: "now" | null;
  }>,
): Promise<ImportJob | null> {
  const sets: string[] = ["updated_at = now()"];
  const params: unknown[] = [businessId, jobId];
  const add = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if (patch.status !== undefined) add("status", patch.status);
  if (patch.mapping !== undefined) {
    params.push(JSON.stringify(patch.mapping));
    sets.push(`mapping = $${params.length}::jsonb`);
  }
  if (patch.options !== undefined) {
    params.push(JSON.stringify(patch.options));
    sets.push(`options = $${params.length}::jsonb`);
  }
  if (patch.totalRows !== undefined) add("total_rows", patch.totalRows);
  if (patch.validRows !== undefined) add("valid_rows", patch.validRows);
  if (patch.warningRows !== undefined) add("warning_rows", patch.warningRows);
  if (patch.errorRows !== undefined) add("error_rows", patch.errorRows);
  if (patch.createdRows !== undefined) add("created_rows", patch.createdRows);
  if (patch.updatedRows !== undefined) add("updated_rows", patch.updatedRows);
  if (patch.skippedRows !== undefined) add("skipped_rows", patch.skippedRows);
  if (patch.failedRows !== undefined) add("failed_rows", patch.failedRows);
  if (patch.error !== undefined) add("error", patch.error);
  if (patch.startedAt === "now") sets.push("started_at = now()");
  if (patch.finishedAt === "now") sets.push("finished_at = now()");

  const { rows } = await query<JobRow>(
    `UPDATE data_import_jobs SET ${sets.join(", ")}
      WHERE business_id = $1 AND id = $2
      RETURNING ${JOB_COLUMNS}`,
    params,
  );
  return rows[0] ? toJob(rows[0]) : null;
}

export async function getImportJob(businessId: string, jobId: string): Promise<ImportJob | null> {
  const { rows } = await query<JobRow>(
    `SELECT ${JOB_COLUMNS} FROM data_import_jobs WHERE business_id = $1 AND id = $2
       AND entity_key <> 'accounting.historical_invoices'`,
    [businessId, jobId],
  );
  return rows[0] ? toJob(rows[0]) : null;
}

/**
 * The reconciliation half of a job's progress, for the screen that has to show
 * "staged, 120 approved, applying, 4 conflicts" without re-deriving it from
 * two endpoints. Null when the job never needed a reconciliation run.
 */
export async function importJobReconciliationProgress(
  businessId: string,
  jobId: string,
): Promise<{
  runId: string;
  status: string;
  counts: Awaited<ReturnType<typeof getRunSummary>>["counts"];
  progress: Awaited<ReturnType<typeof getRunSummary>>["progress"];
} | null> {
  const job = await getImportJob(businessId, jobId);
  if (!job?.reconciliationRunId) return null;
  const summary = await getRunSummary(businessId, job.reconciliationRunId);
  return {
    runId: job.reconciliationRunId,
    status: summary.run.status,
    counts: summary.counts,
    progress: summary.progress,
  };
}

export async function listImportJobs(
  businessId: string,
  options: { entityKey?: string | null; limit?: number } = {},
): Promise<ImportJob[]> {
  const params: unknown[] = [businessId];
  // Historical evidence is branch-scoped and requires accounting + CRM
  // permissions. Generic transfer history and AI reads lack those gates.
  const where = ["business_id = $1", "entity_key <> 'accounting.historical_invoices'"];
  if (options.entityKey) {
    params.push(options.entityKey);
    where.push(`entity_key = $${params.length}`);
  }
  params.push(Math.min(Math.max(options.limit ?? 50, 1), 200));
  const { rows } = await query<JobRow>(
    `SELECT ${JOB_COLUMNS} FROM data_import_jobs
      WHERE ${where.join(" AND ")}
      ORDER BY created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.map(toJob);
}

/** The job's rows, for the preview table and the error report. */
export async function listImportRows(
  businessId: string,
  jobId: string,
  options: { status?: string | null; limit?: number; offset?: number } = {},
): Promise<{
  rows: {
    rowNumber: number;
    status: string;
    raw: Record<string, string>;
    mapped: Record<string, unknown>;
    messages: RowMessage[];
    targetId: string | null;
  }[];
  total: number;
}> {
  const params: unknown[] = [businessId, jobId];
  const where = [
    "j.business_id = $1",
    "r.job_id = $2",
  ];
  if (options.status) {
    params.push(options.status);
    where.push(`r.status = $${params.length}`);
  }
  const { rows: totals } = await query<{ total: string }>(
    `SELECT count(*)::text AS total
       FROM data_import_rows r
       JOIN data_import_jobs j ON j.id = r.job_id
      WHERE ${where.join(" AND ")}`,
    params,
  );
  params.push(Math.min(Math.max(options.limit ?? PREVIEW_ROW_LIMIT, 1), 2000));
  params.push(Math.max(options.offset ?? 0, 0));
  const { rows } = await query<{
    row_number: number;
    status: string;
    raw: Record<string, string>;
    mapped: Record<string, unknown>;
    messages: RowMessage[];
    target_id: string | null;
  }>(
    `SELECT r.row_number, r.status, r.raw, r.mapped, r.messages, r.target_id
       FROM data_import_rows r
       JOIN data_import_jobs j ON j.id = r.job_id
      WHERE ${where.join(" AND ")}
      ORDER BY r.row_number
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return {
    total: Number(totals[0]?.total ?? 0),
    rows: rows.map((row) => ({
      rowNumber: row.row_number,
      status: row.status,
      raw: row.raw ?? {},
      mapped: row.mapped ?? {},
      messages: Array.isArray(row.messages) ? row.messages : [],
      targetId: row.target_id,
    })),
  };
}

/**
 * Re-run mapping and validation with a new mapping, without touching business
 * data. This is what the mapping screen calls on every change.
 */
export async function previewImportJob(
  businessId: string,
  jobId: string,
  patch: { mapping?: ImportMapping; options?: ImportOptions } = {},
): Promise<{
  job: ImportJob;
  preview: {
    totalRows: number;
    validRows: number;
    warningRows: number;
    errorRows: number;
    unmappedColumns: string[];
    missingRequired: string[];
    rows: ValidatedRow[];
    /** Present for a document-shaped entity (a flat legacy invoice file). */
    documentPreview?: ReturnType<typeof previewLegacyInvoices>;
  };
}> {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  if (job.status === "running") throw new ImportError("job_running");
  const entity = requireEntity(job.entityKey);

  const mapping = patch.mapping ?? job.mapping;
  const options = { ...job.options, ...patch.options };
  const sheet = await sheetForJob(job);

  const validated = await insertRows(job.id, entity, sheet, mapping, options);
  const counts = await recount(job.id);
  const updated = await updateJob(businessId, job.id, {
    mapping,
    options,
    status: job.status === "completed" ? "completed" : "ready",
    ...counts,
  });

  return {
    job: updated ?? job,
    preview: {
      ...counts,
      unmappedColumns: unmappedColumns(sheet, mapping),
      missingRequired: missingRequiredFields(entity, mapping),
      rows: validated.slice(0, PREVIEW_ROW_LIMIT),
      ...(entity.documentGrouping
        ? { documentPreview: previewLegacyInvoices(validated) }
        : {}),
    },
  };
}

/**
 * Rebuild the parsed sheet from the stored rows.
 *
 * The uploaded file itself is deliberately NOT kept: it is the operator's
 * unfiltered data (a customer list, a price book) and holding a copy of it
 * indefinitely is a liability with no benefit. The raw cells are in
 * `data_import_rows`, which is everything later steps need.
 */
async function sheetForJob(job: ImportJob): Promise<ParsedSheet> {
  const { rows } = await query<{ raw: Record<string, string>; row_number: number }>(
    `SELECT raw, row_number FROM data_import_rows
      WHERE job_id = $1 ORDER BY row_number`,
    [job.id],
  );
  const columns = job.sourceColumns;
  return {
    columns,
    rows: rows.map((row) =>
      columns.map((column, index) => row.raw?.[column || `ستون ${index + 1}`] ?? ""),
    ),
  };
}

export function reconciliationDomainForImportEntity(entityKey: string): "product" | "party" | null {
  if (entityKey === "pos.products" || entityKey === "inventory.items") return "product";
  if (entityKey === "crm.customers" || entityKey === "crm.companies") return "party";
  return null;
}

/**
 * Stages a previewed Data Transfer job into an #1118 reconciliation run so
 * overlapping products or parties go through match/conflict review before apply.
 */
export async function stageImportJobToReconciliation(
  businessId: string,
  jobId: string,
  actor: { userId: string | null; name: string },
  locationIdOverride?: string | null,
) {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  const domain = reconciliationDomainForImportEntity(job.entityKey);
  if (!domain) throw new ImportError("reconciliation_unsupported_entity");

  const { rows: jobLocRows } = await query<{ location_id: string | null; industry: string | null }>(
    `SELECT j.location_id::text AS location_id, b.industry
       FROM data_import_jobs j
       JOIN businesses b ON b.id = j.business_id
      WHERE j.business_id = $1 AND j.id = $2`,
    [businessId, jobId],
  );
  const resolvedLocationId = locationIdOverride ?? jobLocRows[0]?.location_id ?? null;
  const industry = jobLocRows[0]?.industry ?? null;
  const scope: Record<string, unknown> =
    job.entityKey === "inventory.items" &&
    (industry === "food_service" || isLegacyItemImport(job))
      ? { entityKey: job.entityKey, canonicalTable: "inventory_items" }
      : { entityKey: job.entityKey };

  const { rows } = await query<{ row_number: number; mapped: Record<string, unknown> }>(
    `SELECT row_number, mapped FROM data_import_rows
      WHERE job_id = $1 AND status IN ('valid', 'warning')
      ORDER BY row_number`,
    [jobId],
  );

  const run = await openReconciliationRun({
    businessId,
    locationId: resolvedLocationId,
    domain,
    sourceKind: "file",
    provider: "data_transfer",
    sourceKey: `job:${job.id}`,
    importMode: "one_time",
    sourceFingerprint: `import_job:${job.id}:${rows.length}`,
    scope,
    actor,
  });

  await query(
    `UPDATE data_import_jobs SET reconciliation_run_id = $3, updated_at = now()
      WHERE business_id = $1 AND id = $2`,
    [businessId, job.id, run.id],
  );

  if (domain === "product") {
    const incoming: IncomingProduct[] = rows.map((row) => {
      const m = row.mapped ?? {};
      const sku = typeof m.sku === "string" && m.sku.trim() ? m.sku.trim() : null;
      const legacyCode =
        typeof m.legacyCode === "string" && m.legacyCode.trim() ? m.legacyCode.trim() : null;
      const name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : `ردیف ${row.row_number}`;
      const price = m.salePrice != null ? String(m.salePrice) : m.price != null ? String(m.price) : undefined;
      const fields: Record<string, unknown> = { ...m };
      if (m.avgCost != null && fields.average_cost == null) {
        fields.average_cost = String(m.avgCost);
      }
      return {
        domain: "product",
        externalId: sku ?? legacyCode ?? `row:${row.row_number}`,
        rowNumber: row.row_number,
        name,
        sku,
        priceRial: price,
        stockQuantity:
          m.quantity != null && String(m.quantity).trim() !== ""
            ? String(m.quantity)
            : undefined,
        unit: typeof m.unit === "string" ? m.unit : undefined,
        fields,
      };
    });
    await stageReconciliationProducts(businessId, run.id, incoming);
    const discovery = await completeProductDiscovery(businessId, run.id, actor);
    return { runId: run.id, domain, ...discovery };
  }

  const incoming: IncomingParty[] = rows.map((row) => {
    const m = row.mapped ?? {};
    const name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : `ردیف ${row.row_number}`;
    const phone = typeof m.phone === "string" && m.phone.trim() ? m.phone.trim() : null;
    const email = typeof m.email === "string" && m.email.trim() ? m.email.trim() : null;
    const legacyCode =
      typeof m.legacyCode === "string" && m.legacyCode.trim() ? m.legacyCode.trim() : null;
    return {
      domain: "party",
      externalId: legacyCode ?? phone ?? email ?? `row:${row.row_number}`,
      rowNumber: row.row_number,
      name,
      phone,
      email,
      role: "customer",
      fields: m,
    };
  });
  await stageReconciliationParties(businessId, run.id, incoming);
  const discovery = await completePartyDiscovery(businessId, run.id, actor);
  return { runId: run.id, domain, ...discovery };
}

/** Queue a job for the background worker. */
export async function queueImportJob(
  businessId: string,
  jobId: string,
): Promise<ImportJob> {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  if (job.status === "running" || job.status === "queued") return job;
  if (job.status === "completed") throw new ImportError("already_completed");
  if (job.reconciliationRunId) {
    const { rows } = await query<{ status: string }>(
      `SELECT status FROM import_reconciliation_runs WHERE business_id = $1 AND id = $2`,
      [businessId, job.reconciliationRunId],
    );
    if (rows[0] && rows[0].status !== "applied") {
      throw new ImportError("reconciliation_required");
    }
  }
  const entity = requireEntity(job.entityKey);
  await assertImportServiceOperational(businessId, entity);
  const missing = missingRequiredFields(entity, job.mapping);
  if (missing.length > 0) throw new ImportError("missing_required_fields");
  if (job.errorRows > 0 && job.options.validOnly !== true) {
    throw new ImportError("has_invalid_rows");
  }
  const updated = await updateJob(businessId, jobId, {
    status: "queued",
    error: null,
  });
  return updated ?? job;
}

export interface ImportRunResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

/**
 * Perform the import.
 *
 * Runs inside the caller's tenant scope. Each row is attempted on its own: a
 * row that throws is recorded as failed and the next one is attempted, because
 * a file is not an atom and the operator's counts are what describe what
 * happened.
 */
export async function runImportJob(
  businessId: string,
  jobId: string,
  context: { locationId: string | null; actorUserId: string | null; actorName: string },
): Promise<ImportRunResult> {
  ensureAdaptersRegistered();
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  const entity = requireEntity(job.entityKey);
  await assertImportServiceOperational(businessId, entity);

  if (entity.key === "accounting.legacy_invoices") {
    await query(
      `UPDATE data_import_jobs
          SET status = 'running', started_at = now(), attempts = attempts + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2`,
      [businessId, jobId],
    );
    const { applyLegacyInvoiceJob } = await import("./legacy-invoice-service");
    const result = await applyLegacyInvoiceJob({
      businessId,
      locationId: (() => {
        if (!context.locationId) throw new ImportError("location_required");
        return context.locationId;
      })(),
      jobId,
      actorUserId: context.actorUserId,
      actorName: context.actorName,
    });
    await updateJob(businessId, jobId, {
      status: "completed",
      createdRows: result.created,
      updatedRows: result.updated,
      skippedRows: result.skipped,
      failedRows: result.failed,
      finishedAt: "now",
    });
    await recordDataTransferAudit({
      businessId,
      action: "data.import.completed",
      entityKey: entity.key,
      entityId: jobId,
      actorUserId: context.actorUserId,
      payload: {
        fileName: job.fileName,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
        failed: result.failed,
        consentGranted: false,
      },
    });
    return result;
  }

  const adapter = requireAdapter(entity.key);
  if (!adapter.write) throw new ImportError("entity_not_importable");

  await query(
    `UPDATE data_import_jobs
        SET status = 'running', started_at = now(), attempts = attempts + 1, updated_at = now()
      WHERE business_id = $1 AND id = $2`,
    [businessId, jobId],
  );

  /*
   * Issue #947 (item 2) — the *authority* these rows are written under.
   *
   * An import is a write batch, and a browser form is not the only door into `parties`: a
   * CSV can carry `nationalId`, `address` and `notes`, and this adapter maps them onto
   * whatever row its duplicate rule matched. When that row is a member of staff's
   * personnel file, those are exactly the fields `team.view` protects on read — and the
   * write seam must not be a way around the read seam.
   *
   * The authority is resolved *here*, from the membership of the member who created the
   * job, and deliberately not carried on the job row: a queued job may run minutes or
   * hours later, and the honest question at that moment is «may this member write this
   * now», not «what could they do when they clicked». A creator whose membership has been
   * revoked or suspended resolves to a narrow audience — the same answer the route would
   * give them today.
   *
   * A job created by nobody (a script, a migration, a test) resolves to no audience at
   * all, which is what «absent» means everywhere else in the engine: the internal full
   * read, with no member behind it to narrow.
   *
   * `partyWriteAudienceForActor` is the same resolver `POST /api/parties` uses, so a CSV
   * and a form cannot come to different conclusions about the same member (issue #947).
   */
  const adapterContext: AdapterContext = {
    businessId,
    locationId: context.locationId,
    actorUserId: context.actorUserId,
    actorName: context.actorName,
    partyAudience: await partyWriteAudienceForActor(businessId, context.actorUserId),
  };
  const writeOptions = {
    duplicateStrategy: job.options.duplicateStrategy ?? "skip",
    duplicateRule: job.options.duplicateRule ?? entity.duplicateRules?.[0]?.key ?? null,
    relationStrategy: job.options.relationStrategy ?? {},
  };

  const result: ImportRunResult = { created: 0, updated: 0, skipped: 0, failed: 0 };

  if (job.reconciliationRunId) {
    return executeReconciledImportRows(businessId, job, entity, adapter, adapterContext, writeOptions);
  }

  // Claimed in pages rather than all at once: a 50,000-row job would otherwise
  // hold every mapped record in memory for the whole run.
  const PAGE = 200;
  for (;;) {
    // #1580 — revalidate before every page's write boundary. A grant that
    // expired, a service that was suspended, a customer disable or a selection
    // change stops the run here, after the rows already committed (which stay)
    // and before any further write. The job returns to `queued`/`failed`
    // through the worker's own error path, and a retry after reactivation
    // resumes from the rows still marked valid/warning — the duplicate rules
    // make that replay safe.
    await assertImportServiceOperational(businessId, entity);
    const { rows } = await query<{
      id: string;
      row_number: number;
      status: string;
      mapped: Record<string, unknown>;
      messages: RowMessage[];
    }>(
      `SELECT id, row_number, status, mapped, messages
         FROM data_import_rows
        WHERE job_id = $1 AND status IN ('valid', 'warning')
        ORDER BY row_number
        LIMIT ${PAGE}`,
      [jobId],
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      const messages: RowMessage[] = Array.isArray(row.messages) ? [...row.messages] : [];
      try {
        const outcome = await adapter.write(
          { ...adapterContext, jobId, rowNumber: row.row_number },
          row.mapped ?? {},
          writeOptions,
        );
        for (const warning of ("warnings" in outcome && outcome.warnings) || []) {
          messages.push({ field: null, severity: "warning", message: warning });
        }
        if (outcome.status === "created") result.created += 1;
        else if (outcome.status === "updated") result.updated += 1;
        else if (outcome.status === "skipped") {
          result.skipped += 1;
          messages.push({ field: null, severity: "warning", message: outcome.reason });
        } else {
          result.failed += 1;
          messages.push({ field: null, severity: "error", message: outcome.reason });
        }
        await query(
          `UPDATE data_import_rows SET status = $2, messages = $3::jsonb, target_id = $4
            WHERE id = $1`,
          [
            row.id,
            outcome.status,
            JSON.stringify(messages),
            "id" in outcome ? (outcome.id ?? null) : null,
          ],
        );
      } catch (error) {
        result.failed += 1;
        const message =
          error instanceof RowRejection
            ? error.reason
            : `ثبت این سطر با خطا روبه‌رو شد: ${describeError(error)}`;
        messages.push({ field: null, severity: "error", message });
        await query(
          `UPDATE data_import_rows SET status = 'failed', messages = $2::jsonb WHERE id = $1`,
          [row.id, JSON.stringify(messages)],
        );
      }
    }
  }

  /*
   * A legacy catalogue's «خدمات» line is a real sellable service, not stock.
   * The file's own service row carries the grand-total sentinel and is treated
   * as zero quantity; the branch still needs one ordinary service item the POS
   * can ring up. It is created once, keyed by the same deterministic identity,
   * so a re-import finds it rather than adding a twin.
   */
  if (isLegacyItemImport(job) && context.locationId) {
    const { ensureLegacyServiceItem } = await import("./entities/inventory");
    if (await ensureLegacyServiceItem(businessId, context.locationId)) result.created += 1;
  }

  await updateJob(businessId, jobId, {
    status: "completed",
    createdRows: result.created,
    updatedRows: result.updated,
    skippedRows: result.skipped,
    failedRows: result.failed,
    finishedAt: "now",
  });

  await recordDataTransferAudit({
    businessId,
    action: "data.import.completed",
    entityKey: entity.key,
    entityId: jobId,
    actorUserId: context.actorUserId,
    payload: {
      fileName: job.fileName,
      created: result.created,
      updated: result.updated,
      skipped: result.skipped,
      failed: result.failed,
      // Recorded explicitly so an auditor can confirm no consent came in with
      // the file, without having to read this module.
      consentGranted: false,
    },
  });

  return result;
}

type ReconciledItemDecisionRow = {
  row_number: number | null;
  external_key: string;
  outcome: string;
  status: string;
  effect: string | null;
  resolved_canonical_id: string | null;
  authority_overrides: Record<string, "canonical" | "source"> | null;
};

const RECONCILED_FIELD_ALIASES: Record<string, string[]> = {
  regular_price: ["price"],
  price: ["price"],
  average_cost: ["avgCost"],
  avgCost: ["avgCost"],
  display_name: ["name"],
  name: ["name"],
  sku: ["sku"],
  unit: ["unit"],
  phone: ["phone"],
  email: ["email"],
};

function normalizeAllowedReconciledFields(sourceFields: string[]): Set<string> {
  const allowed = new Set<string>();
  for (const field of sourceFields) {
    allowed.add(field);
    for (const alias of RECONCILED_FIELD_ALIASES[field] ?? []) {
      allowed.add(alias);
    }
  }
  return allowed;
}

async function buildSafeReconciledLinkPayload(
  businessId: string,
  locationId: string | null,
  entityKey: string,
  canonicalId: string,
  mapped: Record<string, unknown>,
  allowedFields: Set<string> | null,
  rejectedFields: Set<string>,
  runScopeTable?: string | null,
): Promise<{ mode: "skip" } | { mode: "retail_item" } | { mode: "adapter"; mapped: Record<string, unknown> }> {
  const domain = reconciliationDomainForImportEntity(entityKey);
  if (domain === "product") {
    const { rows: bizRows } = await query<{ industry: string }>(
      `SELECT industry FROM businesses WHERE id = $1`,
      [businessId],
    );
    const industry = bizRows[0]?.industry;
    // A legacy catalogue run stages an explicit target table; that outranks the
    // trade's default catalogue. An ordinary retail run keeps `items`.
    if (runScopeTable !== "inventory_items" && isRetailCatalogueIndustry(industry)) {
      return { mode: "retail_item" };
    }
    const table =
      runScopeTable === "inventory_items" || (entityKey === "inventory.items" && industry === "food_service")
        ? "inventory_items"
        : "menu_items";
    const { rows: canonicalRows } =
      table === "inventory_items"
        ? await query<{ name: string; sku: string | null; unit: string | null }>(
            `SELECT name, sku, unit FROM inventory_items WHERE id::text = $1 AND ($2::uuid IS NULL OR location_id = $2::uuid) LIMIT 1`,
            [canonicalId, locationId],
          )
        : await query<{ name: string; sku: string | null; unit: string | null }>(
            `SELECT name, sku, NULL::text AS unit FROM menu_items WHERE id::text = $1 AND ($2::uuid IS NULL OR location_id = $2::uuid) LIMIT 1`,
            [canonicalId, locationId],
          );
    if (!canonicalRows[0]) return { mode: "skip" };
    if (allowedFields) {
      const next: Record<string, unknown> = {
        name: allowedFields.has("name") && !rejectedFields.has("name") ? mapped.name : canonicalRows[0].name,
      };
      if (allowedFields.has("sku") && !rejectedFields.has("sku")) {
        next.sku = mapped.sku;
      } else if (canonicalRows[0].sku) {
        next.sku = canonicalRows[0].sku;
      }
      if (table === "inventory_items") {
        next.unit =
          allowedFields.has("unit") && !rejectedFields.has("unit")
            ? mapped.unit
            : canonicalRows[0].unit ?? "unit";
      }
      for (const [k, v] of Object.entries(mapped)) {
        if (k === "name" || k === "sku" || (table === "inventory_items" && k === "unit")) continue;
        if (allowedFields.has(k) && !rejectedFields.has(k)) next[k] = v;
      }
      return { mode: "adapter", mapped: next };
    }
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(mapped)) {
      if (!rejectedFields.has(k)) next[k] = v;
    }
    if (next.name == null) next.name = canonicalRows[0].name;
    if (next.sku == null && canonicalRows[0].sku) next.sku = canonicalRows[0].sku;
    if (table === "inventory_items" && next.unit == null) next.unit = canonicalRows[0].unit ?? "unit";
    return { mode: "adapter", mapped: next };
  }

  const { rows: partyRows } = await query<{
    name: string;
    phone: string | null;
    email: string | null;
    national_id: string | null;
    economic_code: string | null;
  }>(
    `SELECT name, phone, email, national_id, economic_code
       FROM parties WHERE business_id = $1 AND id::text = $2 LIMIT 1`,
    [businessId, canonicalId],
  );
  if (!partyRows[0]) return { mode: "skip" };
  if (allowedFields) {
    const next: Record<string, unknown> = {
      name: allowedFields.has("name") && !rejectedFields.has("name") ? mapped.name : partyRows[0].name,
    };
    if (allowedFields.has("phone") && !rejectedFields.has("phone")) next.phone = mapped.phone;
    else if (partyRows[0].phone) next.phone = partyRows[0].phone;
    if (allowedFields.has("email") && !rejectedFields.has("email")) next.email = mapped.email;
    else if (partyRows[0].email) next.email = partyRows[0].email;
    for (const [k, v] of Object.entries(mapped)) {
      if (k === "name" || k === "phone" || k === "email") continue;
      if (allowedFields.has(k) && !rejectedFields.has(k)) next[k] = v;
    }
    return { mode: "adapter", mapped: next };
  }
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(mapped)) {
    if (!rejectedFields.has(k)) next[k] = v;
  }
  if (next.name == null) next.name = partyRows[0].name;
  return { mode: "adapter", mapped: next };
}

async function applyRetailReconciledSourceOverrides(
  businessId: string,
  locationId: string | null,
  canonicalId: string,
  mapped: Record<string, unknown>,
  allowedFields: Set<string> | null,
  rejectedFields: Set<string>,
): Promise<boolean> {
  const canApply = (field: string) =>
    !rejectedFields.has(field) && (allowedFields === null || allowedFields.has(field));
  let touched = false;
  const sets: string[] = [];
  const params: unknown[] = [canonicalId, locationId];
  if (canApply("name") && typeof mapped.name === "string" && mapped.name.trim()) {
    params.push(mapped.name.trim());
    sets.push(`name = $${params.length}`);
  }
  if (canApply("sku") && typeof mapped.sku === "string") {
    params.push(mapped.sku.trim() || null);
    sets.push(`sku = $${params.length}`);
  }
  if (canApply("unit") && typeof mapped.unit === "string" && mapped.unit.trim()) {
    params.push(mapped.unit.trim());
    sets.push(`unit = $${params.length}`);
  }
  if (sets.length > 0) {
    await query(
      `UPDATE items i
          SET ${sets.join(", ")}, updated_at = now()
         FROM locations l
        WHERE l.id = i.location_id AND l.business_id = $${params.length + 1}
          AND i.id::text = $1 AND ($2::uuid IS NULL OR i.location_id = $2::uuid)`,
      [...params, businessId],
    );
    touched = true;
  }
  const priceRaw = mapped.price;
  if (canApply("price") && priceRaw != null && /^\d+$/.test(String(priceRaw).trim())) {
    await query(
      `INSERT INTO item_stock (item_id, quantity, unit_price)
       VALUES ($1::uuid, 0, $2::bigint)
       ON CONFLICT (item_id) DO UPDATE SET unit_price = EXCLUDED.unit_price`,
      [canonicalId, String(priceRaw).trim()],
    );
    touched = true;
  }
  return touched;
}

async function executeReconciledImportRows(
  businessId: string,
  job: ImportJob,
  entity: EntityDefinition,
  adapter: ReturnType<typeof requireAdapter>,
  adapterContext: AdapterContext,
  writeOptions: WriteOptions,
): Promise<ImportRunResult> {
  const runId = job.reconciliationRunId;
  if (!runId) return { created: 0, updated: 0, skipped: 0, failed: 0 };

  const { rows: runRows } = await query<{
    status: string;
    source_key: string;
    domain: string;
    location_id: string | null;
    scope: { canonicalTable?: string | null } | null;
  }>(
    `SELECT status, source_key, domain, location_id::text AS location_id, scope
       FROM import_reconciliation_runs
      WHERE business_id = $1 AND id = $2`,
    [businessId, runId],
  );
  if (!runRows[0] || runRows[0].status !== "applied") {
    throw new ImportError("reconciliation_required");
  }
  const effectiveLocationId = runRows[0].location_id ?? adapterContext.locationId;
  const scopedContext: AdapterContext = { ...adapterContext, locationId: effectiveLocationId };

  const { rows: recRows } = await query<ReconciledItemDecisionRow>(
    `SELECT i.row_number, i.external_key, i.outcome, i.status, i.effect, i.resolved_canonical_id,
            d.authority_overrides
       FROM import_reconciliation_items i
       LEFT JOIN import_reconciliation_decisions d
         ON d.id = i.last_decision_id AND d.business_id = i.business_id
      WHERE i.business_id = $1 AND i.run_id = $2`,
    [businessId, runId],
  );
  const recByRowNumber = new Map<number, ReconciledItemDecisionRow>();
  for (const r of recRows) {
    if (r.row_number != null) recByRowNumber.set(r.row_number, r);
  }

  const { rows: rejectedRows } = await query<{ external_id: string; field: string }>(
    `SELECT external_id, field
       FROM import_reconciliation_rejected_edits
      WHERE business_id = $1 AND source_key = $2 AND domain = $3`,
    [businessId, runRows[0].source_key, runRows[0].domain],
  );
  const rejectedByKey = new Map<string, Set<string>>();
  for (const r of rejectedRows) {
    const set = rejectedByKey.get(r.external_id) ?? new Set<string>();
    set.add(r.field);
    rejectedByKey.set(r.external_id, set);
  }

  const result: ImportRunResult = { created: 0, updated: 0, skipped: 0, failed: 0 };
  const PAGE = 200;
  for (;;) {
    const { rows } = await query<{
      id: string;
      row_number: number;
      status: string;
      mapped: Record<string, unknown>;
      messages: RowMessage[];
    }>(
      `SELECT id, row_number, status, mapped, messages
         FROM data_import_rows
        WHERE job_id = $1 AND status IN ('valid', 'warning')
        ORDER BY row_number
        LIMIT ${PAGE}`,
      [job.id],
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      const messages: RowMessage[] = Array.isArray(row.messages) ? [...row.messages] : [];
      const rec = recByRowNumber.get(row.row_number);
      try {
        if (!rec || rec.status === "skipped" || rec.status === "held" || rec.effect === "skip") {
          result.skipped += 1;
          messages.push({ field: null, severity: "warning", message: "این سطر در بازبینی تطبیق نادیده گرفته شد." });
          await query(
            `UPDATE data_import_rows SET status = 'skipped', messages = $2::jsonb WHERE id = $1`,
            [row.id, JSON.stringify(messages)],
          );
          continue;
        }

        if (rec.status === "applied" && rec.effect === "create") {
          result.created += 1;
          await query(
            `UPDATE data_import_rows SET status = 'created', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
            [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
          );
          continue;
        }

        if (rec.status === "applied" && (rec.effect === "link" || rec.effect === "none") && rec.resolved_canonical_id) {
          const overrides = rec.authority_overrides ?? {};
          const sourceFields = Object.entries(overrides)
            .filter(([, owner]) => owner === "source")
            .map(([field]) => field);
          const rejectedFields = new Set<string>(rejectedByKey.get(rec.external_key) ?? []);
          for (const f of [...rejectedFields]) {
            for (const alias of RECONCILED_FIELD_ALIASES[f] ?? []) rejectedFields.add(alias);
          }
          for (const [field, owner] of Object.entries(overrides)) {
            if (owner === "canonical") {
              rejectedFields.add(field);
              for (const alias of RECONCILED_FIELD_ALIASES[field] ?? []) rejectedFields.add(alias);
            }
          }

          if (sourceFields.length === 0) {
            result.skipped += 1;
            messages.push({
              field: null,
              severity: "warning",
              message:
                rec.outcome === "field_conflict"
                  ? "در بازبینی تطبیق، مقادیر فعلی سیستم حفظ شدند."
                  : "ردیف به رکورد موجود متصل شد و مقادیر فعلی سیستم حفظ شدند.",
            });
            await query(
              `UPDATE data_import_rows SET status = 'skipped', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
              [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
            );
            continue;
          }

          const allowedFields = normalizeAllowedReconciledFields(sourceFields);
          const payload = await buildSafeReconciledLinkPayload(
            businessId,
            effectiveLocationId,
            job.entityKey,
            rec.resolved_canonical_id,
            row.mapped ?? {},
            allowedFields,
            rejectedFields,
            runRows[0].scope?.canonicalTable ?? null,
          );
          if (payload.mode === "skip") {
            result.skipped += 1;
            await query(
              `UPDATE data_import_rows SET status = 'skipped', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
              [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
            );
            continue;
          }
          if (payload.mode === "retail_item") {
            const changed = await applyRetailReconciledSourceOverrides(
              businessId,
              effectiveLocationId,
              rec.resolved_canonical_id,
              row.mapped ?? {},
              allowedFields,
              rejectedFields,
            );
            if (changed) {
              result.updated += 1;
              await query(
                `UPDATE data_import_rows SET status = 'updated', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
                [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
              );
            } else {
              result.skipped += 1;
              await query(
                `UPDATE data_import_rows SET status = 'skipped', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
                [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
              );
            }
            continue;
          }

          const outcome = await adapter.write!(
            scopedContext,
            payload.mapped,
            { ...writeOptions, duplicateStrategy: "update" },
          );
          for (const warning of ("warnings" in outcome && outcome.warnings) || []) {
            messages.push({ field: null, severity: "warning", message: warning });
          }
          if (outcome.status === "created") result.created += 1;
          else if (outcome.status === "updated") result.updated += 1;
          else if (outcome.status === "skipped") {
            result.skipped += 1;
            messages.push({ field: null, severity: "warning", message: outcome.reason });
          } else {
            result.failed += 1;
            messages.push({ field: null, severity: "error", message: outcome.reason });
          }
          await query(
            `UPDATE data_import_rows SET status = $2, messages = $3::jsonb, target_id = $4 WHERE id = $1`,
            [row.id, outcome.status, JSON.stringify(messages), "id" in outcome ? (outcome.id ?? rec.resolved_canonical_id) : rec.resolved_canonical_id],
          );
          continue;
        }

        result.skipped += 1;
        await query(
          `UPDATE data_import_rows SET status = 'skipped', messages = $2::jsonb, target_id = $3 WHERE id = $1`,
          [row.id, JSON.stringify(messages), rec.resolved_canonical_id],
        );
      } catch (error) {
        result.failed += 1;
        const message =
          error instanceof RowRejection
            ? error.reason
            : `ثبت این سطر با خطا روبه‌رو شد: ${describeError(error)}`;
        messages.push({ field: null, severity: "error", message });
        await query(
          `UPDATE data_import_rows SET status = 'failed', messages = $2::jsonb WHERE id = $1`,
          [row.id, JSON.stringify(messages)],
        );
      }
    }
  }

  if (isLegacyItemImport(job) && scopedContext.locationId) {
    const { ensureLegacyServiceItem } = await import("./entities/inventory");
    if (await ensureLegacyServiceItem(businessId, scopedContext.locationId)) result.created += 1;
  }

  await updateJob(businessId, job.id, {
    status: "completed",
    createdRows: result.created,
    updatedRows: result.updated,
    skippedRows: result.skipped,
    failedRows: result.failed,
    finishedAt: "now",
  });

  await recordDataTransferAudit({
    businessId,
    action: "data.import.completed",
    entityKey: entity.key,
    entityId: job.id,
    actorUserId: scopedContext.actorUserId,
    payload: {
      fileName: job.fileName,
      reconciliationRunId: runId,
      created: result.created,
      updated: result.updated,
      skipped: result.skipped,
      failed: result.failed,
      consentGranted: false,
    },
  });

  return result;
}

/**
 * Complete a reconciliation-linked Data Transfer job from its applied
 * reconciliation decisions without blindly re-running `adapter.write`.
 */
export async function finalizeReconciledImportJob(
  businessId: string,
  runId: string,
  context: { locationId: string | null; actorUserId: string | null; actorName: string },
): Promise<ImportRunResult | null> {
  ensureAdaptersRegistered();
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM data_import_jobs
      WHERE business_id = $1 AND reconciliation_run_id = $2
        AND status IN ('pending', 'ready', 'queued', 'running')
      LIMIT 1`,
    [businessId, runId],
  );
  if (!rows[0]) return null;
  const job = await getImportJob(businessId, rows[0].id);
  if (!job) return null;
  const entity = requireEntity(job.entityKey);
  const adapter = requireAdapter(entity.key);
  if (!adapter.write) throw new ImportError("entity_not_importable");

  const adapterContext: AdapterContext = {
    businessId,
    locationId: context.locationId,
    actorUserId: context.actorUserId,
    actorName: context.actorName,
    partyAudience: await partyWriteAudienceForActor(businessId, context.actorUserId),
  };
  const writeOptions = {
    duplicateStrategy: job.options.duplicateStrategy ?? "skip",
    duplicateRule: job.options.duplicateRule ?? entity.duplicateRules?.[0]?.key ?? null,
    relationStrategy: job.options.relationStrategy ?? {},
  };
  return executeReconciledImportRows(businessId, job, entity, adapter, adapterContext, writeOptions);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  return "خطای ناشناخته";
}

/**
 * Re-queue the rows a previous run could not write.
 *
 * The failed rows are reset to their validation verdict and the job is queued
 * again, so "fix the data and retry" does not mean re-uploading the file and
 * re-importing the rows that already landed.
 */
export async function retryFailedRows(businessId: string, jobId: string): Promise<ImportJob> {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  if (job.status === "running") throw new ImportError("job_running");
  // #1580 — a retry is another approval to write: re-ask the service axis here,
  // not only at execution, so a queued retry cannot be used to keep a suspended
  // or unactivated destination busy.
  await assertImportServiceOperational(businessId, requireEntity(job.entityKey));

  const { rowCount } = await query(
    `UPDATE data_import_rows r
        SET status = CASE WHEN jsonb_array_length(r.messages) > 0 THEN 'warning' ELSE 'valid' END,
            messages = '[]'::jsonb
       FROM data_import_jobs j
      WHERE j.id = r.job_id AND j.business_id = $1 AND r.job_id = $2
        AND r.status = 'failed'`,
    [businessId, jobId],
  );
  if (!rowCount) throw new ImportError("no_failed_rows");

  const counts = await recount(jobId);
  const updated = await updateJob(businessId, jobId, {
    status: "queued",
    error: null,
    failedRows: 0,
    ...counts,
  });
  return updated!;
}

export async function cancelImportJob(businessId: string, jobId: string): Promise<ImportJob> {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  if (job.status === "completed") throw new ImportError("already_completed");
  const updated = await updateJob(businessId, jobId, {
    status: "cancelled",
    finishedAt: "now",
  });
  return updated!;
}

/**
 * The rows a run could not write, as a CSV the operator can fix and re-upload.
 *
 * Their ORIGINAL cells, plus a reason column — not our re-rendering of the
 * mapped values. A report that shows what we understood rather than what they
 * sent is a report they cannot act on.
 */
export async function failedRowsCsv(businessId: string, jobId: string): Promise<string> {
  const job = await getImportJob(businessId, jobId);
  if (!job) throw new ImportError("job_not_found");
  const { rows } = await query<{
    row_number: number;
    raw: Record<string, string>;
    messages: RowMessage[];
  }>(
    `SELECT r.row_number, r.raw, r.messages
       FROM data_import_rows r
       JOIN data_import_jobs j ON j.id = r.job_id
      WHERE j.business_id = $1 AND r.job_id = $2 AND r.status IN ('error', 'failed')
      ORDER BY r.row_number`,
    [businessId, jobId],
  );
  const headers = ["شمارهٔ سطر", ...job.sourceColumns, "دلیل رد شدن"];
  const body = rows.map((row) => [
    row.row_number,
    ...job.sourceColumns.map((column, index) => row.raw?.[column || `ستون ${index + 1}`] ?? ""),
    (Array.isArray(row.messages) ? row.messages : [])
      .filter((message) => message.severity === "error")
      .map((message) => message.message)
      .join(" | "),
  ]);
  return toCsv(headers, body);
}

/**
 * Drain the import queue — one job per tick.
 *
 * Enumerates queued jobs under the documented platform bypass and then
 * re-enters each business with `withTenant`, the same shape every other
 * background tick in `server.ts` uses. One job per tick on purpose: an import
 * can be slow, and a tick that drained the whole queue would hold a worker for
 * minutes and starve every other business.
 */
export const IMPORT_TICK_INTERVAL_MS = 10_000;
/** A job that has died this many times is parked rather than retried forever. */
const MAX_JOB_ATTEMPTS = 3;

export async function runImportQueueTick(): Promise<number> {
  ensureAdaptersRegistered();
  // Before claiming new work, return anything abandoned mid-flight by a worker
  // that stopped existing. Cheap (one indexed UPDATE that normally matches
  // nothing) and it has to happen here rather than at boot, because the
  // process that abandoned the job may not be the one that restarts.
  await reclaimStalledImports().catch((error) =>
    console.error("stalled import sweep failed:", error instanceof Error ? error.message : error),
  );
  // The claim has to run under the platform bypass, exactly like the messaging
  // and notification ticks: a background tick has no session, so there is no
  // tenant scope to inherit, and RLS keyed on `app.business_id` would match
  // zero rows on every business — the queue would simply never drain. This is
  // invisible when the database role is a superuser (RLS is ignored outright,
  // which is why an integration test cannot catch it), and total under the
  // unprivileged role a real deployment uses. The bypass covers only the claim
  // and the parking sweep — statements that are *about* the queue rather than
  // about any one business's data; the job itself runs inside `withTenant`
  // below, where every read and write is scoped again.
  const claim = await withoutTenantScope("platform", async () => {
    // Claim the oldest runnable job, skipping rows whose owning service is
    // deliberately customer-disabled. Those jobs remain queued and cannot
    // starve imports for other services. Conditional UPDATE + SKIP LOCKED
    // keeps the claim single-owner across worker processes.
    const { rows } = await query<{
      id: string;
      business_id: string;
      location_id: string | null;
      created_by: string | null;
      created_by_name: string;
      attempts: number;
    }>(
      `WITH entity_services AS (
         SELECT entity_key, service_kind, service_key
           FROM jsonb_to_recordset($1::jsonb)
             AS mapped(entity_key text, service_kind text, service_key text)
       )
       UPDATE data_import_jobs
          SET status = 'running', started_at = now(), updated_at = now()
        WHERE id = (
          SELECT job.id
            FROM data_import_jobs AS job
            LEFT JOIN entity_services AS owner ON owner.entity_key = job.entity_key
           WHERE job.status = 'queued' AND job.attempts < ${MAX_JOB_ATTEMPTS}
             AND NOT EXISTS (
               SELECT 1
                 FROM business_service_activations AS activation
                WHERE activation.business_id = job.business_id
                  AND activation.service_kind = owner.service_kind
                  AND activation.service_key = owner.service_key
                  AND activation.state = ANY($2::text[])
             )
           ORDER BY job.created_at, job.id
           FOR UPDATE OF job SKIP LOCKED
           LIMIT 1
        )
        RETURNING id, business_id, location_id, created_by, created_by_name, attempts`,
      [JSON.stringify(IMPORT_SERVICE_MAP), CUSTOMER_DISABLED_SERVICE_STATES],
    );
    if (rows[0]) return rows[0];
    // Park anything that has exhausted its attempts, so a poisoned job stops
    // occupying the queue and shows up in the history as failed.
    await query(
      `UPDATE data_import_jobs
          SET status = 'failed', error = coalesce(error, 'تلاش‌های مجاز به پایان رسید'),
              finished_at = now(), updated_at = now()
        WHERE status = 'queued' AND attempts >= ${MAX_JOB_ATTEMPTS}`,
    );
    return null;
  });
  if (!claim) return 0;

  try {
    await withTenant(claim.business_id, async () => {
      try {
        await runImportJob(claim.business_id, claim.id, {
          locationId: claim.location_id,
          actorUserId: claim.created_by,
          actorName: claim.created_by_name,
        });
      } catch (error) {
        // GitHub #1580 — access lost mid-job (a grant expired, the service was
        // suspended/disabled or the selection changed). The rows already
        // written stay; the job is parked truthfully instead of being retried
        // hot every tick. `queueImportJob` is the resume path once the service
        // is effective again, and it revalidates before requeueing.
        if (error instanceof ImportAccessDeniedError) {
          await query(
            `UPDATE data_import_jobs
                SET status = 'failed',
                    error = $3,
                    finished_at = now(),
                    updated_at = now()
              WHERE business_id = $1 AND id = $2`,
            [
              claim.business_id,
              claim.id,
              error.decision.label ?? describeError(error),
            ],
          );
          return;
        }
        // Otherwise the job goes back to `queued` so the next tick retries it,
        // until the attempt ceiling parks it.
        await query(
          `UPDATE data_import_jobs
              SET status = CASE WHEN attempts >= ${MAX_JOB_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
                  error = $3, updated_at = now(),
                  finished_at = CASE WHEN attempts >= ${MAX_JOB_ATTEMPTS} THEN now() ELSE NULL END
            WHERE business_id = $1 AND id = $2`,
          [claim.business_id, claim.id, describeError(error)],
        );
      }
    });
  } catch (error) {
    // The recovery write can fail too — that is precisely the case where the
    // database or the connection is the thing that broke, so the handler above
    // runs straight into the same wall. Without this second net the tick
    // rejects, and since `runImportQueueTick` is the queue for *every*
    // business, one unreachable moment would stop all of them. The job is left
    // `running` with its attempt counted; `reclaimStalledImports` below returns
    // it to the queue, which is the same outcome as a process that was killed
    // mid-job and the reason that sweep exists.
    console.error(
      `data import job ${claim.id} could not be finalised:`,
      error instanceof Error ? error.message : error,
    );
  }
  return 1;
}

/**
 * Return jobs that have been `running` implausibly long to the queue.
 *
 * A worker can stop existing between claiming a job and finishing it — a
 * deploy, an OOM kill, a lost database connection. Nothing in the claim itself
 * can undo that, because the process that would have done the undoing is the
 * one that died. Without this sweep such a job stays `running` forever: not
 * retried, not failed, just permanently mid-flight in the operator's history.
 *
 * The attempt counter is what makes re-queueing safe rather than an infinite
 * loop — a job that reliably kills its worker is parked by the claim's
 * `attempts < MAX_JOB_ATTEMPTS` guard after the third try. Re-running is
 * otherwise harmless: rows already written are marked `created`/`updated` and
 * are no longer selected, and duplicate detection matches the records that did
 * land instead of duplicating them.
 */
const STALLED_IMPORT_AFTER = "30 minutes";

export async function reclaimStalledImports(): Promise<number> {
  return withoutTenantScope("platform", async () => {
    const { rowCount } = await query(
      `UPDATE data_import_jobs
          SET status = CASE WHEN attempts >= ${MAX_JOB_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
              error = CASE
                WHEN attempts >= ${MAX_JOB_ATTEMPTS}
                  THEN coalesce(error, 'اجرای این درون‌ریزی نیمه‌کاره متوقف شد')
                ELSE error
              END,
              finished_at = CASE WHEN attempts >= ${MAX_JOB_ATTEMPTS} THEN now() ELSE NULL END,
              updated_at = now()
        WHERE status = 'running'
          AND started_at < now() - interval '${STALLED_IMPORT_AFTER}'`,
    );
    return rowCount ?? 0;
  });
}
