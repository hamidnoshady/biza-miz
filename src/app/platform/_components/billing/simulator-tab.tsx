"use client";

/**
 * #1379 — read-only canonical commercial simulator tab.
 *
 * Previews the three commercial models through the same resolver/quote readers
 * that price real charges:
 *  - subscription: plan quote with configured 1/3/12-month discounts, tax and
 *    an optional simulated coupon (never reserved);
 *  - payg: one meter's usage against the business allowance, published price
 *    version, benefit precedence and wallet balance;
 *  - hybrid: one service's setup, enabled-time rental, active prepaid/grant
 *    coverage and published prepaid-term offers.
 *
 * Nothing here writes: no quote is stored, no coupon held, no benefit edited,
 * no service activated and no wallet debited.
 */
import { useEffect, useState, type FormEvent } from "react";
import { platformFetch } from "@/lib/platform-client";
import { BillingPriceHistoryCard } from "./price-history-card";
import {
  MAX_SIMULATOR_SCENARIO_NAME,
  readSimulatorScenarios,
  upsertSimulatorScenario,
  writeSimulatorScenarios,
  type SavedSimulatorScenario,
  type SimulatorScenarioInput,
} from "./simulator-scenarios";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { parseSafeIntInput, tomanLabel } from "@/lib/platform-money";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { usePlatformQuery } from "../../_lib/use-platform-data";
import {
  Button,
  Card,
  ErrorBox,
  Field,
  InfoBox,
  inputClass,
  selectClass,
} from "../../ui";

interface PlanOption {
  key: string;
  name?: string;
}
interface MeterOption {
  key: string;
  name?: string;
  unit?: string;
}
interface ServiceOption {
  kind: string;
  key: string;
  label?: string;
}

interface PlanBenefitPreview {
  benefitId: string;
  inclusion: "included" | "discounted" | "uncovered";
  approved: boolean;
  discountBasisPoints: number;
  chargesTariffWhenIncluded: boolean;
  providerCostPolicy: "pass_through" | "absorbed" | null;
  policyVersion: number;
  capabilityKey: string;
  serviceKind: string | null;
  serviceKey: string | null;
  meterKey: string | null;
}

interface QuoteLine {
  kind: string;
  key: string;
  quantity: number;
  unitAmountRial: number;
  grossRial: number;
  discountRial: number;
  netRial: number;
  priceVersion: { id: string; version: number } | null;
}

interface PlanQuote {
  planKey: string;
  termMonths: number;
  lines: QuoteLine[];
  totals: {
    grossRial: number;
    discountRial: number;
    couponDiscountRial: number;
    taxRial: number;
    netRial: number;
  };
  period: { start: string; end: string };
  issuedAt: string;
  expiresAt: string;
  stackingPolicy: string;
}

interface PromotionPolicy {
  termDiscountRates: Record<string, number>;
  stackingPolicy: string;
}

interface WalletImpact {
  requirementRial: number;
  balanceRial: number;
  shortfallRial: number;
}

interface ChargeLine {
  benefitId: string;
  kind: string;
  capabilityKey: string;
  quantity: number;
  chargeableQuantity: number;
  includedQuantity: number;
  unit: string | null;
  unitAmountRial: number;
  unitSize: number;
  priceState: string;
  priceVersion: { id: string; version: number } | null;
  policyVersion: number;
  grossRial: number;
  allowanceRial: number;
  inclusionRial: number;
  discountRial: number;
  netRial: number;
  coveredByPrepaidTerm: boolean;
  explanation: { code: string } | null;
}

interface ResolvedCharge {
  ok: boolean;
  model: string;
  lines: ChargeLine[];
  refusals: Array<{ benefitId: string; kind: string; code: string }>;
  totals: {
    grossRial: number;
    allowanceRial: number;
    inclusionRial: number;
    discountRial: number;
    netRial: number;
  };
  walletRequirementRial: number;
  shortfallRial: number;
}

interface CouponPreview {
  code: string;
  found: boolean;
  eligible: boolean;
  refusal: string | null;
  termMonths: number;
  minTermMonths: number | null;
  termEligible: boolean | null;
  status: "active" | "paused" | "retired" | null;
  discountKind: "percent" | "fixed" | null;
  percentBasisPoints: number | null;
  amountRial: number | null;
  validFrom: string | null;
  validUntil: string | null;
  expired: boolean | null;
  notYetValid: boolean | null;
  maxRedemptions: number | null;
  redeemedCount: number | null;
  remainingUses: number | null;
  maxRedemptionsPerBusiness: number | null;
  businessRedeemedCount: number | null;
  activeBusinessHold: boolean;
  activeBusinessHoldUntil: string | null;
  businessRemainingUses: number | null;
}

interface PlanSimulation {
  mode: "plan";
  readOnly: true;
  simulatedAt: string;
  planKey: string;
  termMonths: number;
  policyVersion: number;
  taxRateBps: number;
  taxRate: number;
  termDiscountRate: number;
  stackingPolicy: string;
  promotionPolicy: PromotionPolicy;
  couponPreview?: CouponPreview | null;
  benefits: PlanBenefitPreview[];
  quote: PlanQuote | null;
  refusal: string | null;
}

interface PaygSimulation {
  mode: "payg";
  readOnly: true;
  simulatedAt: string;
  businessId: string;
  meterKey: string;
  quantity: number;
  capabilityKey: string;
  planKey: string;
  policyVersion: number;
  allowance: {
    includedQuantity: number;
    usedQuantity: number;
    overageEnabled: boolean;
    hardLimit: number | null;
    resetPeriod: string;
  } | null;
  benefit: PlanBenefitPreview | null;
  providerCostPolicy: "pass_through" | "absorbed" | null;
  price: {
    id: string;
    version: number;
    unitAmountRial: number;
    unitSize: number;
    unit: string;
  } | null;
  charge: ResolvedCharge;
  wallet: WalletImpact;
}

