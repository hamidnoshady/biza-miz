/**
 * Truthful status language for the inbox (issue #1087).
 *
 * A conversation shows two independent states and must never blend them:
 *
 *  - the **canonical order** it points at — `orders.status`, the POS's own
 *    enum, which is the only authority on whether a sale completed;
 *  - the **provider sync** of the conversation — whether the last inbound event
 *    arrived cleanly.
 *
 * "Synchronization pending" is a statement about the connector, not about the
 * sale. Treating it as an order status is how a screen ends up implying a
 * remote action succeeded. The mappings below are the only place those words
 * are chosen.
 */

export const CANONICAL_ORDER_STATUSES = ["open", "held", "completed", "voided"] as const;
export type CanonicalOrderStatus = (typeof CANONICAL_ORDER_STATUSES)[number];

export type StatusTone = "active" | "positive" | "neutral" | "danger";

export function isCanonicalOrderStatus(value: unknown): value is CanonicalOrderStatus {
  return typeof value === "string" && (CANONICAL_ORDER_STATUSES as readonly string[]).includes(value);
}

export function canonicalOrderStatusLabel(status: string): string {
  switch (status) {
    case "open":
      return "در جریان";
    case "held":
      return "نگه داشته‌شده";
    case "completed":
      return "تکمیل‌شده";
    case "voided":
      return "باطل‌شده";
    default:
      // Never invent a status. An unknown value is shown as unknown.
      return "نامشخص";
  }
}

export function canonicalOrderStatusTone(status: string): StatusTone {
  switch (status) {
    case "completed":
      return "positive";
    case "voided":
      return "danger";
    case "open":
      return "active";
    default:
      return "neutral";
  }
}

export const CONVERSATION_STATUSES = ["open", "pending", "resolved"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export function isConversationStatus(value: unknown): value is ConversationStatus {
  return typeof value === "string" && (CONVERSATION_STATUSES as readonly string[]).includes(value);
}

export function conversationStatusLabel(status: string): string {
  switch (status) {
    case "open":
      return "باز";
    case "pending":
      return "در انتظار";
    case "resolved":
      return "حل‌شده";
    default:
      return "نامشخص";
  }
}

export function conversationStatusTone(status: string): StatusTone {
  if (status === "resolved") return "positive";
  if (status === "pending") return "active";
  return "neutral";
}

export const PROPOSED_ORDER_STATUSES = ["draft", "confirmed", "cancelled"] as const;
export type ProposedOrderStatus = (typeof PROPOSED_ORDER_STATUSES)[number];

export function isProposedOrderStatus(value: unknown): value is ProposedOrderStatus {
  return typeof value === "string" && (PROPOSED_ORDER_STATUSES as readonly string[]).includes(value);
}

export function proposedOrderStatusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "پیش‌نویس";
    case "confirmed":
      return "ثبت‌شده";
    case "cancelled":
      return "لغوشده";
    default:
      return "نامشخص";
  }
}

export function proposedOrderStatusTone(status: string): StatusTone {
  if (status === "confirmed") return "positive";
  if (status === "cancelled") return "danger";
  return "active";
}

export const SYNC_STATES = ["live", "idle", "degraded", "error"] as const;
export type SyncState = (typeof SYNC_STATES)[number];

export function isSyncState(value: unknown): value is SyncState {
  return typeof value === "string" && (SYNC_STATES as readonly string[]).includes(value);
}

export function syncStateLabel(state: string): string {
  switch (state) {
    case "live":
      return "همگام";
    case "idle":
      return "بدون همگام‌سازی";
    case "degraded":
      return "همگام‌سازی ناقص";
    case "error":
      return "خطای همگام‌سازی";
    default:
      return "نامشخص";
  }
}

export function syncStateTone(state: string): StatusTone {
  switch (state) {
    case "live":
      return "positive";
    case "degraded":
      return "active";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

export const IDENTITY_STATES = ["matched", "unmatched", "ambiguous", "needs_review"] as const;
export type IdentityState = (typeof IDENTITY_STATES)[number];

export function isIdentityState(value: unknown): value is IdentityState {
  return typeof value === "string" && (IDENTITY_STATES as readonly string[]).includes(value);
}

export function identityStateLabel(state: string): string {
  switch (state) {
    case "matched":
      return "هویت مشخص";
    case "unmatched":
      return "بدون مشتری";
    case "ambiguous":
      return "چند گزینهٔ هم‌سان";
    case "needs_review":
      return "نیازمند بازبینی هویت";
    default:
      return "نامشخص";
  }
}

export function identityStateTone(state: string): StatusTone {
  if (state === "matched") return "positive";
  if (state === "ambiguous" || state === "needs_review") return "active";
  return "neutral";
}
