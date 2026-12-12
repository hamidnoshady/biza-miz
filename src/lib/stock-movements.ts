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
