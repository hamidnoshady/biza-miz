"use client";

/**
 * Small shared vocabulary for the V19 orders pages.
 *
 * The labels live here so the queue, the archive and the drawer cannot drift
 * on what `held` or `takeaway` is called in Persian. Money is rendered through
 * one component for the same reason: a negative amount has to be isolated to
 * LTR everywhere, not only on the page that happened to be audited.
 */

import type { ReactNode } from "react";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";

export type OrderStatus = "open" | "held" | "completed" | "voided";
export type OrderType = "dine_in" | "takeaway" | "delivery" | "retail";

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  open: "باز",
  held: "نگه‌داشته",
  completed: "تکمیل‌شده",
  voided: "باطل‌شده",
};

export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  dine_in: "حضوری",
  takeaway: "بیرون‌بر",
  delivery: "ارسالی",
  retail: "فاکتور فروش",
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: "نقدی",
  card: "کارت‌خوان",
  card_to_card: "کارت‌به‌کارت",
  online: "آنلاین",
  credit: "نسیه",
  cashback: "بازگشت اعتبار",
};

export function paymentMethodLabel(value: string): string {
  return PAYMENT_METHOD_LABELS[value] ?? "نامشخص";
}

export function statusTone(status: OrderStatus): "open" | "held" | "completed" | "voided" {
  return status;
}

export function normalizeSearch(value: string): string {
  return value
    .toLocaleLowerCase("fa-IR")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
}

/** The business's money unit, with a negative sign that cannot flip edges. */
export function MoneyValue({
  value,
  withUnit = false,
  className = "",
}: {
  value: string | number;
  withUnit?: boolean;
  className?: string;
}) {
  const money = useMoney();
  const raw = String(value);
  let text = "—";
  try {
    text = money.formatText(raw, { withUnit });
  } catch {
    text = "—";
  }
  const negative = raw.trim().startsWith("-") && text !== "—";
  return (
    <span className={`v19o-money ${className}`.trim()} dir={negative ? "ltr" : undefined}>
      {text}
    </span>
  );
}

export function UnitLabel() {
  const money = useMoney();
  return <span className="v19o-unit">{money.unitLabel}</span>;
}

export function PersianNumber({ value, children }: { value?: number | string; children?: ReactNode }) {
  if (children !== undefined) return <>{children}</>;
  return <>{toPersianDigits(value ?? 0)}</>;
}
