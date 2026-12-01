/**
 * The inbox's filter vocabulary and its SQL translation (issue #1087).
 *
 * One document read three times — by the filter chips, by the API that parses
 * the query string, and by the query builder — so a chip can never name a filter
 * the server silently dropped. Framework-free so the client and the server share
 * it, and pure so the translation is unit-tested rather than only exercised
 * through a database.
 */
import { CHANNEL_KEYS, isChannelKey, type ChannelKey } from "@/lib/channels/channel-capabilities";

export const INBOX_STATUS_FILTERS = [
  { key: "all", label: "همه", description: "همهٔ گفتگوهای زنده" },
  { key: "unread", label: "خوانده‌نشده", description: "پیام تازه دارد" },
  { key: "attention", label: "نیازمند توجه", description: "هویت مبهم، خطای همگام‌سازی یا پاسخ معطل" },
  { key: "assigned", label: "سپرده‌شده", description: "به یک کارمند سپرده شده و بسته نشده" },
  { key: "resolved", label: "حل‌شده", description: "بسته‌شده؛ برای بازبینی" },
] as const;

export type InboxStatusFilter = (typeof INBOX_STATUS_FILTERS)[number]["key"];

const STATUS_KEYS = INBOX_STATUS_FILTERS.map((entry) => entry.key) as readonly string[];

export interface InboxFilters {
  status: InboxStatusFilter;
  channel: ChannelKey | null;
  memberId: string | null;
  locationId: string | null;
  q: string;
  /** Only conversations whose provider sync is failing. */
  syncFailure: boolean;
  /** Inclusive ISO date (`YYYY-MM-DD`) on the conversation's last activity. */
  from: string | null;
  /** Inclusive ISO date (`YYYY-MM-DD`). */
  to: string | null;
  page: number;
}

export const INBOX_PAGE_SIZE = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date, not merely a shape: `2026-13-01` is not a day. */
function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isInboxStatusFilter(value: unknown): value is InboxStatusFilter {
  return typeof value === "string" && STATUS_KEYS.includes(value);
}

export type ParsedInboxFilters =
  | { ok: true; filters: InboxFilters }
  | { ok: false; error: string };

/**
 * Parse the inbox query string.
 *
 * Unknown *values* are errors rather than silently ignored: `?status=unred`
 * landing on "all" would show a list the reader did not ask for and hide the
 * typo that caused it. Absent values are defaults.
 */
export function parseInboxFilters(params: URLSearchParams): ParsedInboxFilters {
  const status = params.get("status") ?? "all";
  if (!isInboxStatusFilter(status)) return { ok: false, error: "status" };

  const channelRaw = params.get("channel");
  let channel: ChannelKey | null = null;
  if (channelRaw) {
    if (!isChannelKey(channelRaw) || !(CHANNEL_KEYS as readonly string[]).includes(channelRaw)) {
      return { ok: false, error: "channel" };
    }
    channel = channelRaw;
  }

  const memberId = params.get("member")?.trim() || null;
  if (memberId && !UUID.test(memberId)) return { ok: false, error: "member" };

  const locationId = params.get("location")?.trim() || null;
  if (locationId && !UUID.test(locationId)) return { ok: false, error: "location" };

  const from = params.get("from")?.trim() || null;
  if (from && !isRealIsoDate(from)) return { ok: false, error: "from" };
  const to = params.get("to")?.trim() || null;
  if (to && !isRealIsoDate(to)) return { ok: false, error: "to" };
  if (from && to && from > to) return { ok: false, error: "range" };

  const pageRaw = Number(params.get("page") ?? 1);
  const page = Number.isInteger(pageRaw) && pageRaw >= 1 && pageRaw <= 10_000 ? pageRaw : 1;

  const q = (params.get("q") ?? "").trim().slice(0, 120);
  const syncFailure = params.get("sync") === "failed";

  return {
    ok: true,
    filters: { status, channel, memberId, locationId, q, syncFailure, from, to, page },
  };
}

export interface InboxFilterQuery {
  /** Extra clauses for the `WHERE`, each written against the `c` alias. */
  clauses: string[];
  /** Positional parameters, starting at `startIndex`. */
  params: unknown[];
}

/**
 * Translate the filters into SQL.
 *
 * Always tenant-scoped: even though RLS enforces it below, the business clause
 * is written explicitly so a `withoutTenantScope()` reader (a report, a
 * reconciliation job) cannot accidentally read every tenant.
 */
export function inboxFilterQuery(
  businessId: string,
  filters: InboxFilters,
  startIndex = 1,
): InboxFilterQuery {
  const clauses: string[] = ["c.business_id = $1"];
  const params: unknown[] = [businessId];
  let next = Math.max(startIndex, 2);

  if (filters.status === "unread") clauses.push("c.unread_count > 0");
  else if (filters.status === "attention")
    clauses.push("c.needs_attention AND c.status <> 'resolved'");
  else if (filters.status === "assigned")
    clauses.push("c.assigned_membership_id IS NOT NULL AND c.status <> 'resolved'");
  else if (filters.status === "resolved") clauses.push("c.status = 'resolved'");

  if (filters.channel) {
    clauses.push(`c.channel = $${next}`);
    params.push(filters.channel);
    next += 1;
  }
  if (filters.memberId) {
    clauses.push(`c.assigned_membership_id = $${next}`);
    params.push(filters.memberId);
    next += 1;
  }
  if (filters.locationId) {
    clauses.push(`c.location_id = $${next}`);
    params.push(filters.locationId);
    next += 1;
  }
  if (filters.syncFailure) clauses.push("c.sync_state = 'error'");
  if (filters.from) {
    clauses.push(`c.last_event_at >= $${next}::date`);
    params.push(filters.from);
    next += 1;
  }
  if (filters.to) {
    // Half-open on the next day, so a conversation at 23:59 on `to` is inside
    // the chosen range.
    clauses.push(`c.last_event_at < ($${next}::date + interval '1 day')`);
    params.push(filters.to);
    next += 1;
  }
  if (filters.q) {
    // The label, the preview and the provider id — not the encrypted party
    // fields. A linked customer's name is copied into `contact_label` when the
    // link is made, so search works without decrypting a directory.
    clauses.push(
      `(c.contact_label ILIKE $${next} OR c.last_preview ILIKE $${next} OR c.provider_conversation_id ILIKE $${next})`,
    );
    params.push(`%${escapeLike(filters.q)}%`);
    next += 1;
  }

  return { clauses, params };
}

/** `%` and `_` typed by a person are text, not wildcards. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function inboxOffset(filters: InboxFilters): number {
  return (filters.page - 1) * INBOX_PAGE_SIZE;
}
