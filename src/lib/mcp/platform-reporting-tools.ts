/**
 * Issue #1429 — argument handling and currency metadata for the Superadmin
 * MCP's per-business usage and reporting tools.
 *
 * The reads themselves are NOT re-implemented here: valid arguments become the
 * console reporting boundary's own `PlatformReportOptions` and `ReportConfig`
 * (via `platform-report-request.ts`), which are handed to
 * `withBusinessReporting` / `platformReportSection` / `platformStandardReport`
 * / `platformCustomReport`. The MCP caller therefore sees exactly what the
 * console route returns for the same inputs.
 *
 * What this module adds is the strict half a machine caller needs:
 *   - one explicit business per call (never a batch, never "all");
 *   - strict keys per report family (no silently ignored filters);
 *   - a bounded date range and bounded query payload/limit;
 *   - explicit Rial storage + business display-unit metadata with one tested
 *     conversion rule (1 Toman = 10 Rial), never an implicit relabel.
 *
 * Framework-free on purpose: pure functions only, no database import, so the
 * contract is unit-testable without a Postgres.
 */
import { z } from "zod";
import { rialToToman, type MoneyUnit } from "../money";
import {
  PlatformReportError,
  parseReportOptions,
  parseReportQuery,
  type PlatformReportOptions,
} from "../platform-report-request";
import type { ReportConfig } from "../reports";
import { PlatformMcpInputError } from "./platform-business-tools";

/** Report families served by `platformReportSection`, plus the catalog read. */
export const REPORT_SECTION_FAMILIES = [
  "day",
  "catalog",
  "overview",
  "branches",
  "crm",
  "growth",
  "websites",
  "cms",
  "health",
] as const;
export type ReportSectionFamily = (typeof REPORT_SECTION_FAMILIES)[number];

/** Option keys the console's report routes accept (see `platform-report-request.ts`). */
export const REPORT_OPTION_KEYS = [
  "dateFrom",
  "dateTo",
  "locationId",
  "compare",
  "previousAsOfDate",
  "page",
] as const;
export type ReportOptionKey = (typeof REPORT_OPTION_KEYS)[number];

/**
 * Which options each family actually consumes. A family that ignores a filter
 * refuses it rather than silently returning a wider view than the caller asked
 * for (same fail-closed direction as #1430's directory filters).
 */
export const REPORT_FAMILY_OPTION_KEYS: Record<
  ReportSectionFamily,
  readonly ReportOptionKey[]
> = {
  day: ["locationId"],
  catalog: ["locationId"],
  overview: [...REPORT_OPTION_KEYS],
  branches: [...REPORT_OPTION_KEYS],
  crm: [],
  growth: ["locationId"],
  websites: [],
  cms: [],
  health: [],
};

/**
 * Maximum inclusive span of a date-filtered report read. A console URL can ask
 * for any two dates; a machine caller gets a clearly bounded window (one leap
 * year) and can split a longer history into several calls. This is an MCP
 * guard only — the API contract itself is unchanged.
 */
export const REPORT_MAX_RANGE_DAYS = 366;

/** Mirrors the query route's request-body ceiling (`platform-report-route.ts`). */
export const REPORT_QUERY_MAX_CHARS = 16_384;

/** Keys the dispatcher itself reads from every tool call (bridge + audit). */
const DISPATCHER_KEYS = new Set([
  "businessId",
  "businessIds",
  "correlationId",
  "idempotencyKey",
]);

const MS_PER_DAY = 86_400_000;
const REPORT_KEY_PATTERN = /^[A-Za-z0-9_]{1,100}$/;
const businessIdSchema = z.string().uuid();

/**
 * One explicitly selected business, fail closed. Batch selection would make a
 * report call ambiguous (one business's branch id against another business's
 * data) and turn a scoped operator into a sweep, so it is refused before any
 * service runs.
 */
export function parseSingleBusinessTarget(targets: readonly string[]): string {
  if (targets.length !== 1) {
    throw new PlatformMcpInputError(
      "Usage and report reads target exactly one business: pass businessId (not multiple businessIds).",
    );
  }
  const id = targets[0];
  if (!businessIdSchema.safeParse(id).success) {
    throw new PlatformMcpInputError("businessId must be a UUID.");
  }
  return id;
}

function rejectUnknownKeys(args: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new PlatformMcpInputError(`Unknown argument '${key}' for this tool.`);
    }
  }
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new PlatformMcpInputError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function assertRangeBound(from: string | undefined, to: string | undefined): void {
  if (!from || !to) return;
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY + 1;
  if (!Number.isFinite(days) || days > REPORT_MAX_RANGE_DAYS) {
    throw new PlatformMcpInputError(
      `date range must be at most ${REPORT_MAX_RANGE_DAYS} days inclusive.`,
    );
  }
}

/**
 * Translate the MCP option fields into the console's own wire options. Dates,
 * UUIDs and ranges are validated by `parseReportOptions` (one schema, no
 * second date parser); type mismatches are refused here before coercion.
 */
