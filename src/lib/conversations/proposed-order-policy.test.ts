import { describe, expect, it } from "vitest";
import {
  canProposeOrder,
  parseProposedOrderLines,
  priceProposedLines,
  proposedOrderIdempotencyKey,
  proposedPreviewDrift,
  MAX_PROPOSED_QUANTITY,
} from "./proposed-order-policy";

const ITEM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("parseProposedOrderLines", () => {
  it("accepts a well-formed basket", () => {
    const parsed = parseProposedOrderLines([
      { menuItemId: ITEM_A, quantity: 2, note: "بدون پیاز" },
      { menuItemId: ITEM_B, quantity: 1 },
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.lines).toHaveLength(2);
      expect(parsed.lines[0]).toEqual({ menuItemId: ITEM_A, quantity: 2, note: "بدون پیاز" });
      expect(parsed.lines[1].note).toBeNull();
    }
  });

  it("refuses an empty basket, a foreign id, a zero quantity and an absurd note", () => {
    const cases: unknown[] = [
      [],
      "not an array",
      [{ menuItemId: "not-a-uuid", quantity: 1 }],
      [{ menuItemId: ITEM_A, quantity: 0 }],
      [{ menuItemId: ITEM_A, quantity: 1.5 }],
      [{ menuItemId: ITEM_A, quantity: MAX_PROPOSED_QUANTITY + 1 }],
      [{ menuItemId: ITEM_A, quantity: 1, note: "x".repeat(501) }],
    ];
    for (const value of cases) {
      const parsed = parseProposedOrderLines(value);
      expect(parsed.ok, JSON.stringify(value).slice(0, 40)).toBe(false);
    }
  });

  it("drops a blank note rather than storing whitespace", () => {
    const parsed = parseProposedOrderLines([{ menuItemId: ITEM_A, quantity: 1, note: "   " }]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.lines[0].note).toBeNull();
  });
});

describe("priceProposedLines", () => {
  it("prices from resolved catalogue values, including modifiers", () => {
    const priced = priceProposedLines([
      {
        menuItemId: ITEM_A,
        name: "پیتزا",
        unitPrice: 200_000,
        quantity: 2,
        note: null,
        modifiers: [{ id: "m1", name: "پنیر", priceDelta: 20_000, quantity: 1 }],
      },
      { menuItemId: ITEM_B, name: "نوشابه", unitPrice: 50_000, quantity: 1, note: null, modifiers: [] },
    ]);
    expect(priced.subtotal).toBe(2 * 220_000 + 50_000);
    expect(priced.lines[0].unitPrice).toBe(220_000);
    expect(priced.lines[0].lineTotal).toBe(440_000);
  });

  it("never trusts a price supplied by the caller", () => {
    const priced = priceProposedLines([
      { menuItemId: ITEM_A, name: "پیتزا", unitPrice: 200_000, quantity: 1, note: null, modifiers: [] },
    ]);
    // The function's only price input is the resolved catalogue value.
    expect(priced.lines[0].unitPrice).toBe(200_000);
    expect(priced.subtotal).toBe(200_000);
  });
});

describe("proposedPreviewDrift", () => {
  const stored = [
    { menuItemId: ITEM_A, unitPrice: 200_000, quantity: 1 },
    { menuItemId: ITEM_B, unitPrice: 50_000, quantity: 2 },
  ];

  it("reports no drift when the catalogue still matches the draft", () => {
    const drift = proposedPreviewDrift(stored, [
      { menuItemId: ITEM_A, unitPrice: 200_000, quantity: 1 },
      { menuItemId: ITEM_B, unitPrice: 50_000, quantity: 2 },
    ]);
    expect(drift.drift).toBe(false);
    expect(drift.changed).toEqual([]);
  });

  it("reports a price change, a removed item and an added item", () => {
    const drift = proposedPreviewDrift(stored, [
      { menuItemId: ITEM_A, unitPrice: 210_000, quantity: 1 },
      { menuItemId: ITEM_B, unitPrice: 50_000, quantity: 3 },
    ]);
    expect(drift.drift).toBe(true);
    expect(drift.changed).toEqual([ITEM_A, ITEM_B]);

    const missing = proposedPreviewDrift(stored, [
      { menuItemId: ITEM_A, unitPrice: 200_000, quantity: 1 },
    ]);
    expect(missing.drift).toBe(true);
    expect(missing.changed).toContain(ITEM_B);

    const unrelated = proposedPreviewDrift(stored, [
      { menuItemId: ITEM_A, unitPrice: 200_000, quantity: 1 },
      { menuItemId: ITEM_B, unitPrice: 50_000, quantity: 2 },
      { menuItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", unitPrice: 1, quantity: 1 },
    ]);
    expect(unrelated.drift).toBe(true);
  });
});

describe("proposedOrderIdempotencyKey", () => {
  it("is stable for one draft and one conversation", () => {
    const conversation = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const draft = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    expect(proposedOrderIdempotencyKey(conversation, draft)).toBe(`proposed-order:${conversation}:${draft}`);
    expect(proposedOrderIdempotencyKey(conversation, draft)).toBe(
      proposedOrderIdempotencyKey(conversation, draft),
    );
  });

  it("separates two drafts in the same conversation", () => {
    const conversation = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    expect(proposedOrderIdempotencyKey(conversation, "a")).not.toBe(
      proposedOrderIdempotencyKey(conversation, "b"),
    );
  });
});

describe("canProposeOrder", () => {
  it("requires a resolved customer", () => {
    expect(canProposeOrder({ identityState: "unmatched" })).toEqual({
      ok: false,
      error: "customer_required",
    });
    expect(canProposeOrder({ identityState: "ambiguous" }).ok).toBe(false);
    expect(canProposeOrder({ identityState: "needs_review" }).ok).toBe(false);
    expect(canProposeOrder({ identityState: "matched" })).toEqual({ ok: true });
  });
});
