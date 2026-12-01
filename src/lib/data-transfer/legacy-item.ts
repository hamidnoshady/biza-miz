/**
 * Pure identity and value rules for a legacy inventory catalogue.
 *
 * A real export has no SKU: the identity is the product's name plus its
 * sub-group, sale price and average cost. Deriving a stable key from exactly
 * those facts is what lets a second upload find the item it created the first
 * time instead of duplicating the catalogue — and what lets the header of a
 * 6,000-row file be imported without inventing a code the source never had.
 *
 * The file also writes a sentinel quantity (1,000,000,000) on its grand-total
 * row. That is not a count, and a negative quantity is a return the opening
 * balance cannot represent; both are treated as "no stock movement", while the
 * item itself is still created.
 */
import { createHash } from "node:crypto";

/** Quantities at or above this are the file's own total marker, not a count. */
export const LEGACY_QUANTITY_SENTINEL = 1_000_000_000;

export function legacyIntegerRial(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : null;
}

export function legacyQuantity(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 1000) / 1000 : null;
}

export function legacyItemIdentity(values: Record<string, unknown>): string {
  // Exact, trimmed source text — the same key the operator's file uses. Case
  // and internal spacing are part of the source's identity here: folding them
  // merges rows the source treats as two catalogue entries, which is the one
  // thing a migration must not do silently.
  const name = String(values.name ?? "").trim();
  const subgroup = String(values.subgroupName ?? "").trim();
  const sale = legacyIntegerRial(values.salePrice) ?? 0;
  const cost = legacyIntegerRial(values.avgCost) ?? 0;
  return createHash("sha256")
    .update(`${name}\u0000${subgroup}\u0000${sale}\u0000${cost}`)
    .digest("hex");
}

/**
 * The quantity that actually becomes an opening stock movement.
 *
 *  - blank, zero or negative → no movement (a return is not an opening count);
 *  - the file's grand-total sentinel → no movement;
 *  - otherwise the count, to three decimals (the stock ledger's precision).
 */
export function openingStockQuantity(value: unknown): number {
  const quantity = legacyQuantity(value);
  if (quantity === null || quantity <= 0 || quantity >= LEGACY_QUANTITY_SENTINEL) return 0;
  return quantity;
}
