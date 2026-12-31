/**
 * Issue #1343 — pure request contract for the Demo session management slice.
 *
 * The Demo stack is a separate deployment/database, and `platform_demo_sessions`
 * is the only demo lifecycle state that exists in the schema today. Keeping the
 * query/body validation here makes the route thin and lets the bounds be
 * unit-tested without a database or a mocked HTTP request.
 */
import { isIndustry, type Industry } from "./industries";

export const DEMO_SESSION_STATUSES = [
  "active",
  "provisioning",
  "cleanup",
  "expired",
  "revoked",
] as const;
export type DemoSessionStatus = (typeof DEMO_SESSION_STATUSES)[number];

export const DEMO_SESSION_LIMIT_DEFAULT = 25;
export const DEMO_SESSION_LIMIT_MAX = 100;
export const DEMO_SESSION_OFFSET_MAX = 1_000_000;
export const DEMO_SESSION_QUERY_MAX = 100;
export const DEMO_TERMINATE_REASON_MAX = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  if (!/^\d{1,9}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

export interface DemoSessionListParams {
  status: DemoSessionStatus | null;
  industry: Industry | null;
  query: string;
  limit: number;
  offset: number;
}

export function parseDemoSessionListParams(
  params: URLSearchParams,
): { ok: true; value: DemoSessionListParams } | { ok: false; error: string } {
  const queryText = params.get("q")?.trim() ?? "";
  if (queryText.length > DEMO_SESSION_QUERY_MAX) {
    return { ok: false, error: "invalid_demo_query" };
  }

  const rawStatus = params.get("status");
  let status: DemoSessionStatus | null = null;
  if (rawStatus !== null && rawStatus !== "") {
    if (!(DEMO_SESSION_STATUSES as readonly string[]).includes(rawStatus)) {
      return { ok: false, error: "invalid_demo_status" };
    }
    status = rawStatus as DemoSessionStatus;
  }

  const rawIndustry = params.get("industry");
  let industry: Industry | null = null;
  if (rawIndustry !== null && rawIndustry !== "") {
    if (!isIndustry(rawIndustry)) return { ok: false, error: "invalid_demo_industry" };
    industry = rawIndustry;
  }

  const rawLimit = params.get("limit");
  const limit =
    rawLimit === null || rawLimit === ""
      ? DEMO_SESSION_LIMIT_DEFAULT
      : parseBoundedInt(rawLimit, 1, DEMO_SESSION_LIMIT_MAX);
  if (limit === null) return { ok: false, error: "invalid_demo_limit" };

  const rawOffset = params.get("offset");
  const offset =
    rawOffset === null || rawOffset === ""
      ? 0
      : parseBoundedInt(rawOffset, 0, DEMO_SESSION_OFFSET_MAX);
  if (offset === null) return { ok: false, error: "invalid_demo_offset" };

  return { ok: true, value: { status, industry, query: queryText, limit, offset } };
}

export function escapeDemoLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export interface DemoTerminateInput {
  id: string;
  reason: string | null;
}

export function parseDemoTerminateInput(
  body: unknown,
): { ok: true; value: DemoTerminateInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "bad_request" };
  }
  const record = body as Record<string, unknown>;
  if (record.action !== "terminate") return { ok: false, error: "invalid_action" };
  if (typeof record.id !== "string") return { ok: false, error: "invalid_demo_session_id" };
  const id = record.id.trim().toLowerCase();
  if (!UUID_RE.test(id)) return { ok: false, error: "invalid_demo_session_id" };

  let reason: string | null = null;
  if (record.reason !== undefined && record.reason !== null && record.reason !== "") {
    if (typeof record.reason !== "string") return { ok: false, error: "invalid_demo_reason" };
    const trimmed = record.reason.trim();
    if (trimmed.length > DEMO_TERMINATE_REASON_MAX) {
      return { ok: false, error: "invalid_demo_reason" };
    }
    reason = trimmed.length > 0 ? trimmed : null;
  }

  return { ok: true, value: { id, reason } };
}