function parseOptions(
  args: Record<string, unknown>,
  allowedKeys: readonly ReportOptionKey[],
): PlatformReportOptions {
  const params = new URLSearchParams();
  for (const key of allowedKeys) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (key === "compare") {
      if (typeof value !== "boolean") {
        throw new PlatformMcpInputError("compare must be a boolean.");
      }
      params.set("compare", value ? "1" : "0");
      continue;
    }
    if (key === "page") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new PlatformMcpInputError("page must be an integer.");
      }
      params.set("page", String(value));
      continue;
    }
    if (typeof value !== "string") {
      throw new PlatformMcpInputError(`${key} must be a string.`);
    }
    // Empty/whitespace values are left to the console's own schema to reject
    // rather than being silently dropped as "no filter".
    params.set(key, value);
  }
  let options: PlatformReportOptions;
  try {
    options = parseReportOptions(params);
  } catch (error) {
    if (error instanceof PlatformReportError) {
      throw new PlatformMcpInputError(error.message);
    }
    throw error;
  }
  assertRangeBound(options.dateFrom, options.dateTo);
  return options;
}

/** `get_business_usage` carries no query options. */
export function parseUsageArguments(args: Record<string, unknown>): void {
  rejectUnknownKeys(args, DISPATCHER_KEYS);
}

/** Options + strict key validation for one `platformReportSection` family. */
export function parseReportFamilyArguments(
  family: ReportSectionFamily,
  args: Record<string, unknown>,
): PlatformReportOptions {
  const allowedKeys = REPORT_FAMILY_OPTION_KEYS[family];
  rejectUnknownKeys(args, new Set([...DISPATCHER_KEYS, ...allowedKeys]));
  return parseOptions(args, allowedKeys);
}

/** Options + the standard report key selector (`run_business_report`). */
export function parseStandardReportArguments(args: Record<string, unknown>): {
  options: PlatformReportOptions;
  reportKey: string;
} {
  rejectUnknownKeys(args, new Set([...DISPATCHER_KEYS, ...REPORT_OPTION_KEYS, "reportKey"]));
  const reportKey = optionalText(args.reportKey, "reportKey");
  if (!reportKey) throw new PlatformMcpInputError("reportKey is required.");
  if (!REPORT_KEY_PATTERN.test(reportKey)) {
    throw new PlatformMcpInputError("reportKey must be a short report key (letters, digits, underscore).");
  }
  return { options: parseOptions(args, REPORT_OPTION_KEYS), reportKey };
}

/** Options + the validated custom-report configuration (`run_business_report_query`). */
export function parseCustomReportArguments(args: Record<string, unknown>): {
  options: PlatformReportOptions;
  query: ReportConfig;
} {
  rejectUnknownKeys(args, new Set([...DISPATCHER_KEYS, ...REPORT_OPTION_KEYS, "reportQuery"]));
  const raw = args.reportQuery;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new PlatformMcpInputError("reportQuery must be a report configuration object.");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new PlatformMcpInputError("reportQuery must be JSON-serializable.");
  }
  if (typeof serialized !== "string" || serialized.length > REPORT_QUERY_MAX_CHARS) {
    throw new PlatformMcpInputError(
      `reportQuery must not exceed ${REPORT_QUERY_MAX_CHARS} characters.`,
    );
  }
  let query: ReportConfig;
  try {
    query = parseReportQuery(raw);
  } catch (error) {
    if (error instanceof PlatformReportError) {
      throw new PlatformMcpInputError(error.message);
    }
    throw error;
  }
  assertRangeBound(query.filters?.dateFrom, query.filters?.dateTo);
  return { options: parseOptions(args, REPORT_OPTION_KEYS), query };
}

/* ------------------------------------------------------------------------- */
/* Currency and unit metadata                                                */
/* ------------------------------------------------------------------------- */

export interface ReportCurrencyMetadata {
  /** Every monetary amount in `data` is an integer in this unit (storage/wire). */
  storageUnit: "rial";
  /** The business's chosen display unit from `business.prefs.currencyDisplay`. */
  displayUnit: MoneyUnit;
  /** How many Rial make one display unit: 10 for Toman, 1 for Rial. */
  rialPerDisplayUnit: 10 | 1;
  /** The one tested conversion rule; never convert without it. */
  conversionRule: string;
  note: string;
}

/**
 * Explicit metadata attached to every reporting response. Amounts in `data`
 * stay exactly as the API returned them — integer Rial — and are never
 * converted or relabelled in place; a caller that wants to display Toman uses
 * `displayUnit` with `conversionRule` (implemented by `convertRialForDisplay`).
 */
export function reportCurrencyMetadata(displayUnit: MoneyUnit): ReportCurrencyMetadata {
  const rialPerDisplayUnit = displayUnit === "toman" ? 10 : 1;
  return {
    storageUnit: "rial",
    displayUnit,
    rialPerDisplayUnit,
    conversionRule:
      displayUnit === "toman"
        ? "Toman display = trunc(Rial / 10); 1 Toman = 10 Rial"
        : "Rial display = Rial; no division",
    note:
      "All monetary amounts in data are integer Rial. Do not relabel them as Toman or convert them " +
      "without applying conversionRule and stating the unit.",
  };
}

/** The converted display value for a Rial amount under the business's chosen unit. */
export function convertRialForDisplay(rial: number, displayUnit: MoneyUnit): number {
  if (!Number.isSafeInteger(rial)) {
    throw new Error("Rial amounts must be safe integers.");
  }
  return displayUnit === "toman" ? rialToToman(rial) : rial;
}
