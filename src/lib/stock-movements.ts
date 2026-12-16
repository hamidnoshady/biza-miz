/**
 * The stock ledger's vocabulary — the «سند انبار» / cardex read.
 *
 * Kept framework-free and DB-free so the screen, the API and the tests name a
 * movement the same way. The balance itself is computed by the database's
 * window function, not here: one definition of "the quantity after this row".
 */
export const STOCK_MOVEMENT_TYPES = [
  "purchase",
  "sale",
  "waste",
  "adjustment",
  "transfer_in",
  "transfer_out",
] as const;

export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  purchase: "خرید",
  sale: "فروش",
  waste: "ضایعات",
  adjustment: "اصلاح شمارش",
  transfer_in: "انتقال ورودی",
  transfer_out: "انتقال خروجی",
};

export function isStockMovementType(value: string | null | undefined): value is StockMovementType {
  return typeof value === "string" && (STOCK_MOVEMENT_TYPES as readonly string[]).includes(value);
}

export function movementTypeLabel(type: string): string {
  return isStockMovementType(type)
    ? STOCK_MOVEMENT_TYPE_LABELS[type]
    : type;
}

/**
 * A movement's direction from its signed quantity. The enum says what caused
 * it; the sign says which way the stock went, and a correction can be either.
 */
export function movementDirection(quantity: string | number): "in" | "out" | "none" {
  const value = Number(quantity);
  if (!Number.isFinite(value) || value === 0) return "none";
  return value > 0 ? "in" : "out";
}

/**
 * Integer Rial text for the ledger's money columns.
 *
 * `stock_movements.unit_cost` is `numeric(24,9)` since migration 0012, so a
 * raw `::text` carries a fractional tail ("1000.000000000"); the platform's
 * money formatters accept only integer Rial text and throw otherwise. Round
 * half-away-from-zero (PostgreSQL's numeric round) so the ledger and a SQL
 * `round(unit_cost)` agree, and return null for anything non-numeric so a
 * display can fall back to «—» instead of crashing the screen.
 */
export function integerRialText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  if (/^-?\d+$/.test(text)) return text;
  if (!/^-?\d+\.\d+$/.test(text)) return null;
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ""] = unsigned.split(".");
  const rounded =
    fraction.length > 0 && fraction.charCodeAt(0) >= 0x35 // "5"
      ? (BigInt(whole) + 1n).toString()
      : whole;
  const normalized = rounded.replace(/^0+(?=\d)/, "");
  return negative && normalized !== "0" ? `-${normalized}` : normalized;
}