interface HybridSimulation {
  mode: "hybrid";
  readOnly: true;
  simulatedAt: string;
  businessId: string;
  identity: { kind: string; key: string; runtimeInstanceId: string };
  planKey: string;
  policyVersion: number;
  tariff: {
    id: string;
    version: number;
    published: boolean;
    setupMode: "fixed" | "hour_equivalent";
    setupFixedRial: number;
    setupEquivalentHours: number;
    hourlyRateRial: number;
    effectiveFrom: string;
  } | null;
  setupBenefit: PlanBenefitPreview | null;
  rentalBenefit: PlanBenefitPreview | null;
  activeTerm: {
    termMonths: number;
    periodStart: string;
    periodEnd: string;
    priceRial: number;
    priceVersion: number | null;
  } | null;
  complimentaryGrant: {
    waiveSetup: boolean;
    waiveRental: boolean;
    startsAt: string;
    expiresAt: string | null;
  } | null;
  activationState: string | null;
  setupPaid: boolean;
  setup: ResolvedCharge;
  rental: ResolvedCharge;
  termOffers: Array<{
    termMonths: number;
    priceRial: number;
    priceVersion: number;
    offerId: string;
    independentApp: boolean;
    effectiveFrom: string;
  }>;
  wallet: WalletImpact;
}

type SimulationResult = PlanSimulation | PaygSimulation | HybridSimulation;
type Mode = "plan" | "payg" | "hybrid";

const MODE_LABELS: Record<Mode, string> = {
  plan: "اشتراک پلن",
  payg: "مصرف PAYG",
  hybrid: "سرویس ترکیبی (Setup + Rental)",
};

const QUOTE_LINE_LABELS: Record<string, string> = {
  plan_base: "پایهٔ پلن",
  recurring_addon: "افزونهٔ ماهانه",
  one_off_addon: "افزونهٔ یک‌باره",
  term_discount: "تخفیف مدت",
  coupon_discount: "تخفیف کوپن",
  tax: "مالیات",
};

const INCLUSION_LABELS: Record<string, string> = {
  included: "شامل",
  discounted: "تخفیف‌دار",
  uncovered: "خارج از پوشش",
};

const STACKING_LABELS: Record<string, string> = {
  best_single: "بهترین تخفیف (بدون جمع)",
  stack: "جمع تخفیف‌ها",
};

const COUPON_STATUS_LABELS: Record<string, string> = {
  active: "فعال",
  paused: "متوقف",
  retired: "بازنشسته",
};

const COUPON_REFUSAL_LABELS: Record<string, string> = {
  coupon_not_found: "کد کوپن پیدا نشد.",
  coupon_inactive: "کوپن فعال نیست.",
  coupon_not_yet_valid: "زمان شروع اعتبار کوپن نرسیده است.",
  coupon_expired: "کوپن منقضی شده است.",
  coupon_term_not_eligible: "کوپن برای مدت انتخاب‌شده مجاز نیست.",
  coupon_already_used: "این کسب‌وکار سهمیهٔ استفاده از کوپن را مصرف کرده است.",
  coupon_exhausted: "ظرفیت کل کوپن به پایان رسیده است.",
};

const EXPLANATION_LABELS: Record<string, string> = {
  published_tariff: "تعرفهٔ منتشرشده",
  published_free: "تعرفهٔ رایگان",
  complimentary_grant: "گرنت رایگان",
  plan_included: "شامل پلن",
  plan_included_tariff_permitted: "شامل پلن با تعرفهٔ مجاز",
  plan_discounted: "تخفیف پلن",
  allowance_included: "درون سهمیه",
  allowance_overage: "مازاد سهمیه",
  prepaid_term_coverage: "پوشش ترم پیش‌پرداخت",
  prepaid_term_purchase: "خرید ترم پیش‌پرداخت",
  provider_cost_passed_through: "عبور هزینهٔ تأمین‌کننده",
  provider_cost_absorbed: "جذب هزینهٔ تأمین‌کننده",
  unapproved_benefit_ignored: "مزیت تأییدنشده",
  benefit_identity_mismatch: "شناسهٔ مزیت نامطابق",
};

const REFUSAL_LABELS: Record<string, string> = {
  plan_not_found: "پلن پیدا نشد.",
  plan_not_purchasable: "پلن فعال/قابل خرید نیست.",
  plan_price_missing: "قیمت منتشرشده برای پلن وجود ندارد.",
  invalid_quantity: "مقدار واردشده معتبر نیست.",
  missing_benefit_identity: "شناسهٔ مزیت ناقص است.",
  invalid_benefit_identity: "شناسهٔ مزیت نامعتبر است.",
  no_published_price: "قیمت منتشرشده‌ای برای این مورد وجود ندارد.",
  ambiguous_overlap: "هم‌پوشانی مبهم بین مزیت‌ها.",
  incompatible_overlap: "هم‌پوشانی ناسازگار بین مزیت‌ها.",
  allowance_hard_limit: "مصرف از سقف سخت سهمیه عبور کرده است.",
  overage_disabled: "مازاد مصرف برای این کنتور غیرفعال است.",
};

const API_ERROR_LABELS: Record<string, string> = {
  unauthorized: "نشست مدیریت معتبر نیست.",
  forbidden: "دسترسی مشاهدهٔ صورت‌حساب را ندارید.",
  bad_request: "درخواست نامعتبر است.",
  invalid_mode: "مدل تجاری انتخاب‌شده معتبر نیست.",
  invalid_plan: "کلید پلن را وارد کنید.",
  invalid_term: "مدت دوره باید ۱، ۳ یا ۱۲ ماه باشد.",
  invalid_policy_version: "نسخهٔ سیاست باید عدد صحیح نامنفی باشد.",
  invalid_coupon: "کد، نوع یا مقدار کوپن معتبر نیست.",
  invalid_business: "شناسهٔ کسب‌وکار باید UUID معتبر باشد.",
  invalid_meter: "کلید کنتور را وارد کنید.",
  invalid_quantity: "مقدار مصرف باید عدد صحیح نامنفی باشد.",
  invalid_service: "شناسهٔ سرویس باید به شکل kind:key معتبر باشد.",
  invalid_seconds: "مدت فعال‌بودن باید عدد صحیح نامنفی (ثانیه) باشد.",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pct(rate: number): string {
  return `${toPersianDigits(String(Number((rate * 100).toFixed(2))))}٪`;
}

function taxPct(bps: number): string {
  return `${toPersianDigits(String(Number((bps / 100).toFixed(2))))}٪`;
}

function policyLabel(version: number | null | undefined): string {
  if (version === null || version === undefined) return "—";
  return version === 0 ? "۰ (پایه/بدون ارتقا)" : toPersianDigits(version);
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return formatJalali(value, { withMonthName: true, withTime: true });
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-background/60 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-sm font-semibold tabular-nums text-foreground wrap-anywhere">{value}</div>
    </div>
  );
}

