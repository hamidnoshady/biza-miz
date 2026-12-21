/**
 * The POS V19 cart's arithmetic, kept framework-free and tested directly.
 *
 * A line stores the unit price the operator saw, an optional per-line
 * discount, and a VAT rate. The preview always recomputes from those three
 * numbers, so changing a quantity cannot leave a stale total on screen, and
 * the server's own re-price remains the authority at submission.
 */

export interface PosCartLineTotalsInput {
  unitPrice: number;
  quantity: number;
  /** Rial, whole, never negative. */
  discount: number;
  vatPercent: number;
}

export interface PosCartLineTotals {
  gross: number;
  discount: number;
  net: number;
  vat: number;
  total: number;
}

export function lineTotals(input: PosCartLineTotalsInput): PosCartLineTotals {
  const quantity = Math.max(0, Math.trunc(input.quantity));
  const unitPrice = Math.max(0, Math.trunc(input.unitPrice));
  const gross = unitPrice * quantity;
  const discount = Math.min(gross, Math.max(0, Math.trunc(input.discount)));
  const net = gross - discount;
  const vat = Math.round(net * (Math.max(0, input.vatPercent) / 100));
  return { gross, discount, net, vat, total: net + vat };
}

export interface PosCartTotals {
  count: number;
  subtotal: number;
  lineDiscount: number;
  orderDiscount: number;
  vat: number;
  total: number;
}

export type PosOrderDiscount =
  | { type: "percent"; value: number }
  | { type: "amount"; value: number };

export function cartTotals(
  lines: readonly (PosCartLineTotalsInput & { quantity: number })[],
  orderDiscountInput: number | PosOrderDiscount | null = 0,
): PosCartTotals {
  let count = 0;
  let subtotal = 0;
  let lineDiscount = 0;
  let vat = 0;
  for (const line of lines) {
    const totals = lineTotals(line);
    count += Math.max(0, Math.trunc(line.quantity));
    subtotal += totals.gross;
    lineDiscount += totals.discount;
    vat += totals.vat;
  }
  const netBeforeOrderDiscount = subtotal - lineDiscount;
  const normalized: PosOrderDiscount =
    typeof orderDiscountInput === "number"
      ? { type: "percent", value: orderDiscountInput }
      : orderDiscountInput ?? { type: "percent", value: 0 };
  const orderDiscount =
    normalized.type === "amount"
      ? Math.min(netBeforeOrderDiscount, Math.max(0, Math.trunc(normalized.value)))
      : Math.round(netBeforeOrderDiscount * (Math.min(100, Math.max(0, normalized.value)) / 100));
  // The preview's VAT used the pre-order-discount net. An order-level discount
  // taken at the till is re-priced authoritatively on the server.
  return {
    count,
    subtotal,
    lineDiscount,
    orderDiscount,
    vat,
    total: Math.max(0, netBeforeOrderDiscount - orderDiscount + vat),
  };
}
