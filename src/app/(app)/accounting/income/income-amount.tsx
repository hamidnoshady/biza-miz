import type { ReactNode } from "react";
import { formatMoneyText, moneyUnitLabel, type MoneyUnit } from "@/lib/money";

/**
 * A signed income amount inside the Persian RTL register. The numeric part is
 * isolated LTR so a leading minus stays before the digits; the unit is kept
 * separate so bidi reordering never moves the sign past the number.
 */
export function IncomeAmountValue({ rial, unit }: { rial: string; unit: MoneyUnit }): ReactNode {
  return <bdi dir="ltr">{formatMoneyText(rial, unit, { withUnit: false })}</bdi>;
}

export function IncomeAmount({ rial, unit }: { rial: string; unit: MoneyUnit }): ReactNode {
  return (
    <>
      <IncomeAmountValue rial={rial} unit={unit} /> <span>{moneyUnitLabel(unit)}</span>
    </>
  );
}
