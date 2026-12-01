/**
 * The safety rules for turning an inquiry into a proposed order (issue #1087).
 *
 * A proposed order is a *draft*: it names a real customer, real catalogue items
 * and a preview priced by the server. It has no financial or inventory effect.
 * These functions are pure so the rules that decide "may this become an order"
 * are tested without a database; the service that writes the rows and the
 * canonical `createOrder` call is deliberately thin around them.
 *
 * The one rule worth stating twice: **the caller's prices are never used.** The
 * only price input is `PreparedItem` from `resolveCartItems`, which reads the
 * catalogue. An inquiry that says «۲۰۰ هزار تومان» is a message, not a price.
 */

export const MAX_PROPOSED_QUANTITY = 99;
export const MAX_PROPOSED_LINES = 50;
export const MAX_PROPOSED_NOTE = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProposedOrderLineInput {
  menuItemId: string;
  quantity: number;
  note: string | null;
}

export type ParsedProposedLines =
  | { ok: true; lines: ProposedOrderLineInput[] }
  | { ok: false; error: "invalid_lines" | "empty_lines" | "too_many_lines" };

/**
 * Validate the shape a client sent. Anything malformed is refused by name
 * rather than coerced: a line with quantity 0 is not a line, and a foreign id is
 * not a product.
 */
export function parseProposedOrderLines(value: unknown): ParsedProposedLines {
  if (!Array.isArray(value)) return { ok: false, error: "invalid_lines" };
  if (value.length === 0) return { ok: false, error: "empty_lines" };
  if (value.length > MAX_PROPOSED_LINES) return { ok: false, error: "too_many_lines" };

  const lines: ProposedOrderLineInput[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return { ok: false, error: "invalid_lines" };
    const record = entry as Record<string, unknown>;
    const menuItemId = record.menuItemId;
    const quantity = record.quantity;
    const note = record.note;
    if (typeof menuItemId !== "string" || !UUID.test(menuItemId)) {
      return { ok: false, error: "invalid_lines" };
    }
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_PROPOSED_QUANTITY
    ) {
      return { ok: false, error: "invalid_lines" };
    }
    if (note !== undefined && note !== null && typeof note !== "string") {
      return { ok: false, error: "invalid_lines" };
    }
    const trimmedNote = typeof note === "string" ? note.trim() : "";
    if (trimmedNote.length > MAX_PROPOSED_NOTE) return { ok: false, error: "invalid_lines" };
    lines.push({ menuItemId, quantity, note: trimmedNote || null });
  }
  return { ok: true, lines };
}

/** The subset of `PreparedItem` this policy needs. */
export interface PricedSourceItem {
  menuItemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  note: string | null;
  modifiers: { id: string; name: string; priceDelta: number; quantity: number }[];
}

export interface PricedProposedLine {
  menuItemId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  note: string | null;
}

export interface PricedProposedOrder {
  lines: PricedProposedLine[];
  subtotal: number;
}

/**
 * Price a resolved basket. `unitPrice` includes its modifiers, so a stored line
 * and a freshly resolved line are comparable by that number alone.
 */
export function priceProposedLines(items: readonly PricedSourceItem[]): PricedProposedOrder {
  const lines = items.map((item) => {
    const unitPrice =
      item.unitPrice + item.modifiers.reduce((sum, modifier) => sum + modifier.priceDelta * modifier.quantity, 0);
    return {
      menuItemId: item.menuItemId,
      name: item.name,
      unitPrice,
      quantity: item.quantity,
      lineTotal: unitPrice * item.quantity,
      note: item.note,
    };
  });
  return { lines, subtotal: lines.reduce((sum, line) => sum + line.lineTotal, 0) };
}

export interface StoredProposedLine {
  menuItemId: string;
  unitPrice: number;
  quantity: number;
}

/**
 * Has the catalogue moved since the draft was priced?
 *
 * Confirmation re-prices; if anything changed, the person must look again
 * rather than have the draft silently become a different sale. A line that
 * disappeared counts as a change, and so does one that appeared.
 */
export function proposedPreviewDrift(
  stored: readonly StoredProposedLine[],
  current: readonly StoredProposedLine[],
): { drift: boolean; changed: string[] } {
  const byId = new Map(current.map((line) => [line.menuItemId, line]));
  const seen = new Set<string>();
  const changed: string[] = [];
  for (const line of stored) {
    const now = byId.get(line.menuItemId);
    seen.add(line.menuItemId);
    if (!now || now.unitPrice !== line.unitPrice || now.quantity !== line.quantity) {
      changed.push(line.menuItemId);
    }
  }
  for (const line of current) {
    if (!seen.has(line.menuItemId)) changed.push(line.menuItemId);
  }
  return { drift: changed.length > 0, changed };
}

/**
 * The key that makes a draft produce one order, whichever way confirmation is
 * sent twice. It names the conversation and the draft, so two drafts remain two
 * distinct proposals.
 */
export function proposedOrderIdempotencyKey(conversationId: string, draftId: string): string {
  return `proposed-order:${conversationId}:${draftId}`;
}

export type ProposeOrderGate = { ok: true } | { ok: false; error: "customer_required" };

/**
 * Only a resolved customer may receive a proposed order. An ambiguous or
 * unreviewed identity is a decision a person must make first — attaching a sale
 * to the wrong person is worse than a visible gap.
 */
export function canProposeOrder(input: { identityState: string }): ProposeOrderGate {
  return input.identityState === "matched" ? { ok: true } : { ok: false, error: "customer_required" };
}
