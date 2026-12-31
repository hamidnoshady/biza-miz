import { formatPersianNumericText, toPersianDigits } from "@/lib/digits";
import { minorToMajorText } from "@/lib/multicurrency";

export interface SettlementReviewApplication {
  lineId: string;
  entryId: string;
  foreignApplied: string;
}

export interface SettlementReviewCopy {
  heading: string;
  allocations: { key: string; amount: string; entryId: string }[];
  totals: string;
}

/** Confirmation copy for a reviewed FX settlement: total, per-lot split and localized rate. */
export function buildSettlementReviewCopy(input: {
  amountMode: boolean;
  currencyCode: string;
  precision: number;
  foreignApplied: string;
  booked: string;
  settled: string;
  difference: string;
  rate: string;
  applications: SettlementReviewApplication[];
  formatMoney: (amount: string, options?: { withUnit?: boolean }) => string;
}): SettlementReviewCopy {
  const foreign = (minor: string) =>
    `${formatPersianNumericText(minorToMajorText(BigInt(minor), input.precision))} ${input.currencyCode}`;
  const heading =
    `تسویه ${input.currencyCode} برای ${toPersianDigits(input.applications.length)} قلم` +
    `${input.amountMode ? " (همهٔ اقلام باز، از قدیمی‌ترین)" : ""} — جمع ${foreign(input.foreignApplied)}`;
  const allocations = input.applications.map((application, index) => ({
    key: `${application.lineId}:${index}`,
    amount: foreign(application.foreignApplied),
    entryId: application.entryId.slice(0, 8),
  }));
  const outcome = input.difference.startsWith("-")
    ? `زیان ${input.formatMoney(input.difference.slice(1), { withUnit: true })}`
    : input.difference !== "0"
      ? `سود ${input.formatMoney(input.difference, { withUnit: true })}`
      : "بدون اثر";
  const totals =
    `نرخ امروز (ریال): ${formatPersianNumericText(input.rate)}` +
    ` · به نرخ ثبت: ${input.formatMoney(input.booked, { withUnit: true })}` +
    ` · معادل امروز: ${input.formatMoney(input.settled, { withUnit: true })}` +
    ` · ${outcome}`;
  return { heading, allocations, totals };
}
