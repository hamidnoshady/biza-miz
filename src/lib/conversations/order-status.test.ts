import { describe, expect, it } from "vitest";
import {
  CANONICAL_ORDER_STATUSES,
  CONVERSATION_STATUSES,
  IDENTITY_STATES,
  PROPOSED_ORDER_STATUSES,
  SYNC_STATES,
  canonicalOrderStatusLabel,
  canonicalOrderStatusTone,
  conversationStatusLabel,
  identityStateLabel,
  isCanonicalOrderStatus,
  proposedOrderStatusLabel,
  syncStateLabel,
} from "./order-status";

describe("canonical order status", () => {
  it("labels every status the POS enum can hold, and does not conflate them", () => {
    const labels = CANONICAL_ORDER_STATUSES.map((status) => canonicalOrderStatusLabel(status));
    expect(new Set(labels).size).toBe(labels.length);
    expect(canonicalOrderStatusLabel("completed")).toBe("تکمیل‌شده");
    expect(canonicalOrderStatusLabel("held")).not.toBe(canonicalOrderStatusLabel("completed"));
    expect(canonicalOrderStatusTone("completed")).toBe("positive");
    expect(canonicalOrderStatusTone("voided")).toBe("danger");
  });

  it("never invents a status for an unknown value", () => {
    expect(isCanonicalOrderStatus("paid")).toBe(false);
    expect(canonicalOrderStatusLabel("paid")).toBe("نامشخص");
    expect(canonicalOrderStatusTone("paid")).toBe("neutral");
  });
});

describe("sync state is not an order status", () => {
  it("keeps every provider sync word distinct from a sale state", () => {
    const syncLabels = SYNC_STATES.map((state) => syncStateLabel(state));
    const orderLabels = CANONICAL_ORDER_STATUSES.map((status) => canonicalOrderStatusLabel(status));
    for (const label of syncLabels) expect(orderLabels).not.toContain(label);
    expect(syncStateLabel("error")).toBe("خطای همگام‌سازی");
  });
});

describe("the other vocabularies", () => {
  it("labels conversation, proposal and identity states", () => {
    expect(CONVERSATION_STATUSES.map(conversationStatusLabel)).toContain("حل‌شده");
    expect(PROPOSED_ORDER_STATUSES.map(proposedOrderStatusLabel)).toEqual([
      "پیش‌نویس",
      "ثبت‌شده",
      "لغوشده",
    ]);
    expect(IDENTITY_STATES.map(identityStateLabel)).toContain("نیازمند بازبینی هویت");
    expect(identityStateLabel("ambiguous")).toBe("چند گزینهٔ هم‌سان");
  });
});