function ChargeCard({ title, charge, wallet }: { title: string; charge: ResolvedCharge; wallet?: WalletImpact }) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3">
      <h4 className="mb-2 text-sm font-semibold text-foreground">{title}</h4>
      {charge.refusals.length > 0 && (
        <div className="mb-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <div className="mb-1 font-semibold">امتناع‌های محاسبه</div>
          <ul className="space-y-1">
            {charge.refusals.map((refusal, index) => (
              <li key={`${refusal.benefitId}-${index}`}>
                {REFUSAL_LABELS[refusal.code] ?? refusal.code} <span dir="ltr">({refusal.code})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {charge.lines.length === 0 ? (
        <p className="text-xs text-muted-foreground">خطی برای محاسبه وجود ندارد.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-2 text-right font-medium">مزیت / توضیح</th>
                <th className="py-2 text-right font-medium">تعداد</th>
                <th className="py-2 text-right font-medium">نرخ واحد</th>
                <th className="py-2 text-right font-medium">ناخالص</th>
                <th className="py-2 text-right font-medium">پوشش/تخفیف</th>
                <th className="py-2 text-left font-medium">خالص</th>
                <th className="py-2 text-center font-medium">نسخه</th>
              </tr>
            </thead>
            <tbody>
              {charge.lines.map((line, index) => (
                <tr key={`${line.benefitId}-${index}`} className="border-t border-border">
                  <td className="py-2">
                    <div className="font-mono text-[11px] text-foreground" dir="ltr">{line.benefitId}</div>
                    <div className="mt-0.5 text-muted-foreground">
                      {EXPLANATION_LABELS[line.explanation?.code ?? ""] ?? line.explanation?.code ?? "—"}
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">سیاست {policyLabel(line.policyVersion)}</div>
                  </td>
                  <td className="py-2 tabular-nums text-foreground">
                    {toPersianDigits(line.quantity)}
                    {line.chargeableQuantity !== line.quantity && (
                      <div className="text-[11px] text-muted-foreground">قابل قیمت: {toPersianDigits(line.chargeableQuantity)}</div>
                    )}
                  </td>
                  <td className="py-2 tabular-nums text-foreground">
                    {tomanLabel(line.unitAmountRial)}
                    {line.unitSize > 1 && (
                      <div className="text-[11px] text-muted-foreground">به ازای {toPersianDigits(line.unitSize)} {line.unit ?? "واحد"}</div>
                    )}
                  </td>
                  <td className="py-2 tabular-nums text-foreground">{tomanLabel(line.grossRial)}</td>
                  <td className="py-2 tabular-nums text-muted-foreground">{tomanLabel(line.allowanceRial + line.inclusionRial + line.discountRial)}</td>
                  <td className="py-2 text-left tabular-nums font-medium text-foreground">{tomanLabel(line.netRial)}</td>
                  <td className="py-2 text-center text-[11px] text-muted-foreground" dir="ltr">
                    {line.priceVersion ? `v${toPersianDigits(line.priceVersion.version)}` : "ستونی"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-4">
        <Stat label="جمع ناخالص" value={tomanLabel(charge.totals.grossRial)} />
        <Stat label="سهمیه" value={tomanLabel(charge.totals.allowanceRial)} />
        <Stat label="شامل پلن" value={tomanLabel(charge.totals.inclusionRial)} />
        <Stat label="تخفیف" value={tomanLabel(charge.totals.discountRial)} />
        <Stat label="مبلغ خالص" value={tomanLabel(charge.totals.netRial)} />
        <Stat label="نیاز کیف پول" value={tomanLabel(charge.walletRequirementRial)} />
        {wallet && <Stat label="موجودی کیف پول" value={tomanLabel(wallet.balanceRial)} />}
        {wallet && <Stat label="کسری کیف پول" value={tomanLabel(wallet.shortfallRial)} />}
      </div>
      {wallet && wallet.shortfallRial > 0 && (
        <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          موجودی کیف پول کافی نیست؛ کسری {tomanLabel(wallet.shortfallRial)} است. در اجرای واقعی این تراکنش بدون شارژ رد می‌شود.
        </div>
      )}
    </div>
  );
}

function BenefitsTable({ benefits, title }: { benefits: PlanBenefitPreview[]; title: string }) {
  if (benefits.length === 0) {
    return <p className="text-xs text-muted-foreground">{title}: مزیت تأییدشده‌ای در این نسخهٔ سیاست یافت نشد.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[560px] text-xs">
        <thead>
          <tr className="bg-muted/40 text-muted-foreground">
            <th className="px-3 py-2 text-right font-medium">{title}</th>
            <th className="px-3 py-2 text-right font-medium">پوشش</th>
            <th className="px-3 py-2 text-right font-medium">تخفیف</th>
            <th className="px-3 py-2 text-right font-medium">سیاست</th>
            <th className="px-3 py-2 text-right font-medium">هزینهٔ تأمین‌کننده</th>
          </tr>
        </thead>
        <tbody>
          {benefits.map((benefit) => (
            <tr key={benefit.benefitId} className="border-t border-border">
              <td className="px-3 py-2 font-mono text-[11px] text-foreground" dir="ltr">{benefit.benefitId}</td>
              <td className="px-3 py-2 text-foreground">{INCLUSION_LABELS[benefit.inclusion] ?? benefit.inclusion}</td>
              <td className="px-3 py-2 tabular-nums text-foreground">{pct(benefit.discountBasisPoints / 10_000)}</td>
              <td className="px-3 py-2 text-muted-foreground">{policyLabel(benefit.policyVersion)}</td>
              <td className="px-3 py-2 text-muted-foreground">
                {benefit.providerCostPolicy === "absorbed"
                  ? "جذب‌شده"
                  : benefit.providerCostPolicy === "pass_through"
                    ? "عبور به مشتری"
                    : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CouponPreviewCard({
  preview,
  stackingPolicy,
}: {
  preview: CouponPreview;
  stackingPolicy: string;
}) {
  const discountLabel =
    preview.discountKind === "percent"
      ? pct((preview.percentBasisPoints ?? 0) / 10_000)
      : preview.discountKind === "fixed"
        ? tomanLabel(preview.amountRial ?? 0)
        : "—";
  const remainingLabel =
    preview.remainingUses === null
      ? "نامحدود"
      : `${toPersianDigits(preview.remainingUses)} از ${toPersianDigits(preview.maxRedemptions ?? 0)}`;
  const businessRemainingLabel =
    preview.businessRemainingUses === null
      ? "—"
      : `${toPersianDigits(preview.businessRemainingUses)} از ${toPersianDigits(preview.maxRedemptionsPerBusiness ?? 0)}`;
  const timeStatus =
    preview.expired === true
      ? "منقضی شده"
      : preview.notYetValid === true
        ? "هنوز شروع نشده"
        : "در بازهٔ اعتبار";
  const activeHoldLabel = preview.activeBusinessHold
    ? preview.activeBusinessHoldUntil
      ? `بله (تا ${dateLabel(preview.activeBusinessHoldUntil)})`
      : "بله"
    : "خیر";
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3" aria-label="اعتبارسنجی کوپن">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-foreground">اعتبارسنجی کوپن واقعی (فقط خواندنی)</h4>
        <span
          className={
            preview.eligible
              ? "rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
              : "rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-300"
          }
        >
          {preview.eligible
            ? "مجاز برای این کسب‌وکار و مدت"
            : preview.refusal === "coupon_already_used" && preview.activeBusinessHold
              ? "رزرو فعال این کسب‌وکار برای همین کوپن مانع رزرو جدید است."
              : COUPON_REFUSAL_LABELS[preview.refusal ?? ""] ?? preview.refusal ?? "نامشخص"}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="کد کوپن" value={preview.code || "—"} />
        <Stat label="وضعیت کوپن" value={COUPON_STATUS_LABELS[preview.status ?? ""] ?? preview.status ?? "—"} />
        <Stat label="نوع و میزان تخفیف" value={discountLabel} />
        <Stat
          label="سازگاری با مدت"
          value={
            preview.minTermMonths === null
              ? "—"
              : `${toPersianDigits(preview.termMonths)} ماهه · حداقل ${toPersianDigits(preview.minTermMonths)} ماهه (${preview.termEligible ? "سازگار" : "ناسازگار"})`
          }
        />
        <Stat label="شروع اعتبار" value={dateLabel(preview.validFrom)} />
        <Stat label="پایان اعتبار" value={preview.validUntil ? dateLabel(preview.validUntil) : "نامحدود"} />
        <Stat label="وضعیت زمانی" value={timeStatus} />
        <Stat label="سیاست جمع تخفیف" value={STACKING_LABELS[stackingPolicy] ?? stackingPolicy} />
        <Stat
          label="باقی‌ماندهٔ ظرفیت کل"
          value={`${remainingLabel} (مصرف‌شده: ${toPersianDigits(preview.redeemedCount ?? 0)})`}
        />
        <Stat
          label="باقی‌ماندهٔ سهمیهٔ این کسب‌وکار"
          value={`${businessRemainingLabel} (مصرف‌شده: ${toPersianDigits(preview.businessRedeemedCount ?? 0)}، رزرو فعال: ${toPersianDigits(preview.activeBusinessHold ? 1 : 0)})`}
        />
        <Stat label="رزرو فعال این کسب‌وکار" value={activeHoldLabel} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        این اعتبارسنجی از همان قاعدهٔ #1378 خوانده می‌شود و هیچ رزرو، مصرف یا تغییری در کوپن و پیش‌فاکتور ایجاد نمی‌کند. باقی‌ماندهٔ ظرفیت بر اساس مصرف ثبت‌شده است و رزروهای فعال هم‌زمان (در سطح کل یا همین کسب‌وکار) ممکن است ظرفیت را کاهش دهند یا تا آزادشدن، رزرو جدید همین کسب‌وکار را مسدود کنند؛ ظرفیت نهایی هنگام رزرو/تسویه دوباره بررسی می‌شود.
      </p>
    </div>
  );
}

function PlanResult({ simulation }: { simulation: PlanSimulation }) {
  const quote = simulation.quote;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="پلن" value={simulation.planKey} />
        <Stat label="مدت" value={`${toPersianDigits(simulation.termMonths)} ماهه`} />
        <Stat label="نسخهٔ سیاست" value={policyLabel(simulation.policyVersion)} />
        <Stat label="زمان شبیه‌سازی" value={dateLabel(simulation.simulatedAt)} />
        <Stat label="مالیات" value={`${taxPct(simulation.taxRateBps)} (${toPersianDigits(simulation.taxRateBps)} ده‌هزارم)`} />
        <Stat label="تخفیف مدت" value={pct(simulation.termDiscountRate)} />
        <Stat label="سیاست کوپن" value={STACKING_LABELS[simulation.stackingPolicy] ?? simulation.stackingPolicy} />
        <Stat
          label="نرخ تخفیف ترم‌ها"
          value={`۱م: ${pct(simulation.promotionPolicy.termDiscountRates["1"] ?? 0)} | ۳م: ${pct(simulation.promotionPolicy.termDiscountRates["3"] ?? 0)} | ۱۲م: ${pct(simulation.promotionPolicy.termDiscountRates["12"] ?? 0)}`}
        />
      </div>

      {simulation.couponPreview && (
        <CouponPreviewCard preview={simulation.couponPreview} stackingPolicy={simulation.stackingPolicy} />
      )}

      {!quote ? (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          امتناع: {REFUSAL_LABELS[simulation.refusal ?? ""] ?? simulation.refusal ?? "quote_not_available"}
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-muted/20 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              دورهٔ اعتبار: {dateLabel(quote.period.start)} تا {dateLabel(quote.period.end)}
            </span>
            <span>اعتبار پیش‌فاکتور تا {dateLabel(quote.expiresAt)}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-xs">
              <thead>
                <tr className="text-muted-foreground">
                  <th className="py-2 text-right font-medium">شرح</th>
                  <th className="py-2 text-right font-medium">تعداد</th>
                  <th className="py-2 text-right font-medium">مبلغ واحد</th>
                  <th className="py-2 text-right font-medium">ناخالص</th>
                  <th className="py-2 text-right font-medium">تخفیف</th>
                  <th className="py-2 text-left font-medium">خالص</th>
                  <th className="py-2 text-center font-medium">نسخهٔ قیمت</th>
                </tr>
              </thead>
              <tbody>
                {quote.lines.map((line, index) => (
                  <tr key={`${line.kind}-${line.key}-${index}`} className="border-t border-border">
                    <td className="py-2 text-foreground">
                      {QUOTE_LINE_LABELS[line.kind] ?? line.kind}
                      {line.key && <span className="mr-1 text-muted-foreground" dir="ltr">({line.key})</span>}
                    </td>
                    <td className="py-2 tabular-nums text-foreground">{toPersianDigits(line.quantity)}</td>
                    <td className="py-2 tabular-nums text-foreground">{tomanLabel(line.unitAmountRial)}</td>
                    <td className="py-2 tabular-nums text-foreground">{tomanLabel(line.grossRial)}</td>
                    <td className="py-2 tabular-nums text-foreground">{tomanLabel(line.discountRial)}</td>
                    <td className="py-2 text-left tabular-nums font-medium text-foreground">{tomanLabel(line.netRial)}</td>
                    <td className="py-2 text-center text-[11px] text-muted-foreground" dir="ltr">
                      {line.priceVersion ? `v${toPersianDigits(line.priceVersion.version)}` : "ستونی"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-5">
            <Stat label="جمع ناخالص" value={tomanLabel(quote.totals.grossRial)} />
            <Stat label="کل تخفیف" value={tomanLabel(quote.totals.discountRial)} />
            <Stat label="تخفیف کوپن" value={tomanLabel(quote.totals.couponDiscountRial)} />
            <Stat label="مالیات" value={tomanLabel(quote.totals.taxRial)} />
            <Stat label="مبلغ قابل پرداخت" value={tomanLabel(quote.totals.netRial)} />
          </div>
        </div>
      )}

      <BenefitsTable title="مزیت‌های تأییدشدهٔ پلن" benefits={simulation.benefits} />
    </div>
  );
}

function PaygResult({ simulation }: { simulation: PaygSimulation }) {
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="کسب‌وکار" value={simulation.businessId} />
        <Stat label="کنتور" value={`${simulation.meterKey} (${simulation.capabilityKey})`} />
        <Stat label="پلن کسب‌وکار" value={simulation.planKey} />
        <Stat label="نسخهٔ سیاست" value={policyLabel(simulation.policyVersion)} />
        <Stat label="مقدار مصرف" value={toPersianDigits(simulation.quantity)} />
        <Stat label="زمان شبیه‌سازی" value={dateLabel(simulation.simulatedAt)} />
        <Stat
          label="نسخهٔ قیمت"
          value={simulation.price ? `v${toPersianDigits(simulation.price.version)} — ${tomanLabel(simulation.price.unitAmountRial)} / ${toPersianDigits(simulation.price.unitSize)} ${simulation.price.unit}` : "قیمت منتشرشده ندارد"}
        />
        <Stat
          label="هزینهٔ تأمین‌کننده"
          value={
            simulation.providerCostPolicy === "absorbed"
              ? "جذب‌شده"
              : simulation.providerCostPolicy === "pass_through"
                ? "عبور به مشتری"
                : "—"
          }
        />
      </div>
      {simulation.allowance && (
        <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">سهمیهٔ پلن: </span>
          شامل {toPersianDigits(simulation.allowance.includedQuantity)}، مصرف‌شده {toPersianDigits(simulation.allowance.usedQuantity)}،
          مازاد {simulation.allowance.overageEnabled ? "فعال" : "غیرفعال"}،
          سقف سخت {simulation.allowance.hardLimit === null ? "نامحدود" : toPersianDigits(simulation.allowance.hardLimit)}،
          دورهٔ بازنشانی {simulation.allowance.resetPeriod}
        </div>
      )}
      {!simulation.allowance && (
        <p className="text-xs text-muted-foreground">برای این کنتور و پلن سهمیه‌ای تعریف نشده است.</p>
      )}
      <ChargeCard title="ریز محاسبهٔ مصرف" charge={simulation.charge} wallet={simulation.wallet} />
      {simulation.benefit && (
        <BenefitsTable title="مزیت اعمال‌شده" benefits={[simulation.benefit]} />
      )}
    </div>
  );
}

function HybridResult({ simulation }: { simulation: HybridSimulation }) {
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="کسب‌وکار" value={simulation.businessId} />
        <Stat label="سرویس" value={`${simulation.identity.kind}:${simulation.identity.key}`} />
        <Stat label="پلن کسب‌وکار" value={simulation.planKey} />
        <Stat label="نسخهٔ سیاست" value={policyLabel(simulation.policyVersion)} />
        <Stat label="وضعیت فعال‌سازی" value={simulation.activationState ?? "فعال‌نشده"} />
        <Stat label="Setup پرداخت‌شده" value={simulation.setupPaid ? "بله" : "خیر"} />
        <Stat label="زمان شبیه‌سازی" value={dateLabel(simulation.simulatedAt)} />
        <Stat
          label="پوشش ترم/گرنت"
          value={
            simulation.complimentaryGrant
              ? `گرنت رایگان تا ${dateLabel(simulation.complimentaryGrant.expiresAt)}`
              : simulation.activeTerm
                ? `ترم ${toPersianDigits(simulation.activeTerm.termMonths)} ماهه تا ${dateLabel(simulation.activeTerm.periodEnd)}`
                : "ندارد"
          }
        />
      </div>

      {simulation.tariff ? (
        <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">تعرفهٔ منتشرشده (نسخهٔ {toPersianDigits(simulation.tariff.version)}): </span>
          {simulation.tariff.setupMode === "hour_equivalent"
            ? `Setup معادل ${toPersianDigits(simulation.tariff.setupEquivalentHours)} ساعت`
            : `Setup ثابت ${tomanLabel(simulation.tariff.setupFixedRial)}`}
          {" · "}نرخ ساعتی {tomanLabel(simulation.tariff.hourlyRateRial)}
          {" · "}از {dateLabel(simulation.tariff.effectiveFrom)}
          {!simulation.tariff.published && " · پیش‌نویس/منتشرنشده"}
        </div>
      ) : (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          برای این سرویس تعرفهٔ منتشرشده‌ای وجود ندارد؛ محاسبه fails-closed است.
        </div>
      )}

      <ChargeCard title="هزینهٔ راه‌اندازی (Setup)" charge={simulation.setup} />
      <ChargeCard
        title="اجارهٔ زمان فعال‌بودن (Rental)"
        charge={simulation.rental}
        wallet={simulation.wallet}
      />

      {simulation.termOffers.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[520px] text-xs">
            <thead>
              <tr className="bg-muted/40 text-muted-foreground">
                <th className="px-3 py-2 text-right font-medium">پیشنهاد ترم پیش‌پرداخت</th>
                <th className="px-3 py-2 text-right font-medium">مدت</th>
                <th className="px-3 py-2 text-right font-medium">قیمت کل</th>
                <th className="px-3 py-2 text-right font-medium">نسخهٔ قیمت</th>
                <th className="px-3 py-2 text-right font-medium">مؤثر از</th>
              </tr>
            </thead>
            <tbody>
              {simulation.termOffers.map((offer) => (
                <tr key={offer.offerId} className="border-t border-border">
                  <td className="px-3 py-2 font-mono text-[11px] text-foreground" dir="ltr">{offer.offerId}</td>
                  <td className="px-3 py-2 text-foreground">{toPersianDigits(offer.termMonths)} ماهه</td>
                  <td className="px-3 py-2 tabular-nums text-foreground">{tomanLabel(offer.priceRial)}</td>
                  <td className="px-3 py-2 text-muted-foreground" dir="ltr">v{toPersianDigits(offer.priceVersion)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{dateLabel(offer.effectiveFrom)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">برای این سرویس هیچ پیشنهاد ترم پیش‌پرداخت منتشرشده‌ای (۱/۳/۱۲ ماهه) وجود ندارد.</p>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        {simulation.setupBenefit && <BenefitsTable title="مزیت Setup" benefits={[simulation.setupBenefit]} />}
        {simulation.rentalBenefit && <BenefitsTable title="مزیت Rental" benefits={[simulation.rentalBenefit]} />}
      </div>
    </div>
  );
}

export function BillingSimulatorTab() {
  const plansQuery = usePlatformQuery<{ plans?: PlanOption[] }>("/api/platform/billing/plans");
  const metersQuery = usePlatformQuery<{ meters?: MeterOption[] }>("/api/platform/billing/meters");
  const servicesQuery = usePlatformQuery<{ services?: ServiceOption[] }>("/api/platform/services");

  const [mode, setMode] = useState<Mode>("plan");
  const [planKey, setPlanKey] = useState("pro");
  const [termMonths, setTermMonths] = useState("3");
  const [policyVersion, setPolicyVersion] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [couponMode, setCouponMode] = useState<"manual" | "live">("manual");
  const [couponKind, setCouponKind] = useState<"percent" | "fixed">("percent");
  const [couponValue, setCouponValue] = useState("");
  const [businessId, setBusinessId] = useState("");
  const [meterKey, setMeterKey] = useState("messaging.sms_segment");
  const [quantity, setQuantity] = useState("100");
  const [serviceIdentity, setServiceIdentity] = useState("app:accounting");
  const [seconds, setSeconds] = useState("3600");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [scenarios, setScenarios] = useState<SavedSimulatorScenario[]>([]);
  const [scenarioName, setScenarioName] = useState("");
  const [scenarioError, setScenarioError] = useState("");
  const [scenarioMessage, setScenarioMessage] = useState("");

  useEffect(() => {
    setScenarios(readSimulatorScenarios());
  }, []);

  const planOptions = plansQuery.data?.plans ?? [];
  const meterOptions = metersQuery.data?.meters ?? [];
  const serviceOptions = servicesQuery.data?.services ?? [];

  function selectMode(next: Mode) {
    setMode(next);
    setError("");
    setResult(null);
  }

  function buildPayload(): Record<string, unknown> | null {
    if (mode === "plan") {
      const key = planKey.trim();
      if (!key) {
        setError("کلید پلن را وارد کنید.");
        return null;
      }
      const body: Record<string, unknown> = {
        mode: "plan",
        planKey: key,
        termMonths: Number(termMonths),
      };
      if (policyVersion.trim()) {
        const parsed = parseSafeIntInput(policyVersion, { min: 0, max: 1_000_000 });
        if (parsed === null) {
          setError("نسخهٔ سیاست باید عدد صحیح نامنفی باشد.");
          return null;
        }
        body.policyVersion = parsed;
      }
      const code = couponCode.trim();
      if (couponMode === "live") {
        if (code) {
          const business = businessId.trim();
          if (!UUID_PATTERN.test(business)) {
            setError("شناسهٔ کسب‌وکار باید UUID معتبر باشد.");
            return null;
          }
          body.couponCode = code;
          body.businessId = business;
        }
        return body;
      }
      if (code || couponValue.trim()) {
        if (!code) {
          setError("برای اعمال کوپن، کد کوپن را وارد کنید.");
          return null;
        }
        const rawValue = parseSafeIntInput(couponValue, { min: 1 });
        if (rawValue === null) {
          setError(couponKind === "percent" ? "درصد کوپن باید عدد صحیح ۱ تا ۱۰۰ باشد." : "مبلغ کوپن باید عدد صحیح مثبت (ریال) باشد.");
          return null;
        }
        const value = couponKind === "percent" ? rawValue * 100 : rawValue;
        if (couponKind === "percent" && value > 10_000) {
          setError("درصد کوپن باید حداکثر ۱۰۰ باشد.");
          return null;
        }
        body.coupon = { code, kind: couponKind, value };
      }
      return body;
    }

    const business = businessId.trim();
    if (!UUID_PATTERN.test(business)) {
      setError("شناسهٔ کسب‌وکار باید UUID معتبر باشد.");
      return null;
    }

    if (mode === "payg") {
      const key = meterKey.trim();
      if (!key) {
        setError("کلید کنتور را وارد کنید.");
        return null;
      }
      const qty = parseSafeIntInput(quantity, { min: 0 });
      if (qty === null) {
        setError("مقدار مصرف باید عدد صحیح نامنفی باشد.");
        return null;
      }
      return { mode: "payg", businessId: business, meterKey: key, quantity: qty };
    }

    const rawIdentity = serviceIdentity.trim();
    const separator = rawIdentity.indexOf(":");
    const kind = separator > 0 ? rawIdentity.slice(0, separator) : "";
    const key = separator > 0 ? rawIdentity.slice(separator + 1) : "";
    if (!kind || !key) {
      setError("شناسهٔ سرویس را به شکل kind:key وارد کنید (مثلاً app:accounting).");
      return null;
    }
    const secs = parseSafeIntInput(seconds, { min: 0 });
    if (secs === null) {
      setError("مدت فعال‌بودن باید عدد صحیح نامنفی (ثانیه) باشد.");
      return null;
    }
    return { mode: "hybrid", businessId: business, kind, key, seconds: secs };
  }

  async function simulate(event: FormEvent) {
    event.preventDefault();
    setError("");
    const body = buildPayload();
    if (!body) return;
    setBusy(true);
    const response = await platformFetch<{ simulation?: SimulationResult; error?: string }>(
      "/api/platform/billing/simulator",
      { method: "POST", body },
    );
    setBusy(false);
    if (response.ok && response.data?.simulation) {
      setResult(response.data.simulation);
    } else {
      const code = response.ok ? "bad_request" : response.code;
      setResult(null);
      setError(API_ERROR_LABELS[code] ?? "شبیه‌سازی انجام نشد.");
    }
  }

  function currentScenarioInput(): SimulatorScenarioInput {
    return {
      mode,
      planKey,
      termMonths,
      policyVersion,
      couponCode,
      couponMode,
      couponKind,
      couponValue,
      businessId,
      meterKey,
      quantity,
      serviceIdentity,
      seconds,
    };
  }

  function saveScenario() {
    setScenarioError("");
    setScenarioMessage("");
    const name = scenarioName.trim();
    if (!name) {
      setScenarioError("برای ذخیرهٔ سناریو یک نام وارد کنید.");
      return;
    }
    const next = upsertSimulatorScenario(scenarios, name, currentScenarioInput());
    if (!writeSimulatorScenarios(next)) {
      setScenarioError("ذخیرهٔ محلی در این مرورگر ممکن نشد؛ حافظهٔ محلی در دسترس نیست.");
      return;
    }
    setScenarios(next);
    setScenarioName("");
    setScenarioMessage(
      `سناریوی «${name}» فقط در همین مرورگر (localStorage) ذخیره شد؛ هیچ داده‌ای به سرور ارسال نشد.`,
    );
  }

  function applyScenario(scenario: SavedSimulatorScenario) {
    const input = scenario.input;
    setMode(input.mode);
    setPlanKey(input.planKey);
    setTermMonths(input.termMonths);
    setPolicyVersion(input.policyVersion);
    setCouponCode(input.couponCode);
    setCouponMode(input.couponMode);
    setCouponKind(input.couponKind);
    setCouponValue(input.couponValue);
    setBusinessId(input.businessId);
    setMeterKey(input.meterKey);
    setQuantity(input.quantity);
    setServiceIdentity(input.serviceIdentity);
    setSeconds(input.seconds);
    setError("");
    setResult(null);
    setScenarioError("");
    setScenarioMessage(`سناریوی «${scenario.name}» در فرم بارگذاری شد (فقط محلی).`);
  }

  function deleteScenario(scenario: SavedSimulatorScenario) {
    setScenarioError("");
    setScenarioMessage("");
    const next = scenarios.filter((item) => item.id !== scenario.id);
    if (!writeSimulatorScenarios(next)) {
      setScenarioError("حذف سناریوی محلی ممکن نشد؛ حافظهٔ محلی در دسترس نیست.");
      return;
    }
    setScenarios(next);
    setScenarioMessage(`سناریوی «${scenario.name}» از حافظهٔ محلی این مرورگر حذف شد.`);
  }

  return (
    <div className="space-y-4">
      <Card title="شبیه‌ساز تجاری خواندنی (Canonical Resolver)">
        <InfoBox>
          این ابزار کاملاً خواندنی است: هیچ پیش‌فاکتوری ذخیره نمی‌شود، کوپنی رزرو نمی‌شود، مزیت پلنی ویرایش نمی‌شود، سرویسی فعال نمی‌شود و کیف پولی بدهکار نمی‌شود.
          اعداد از همان خواننده‌ها و موتور قیمت‌گذاری مسیرهای واقعی محاسبه می‌شوند.
        </InfoBox>

        <div role="group" aria-label="مدل تجاری" className="mb-4 flex flex-wrap gap-2">
          {(Object.keys(MODE_LABELS) as Mode[]).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item}
              onClick={() => selectMode(item)}
              className={
                mode === item
                  ? "rounded-lg bg-sky-500/15 px-3 py-2 text-sm font-medium text-sky-700 dark:text-sky-300"
                  : "rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              }
            >
              {MODE_LABELS[item]}
            </button>
          ))}
        </div>

        <ErrorBox>{error}</ErrorBox>

        <form onSubmit={(event) => void simulate(event)}>
          {mode === "plan" && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="کلید پلن" hint="از فهرست پلن‌های موجود پیشنهاد می‌شود.">
                  <input
                    className={inputClass}
                    dir="ltr"
                    list="sim-plan-options"
                    value={planKey}
                    onChange={(event) => setPlanKey(event.target.value)}
                  />
                  <datalist id="sim-plan-options">
                    {planOptions.map((plan) => (
                      <option key={plan.key} value={plan.key}>{plan.name ?? plan.key}</option>
                    ))}
                  </datalist>
                </Field>
                <Field label="مدت دوره">
                  <select
                    className={selectClass}
                    value={termMonths}
                    onChange={(event) => setTermMonths(event.target.value)}
                  >
                    <option value="1">۱ ماهه</option>
                    <option value="3">۳ ماهه</option>
                    <option value="12">۱۲ ماهه</option>
                  </select>
                </Field>
                <Field label="نسخهٔ سیاست (اختیاری)" hint="خالی یا ۰ یعنی سیاست پایه/بدون ارتقا.">
                  <PersianNumberInput
                    className={inputClass}
                    inputMode="numeric"
                    value={policyVersion}
                    onChange={(event) => setPolicyVersion(event.target.value)}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field
                  label="نحوهٔ بررسی کوپن"
                  hint="حالت زنده کد واقعی را خواندنی اعتبارسنجی می‌کند؛ حالت دستی فقط برای پیش‌نمایش است."
                >
                  <select
                    className={selectClass}
                    value={couponMode}
                    onChange={(event) => setCouponMode(event.target.value === "live" ? "live" : "manual")}
                  >
                    <option value="manual">شبیه‌سازی دستی نوع/مقدار</option>
                    <option value="live">اعتبارسنجی کد واقعی (خواندنی)</option>
                  </select>
                </Field>
                <Field label="کد کوپن (اختیاری)">
                  <input
                    className={inputClass}
                    dir="ltr"
                    value={couponCode}
                    onChange={(event) => setCouponCode(event.target.value)}
                  />
                </Field>
                {couponMode === "live" ? (
                  <Field
                    label="شناسهٔ کسب‌وکار (UUID) برای بررسی کوپن"
                    hint="سهمیهٔ هر کسب‌وکار و نتیجهٔ اعتبارسنجی برای همین شناسه خوانده می‌شود."
                  >
                    <input
                      className={inputClass}
                      dir="ltr"
                      value={businessId}
                      placeholder="00000000-0000-0000-0000-000000000000"
                      onChange={(event) => setBusinessId(event.target.value)}
                    />
                  </Field>
                ) : (
                  <Field label="نوع کوپن">
                    <select
                      className={selectClass}
                      value={couponKind}
                      onChange={(event) => setCouponKind(event.target.value === "fixed" ? "fixed" : "percent")}
                    >
                      <option value="percent">درصدی</option>
                      <option value="fixed">مبلغ ثابت (ریال)</option>
                    </select>
                  </Field>
                )}
              </div>
              {couponMode === "manual" ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field
                    label={couponKind === "percent" ? "درصد کوپن (۱ تا ۱۰۰)" : "مبلغ کوپن (ریال)"}
                    hint="کوپن فقط در پیش‌نمایش محاسبه می‌شود و رزرو یا مصرف نمی‌شود."
                  >
                    <PersianNumberInput
                      className={inputClass}
                      inputMode="numeric"
                      value={couponValue}
                      onChange={(event) => setCouponValue(event.target.value)}
                    />
                  </Field>
                </div>
              ) : (
                <p className="mb-3 text-xs text-muted-foreground">
                  کد واردشده از جدول واقعی کوپن‌ها با قواعد #1378 خوانده می‌شود تا مجوز استفاده، سازگاری مدت، بازهٔ اعتبار، باقی‌ماندهٔ ظرفیت و سیاست جمع تخفیف نمایش داده شود؛ هیچ رزرو یا مصرفی رخ نمی‌دهد.
                </p>
              )}
            </>
          )}

          {mode === "payg" && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="شناسهٔ کسب‌وکار (UUID)">
                  <input
                    className={inputClass}
                    dir="ltr"
                    value={businessId}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    onChange={(event) => setBusinessId(event.target.value)}
                  />
                </Field>
                <Field label="کلید کنتور">
                  <input
                    className={inputClass}
                    dir="ltr"
                    list="sim-meter-options"
                    value={meterKey}
                    onChange={(event) => setMeterKey(event.target.value)}
                  />
                  <datalist id="sim-meter-options">
                    {meterOptions.map((meter) => (
                      <option key={meter.key} value={meter.key}>{meter.name ?? meter.key}</option>
                    ))}
                  </datalist>
                </Field>
                <Field label="مقدار مصرف (واحد)">
                  <PersianNumberInput
                    className={inputClass}
                    inputMode="numeric"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                  />
                </Field>
              </div>
              <p className="mb-3 text-xs text-muted-foreground">
                سهمیه، مصرف ثبت‌شدهٔ همین ماه، نسخهٔ قیمت فعال، مزیت پلن و موجودی کیف پول همان کسب‌وکار خوانده می‌شود.
              </p>
            </>
          )}

          {mode === "hybrid" && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="شناسهٔ کسب‌وکار (UUID)">
                  <input
                    className={inputClass}
                    dir="ltr"
                    value={businessId}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    onChange={(event) => setBusinessId(event.target.value)}
                  />
                </Field>
                <Field label="شناسهٔ سرویس (نوع:کلید)" hint="مثال: app:accounting یا workspace:...">
                  <input
                    className={inputClass}
                    dir="ltr"
                    list="sim-service-options"
                    value={serviceIdentity}
                    onChange={(event) => setServiceIdentity(event.target.value)}
                  />
                  <datalist id="sim-service-options">
                    {serviceOptions.map((service) => (
                      <option key={`${service.kind}:${service.key}`} value={`${service.kind}:${service.key}`}>
                        {service.label ?? service.key}
                      </option>
                    ))}
                  </datalist>
                </Field>
                <Field label="مدت فعال‌بودن (ثانیه)">
                  <PersianNumberInput
                    className={inputClass}
                    inputMode="numeric"
                    value={seconds}
                    onChange={(event) => setSeconds(event.target.value)}
                  />
                </Field>
              </div>
              <p className="mb-3 text-xs text-muted-foreground">
                Setup یک‌باره، اجارهٔ زمان فعال‌بودن، پوشش ترم پیش‌پرداخت یا گرنت رایگان، مزیت‌های پلن و پیشنهادهای ترم ۱/۳/۱۲ ماهه محاسبه می‌شوند.
              </p>
            </>
          )}

          <Button type="submit" disabled={busy}>
            {busy ? "در حال شبیه‌سازی…" : "محاسبهٔ شبیه‌سازی"}
          </Button>
        </form>
      </Card>

      {result && (
        <Card title={`نتیجهٔ شبیه‌سازی — ${MODE_LABELS[result.mode]}`}>
          <p role="status" className="mb-3 text-xs text-muted-foreground">
            فقط خواندنی · هیچ تغییری در داده‌ها یا کیف پول ثبت نشد.
          </p>
          {result.mode === "plan" && <PlanResult simulation={result} />}
          {result.mode === "payg" && <PaygResult simulation={result} />}
          {result.mode === "hybrid" && <HybridResult simulation={result} />}
        </Card>
      )}

      <Card title="سناریوهای ذخیره‌شده (فقط محلی)">
        <p className="mb-3 text-xs leading-6 text-muted-foreground">
          این سناریوها فقط در حافظهٔ محلی همین مرورگر (localStorage) ذخیره می‌شوند؛ هیچ نوشتنی روی
          سرور یا پایگاه‌داده انجام نمی‌شود و اسکیمای جدیدی لازم نیست. با پاک‌شدن داده‌های مرورگر از
          بین می‌روند.
        </p>
        <ErrorBox>{scenarioError}</ErrorBox>
        {scenarioMessage && <InfoBox>{scenarioMessage}</InfoBox>}
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <Field label="نام سناریو (فقط محلی)">
              <input
                className={inputClass}
                value={scenarioName}
                maxLength={MAX_SIMULATOR_SCENARIO_NAME}
                onChange={(event) => setScenarioName(event.target.value)}
              />
            </Field>
          </div>
          <Button type="button" onClick={saveScenario}>
            ذخیرهٔ سناریو (فقط مرورگر)
          </Button>
        </div>
        {scenarios.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">هنوز سناریوی محلی ذخیره نشده است.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {scenarios.map((scenario) => (
              <li
                key={scenario.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs"
              >
                <div>
                  <p className="font-medium text-foreground">{scenario.name}</p>
                  <p className="mt-0.5 text-muted-foreground">
                    {MODE_LABELS[scenario.input.mode]}
                    {scenario.input.mode === "plan"
                      ? ` · ${scenario.input.planKey || "—"} · ${toPersianDigits(scenario.input.termMonths || "—")} ماهه`
                      : ` · ${scenario.input.businessId || "—"}`}
                    {scenario.savedAt ? ` · ${dateLabel(scenario.savedAt)}` : ""}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => applyScenario(scenario)}
                    title={`اعمال سناریو ${scenario.name}`}
                  >
                    اعمال
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => deleteScenario(scenario)}
                    title={`حذف سناریو ${scenario.name}`}
                  >
                    حذف
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <BillingPriceHistoryCard
        plans={planOptions}
        meters={meterOptions}
        services={serviceOptions}
      />
    </div>
  );
}
