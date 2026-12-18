"use client";

/**
 * «پیشنهاد قیمت فروش» on the New Product pricing step.
 *
 * The overhead, profit target, rounding and tax basis are the business's
 * decisions and live in «تنظیمات ← قیمت‌گذاری» (`retail-pricing-policy.ts`);
 * this panel only reads them. What it lets one product do is override the
 * overhead or the profit for itself, and then it shows the suggested price with
 * one action: apply it.
 *
 * Preview only. Nothing is written until the product is saved, and the
 * calculation behind an applied price travels with the product so the audit row
 * can say how the price was derived (issue #924, review item 3).
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckIcon, ChevronDownIcon, SlidersHorizontalIcon, SparklesIcon } from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import type { ParsedPriceRecommendation } from "@/lib/product-input";
import {
  profitPercentLimit,
  suggestRetailPrice,
  type ProfitMode,
  type RetailPricingPolicy,
} from "@/lib/retail-pricing-policy";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { api, errorMessage } from "../ui";
import { LoadingSkeleton } from "../page-chrome";
import styles from "./v20/products-v20.module.css";

interface PolicyResponse {
  policy: RetailPricingPolicy;
  defaultTaxPercent: number | null;
  error?: string;
}

const PRICING_SETTINGS_HREF = "/settings/pricing";

function percentText(value: number): string {
  return `${new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(value)}٪`;
}

function parsePercent(raw: string): number | null {
  const trimmed = toLatinDigits(raw).trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function RetailPriceAdvisor({
  purchasePrice,
  sellPrice,
  taxSalePercent,
  onApply,
}: {
  /** The form's purchase price, as typed (business display unit). */
  purchasePrice: string;
  /** The form's current sale price, to tell whether the suggestion is already in it. */
  sellPrice: string;
  /** The product's own sale-tax percent, as typed; empty falls back to the business rate. */
  taxSalePercent: string;
  onApply: (value: string, recommendation: ParsedPriceRecommendation) => void;
}) {
  const money = useMoney();
  const [policyState, setPolicyState] = useState<
    | { status: "loading" }
    | { status: "error"; message: string }
    | { status: "ready"; policy: RetailPricingPolicy; defaultTaxPercent: number | null }
  >({ status: "loading" });
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [fixedOverhead, setFixedOverhead] = useState("");
  const [percentOverhead, setPercentOverhead] = useState("");
  const [profitMode, setProfitMode] = useState<ProfitMode>("markup");
  const [profitPercent, setProfitPercent] = useState("");

  const loadPolicy = useCallback(async () => {
    setPolicyState({ status: "loading" });
    try {
      const { ok, data } = await api<PolicyResponse>("/api/settings/retail-pricing");
      if (!ok) {
        setPolicyState({ status: "error", message: errorMessage(data.error) });
        return;
      }
      setPolicyState({ status: "ready", policy: data.policy, defaultTaxPercent: data.defaultTaxPercent ?? null });
    } catch {
      setPolicyState({ status: "error", message: "ارتباط با سرور برقرار نشد. اتصال شبکه را بررسی و دوباره تلاش کنید." });
    }
  }, []);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const policy = policyState.status === "ready" ? policyState.policy : null;
  const defaultTaxPercent = policyState.status === "ready" ? policyState.defaultTaxPercent : null;

  const overrides = useMemo(() => {
    const fixed = fixedOverhead.trim() === "" ? null : money.tryParse(fixedOverhead);
    return {
      fixedOverheadRial: fixed && fixed.ok ? fixed.rial : null,
      percentOverhead: parsePercent(percentOverhead),
      profitMode,
      profitPercent: parsePercent(profitPercent),
    };
  }, [fixedOverhead, percentOverhead, profitMode, profitPercent, money]);

  const hasOverrides =
    overrides.fixedOverheadRial != null || overrides.percentOverhead != null || overrides.profitPercent != null;

  const profitOutOfRange =
    overrides.profitPercent != null &&
    (() => {
      const limit = profitPercentLimit(profitMode);
      return limit.maxInclusive ? overrides.profitPercent > limit.max : overrides.profitPercent >= limit.max;
    })();

  const outcome = useMemo(() => {
    if (!policy) return null;
    const cost = purchasePrice.trim() === "" ? null : money.tryParse(purchasePrice);
    // The product's own tax percent wins; a blank one means the business rate.
    const productTax = parsePercent(taxSalePercent);
    return suggestRetailPrice({
      policy,
      overrides: profitOutOfRange ? { ...overrides, profitPercent: null } : overrides,
      referenceCostRial: cost && cost.ok ? cost.rial : null,
      taxPercent: productTax ?? defaultTaxPercent,
      minUnitRial: money.parse("1"),
    });
  }, [policy, overrides, profitOutOfRange, purchasePrice, taxSalePercent, defaultTaxPercent, money]);

  const clearOverrides = () => {
    setFixedOverhead("");
    setPercentOverhead("");
    setProfitPercent("");
  };

  // `money.format` already carries the unit.
  const formatAmount = (rial: number) => toPersianDigits(money.format(rial));

  const suggestedText = outcome?.ok ? String(money.toInput(outcome.recommendation.suggestedPriceRial)) : "";
  const alreadyApplied =
    outcome?.ok === true &&
    sellPrice.trim() !== "" &&
    toLatinDigits(sellPrice).replace(/[٬,\s]/g, "") === suggestedText;

  function renderResult() {
    if (policyState.status === "loading") return <LoadingSkeleton rows={2} label="در حال بارگذاری تنظیمات قیمت‌گذاری" />;
    if (policyState.status === "error") {
      return (
        <div className={styles.advisorActionRow}>
          <p className={styles.fieldHintError}>{policyState.message}</p>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void loadPolicy()}>
            تلاش دوباره
          </button>
        </div>
      );
    }
    if (!outcome) return null;
    if (!outcome.ok) {
      const message =
        outcome.reason === "no_cost"
          ? "قیمت خرید را وارد کنید تا قیمت فروش پیشنهادی محاسبه شود."
          : outcome.reason === "no_profit"
            ? "سود هدف هنوز تعیین نشده است. آن را در تنظیمات قیمت‌گذاری وارد کنید، یا برای همین محصول سود اختصاصی بگذارید."
            : "با مقدارهای فعلی قیمتی قابل محاسبه نیست؛ مقدارها را بررسی کنید.";
      return (
        <p aria-live="polite">
          {message}
          {outcome.reason === "no_profit" ? (
            <>
              {" "}
              <Link href={PRICING_SETTINGS_HREF} className={styles.link}>
                باز کردن تنظیمات قیمت‌گذاری
              </Link>
            </>
          ) : null}
        </p>
      );
    }

    const { breakdown } = outcome.preview;
    const overheadRial = breakdown.costRial - Number(outcome.recommendation.inputs.referenceCostRial);
    return (
      <div className={styles.advisorActionRow}>
        <div aria-live="polite" style={{ minWidth: 0 }}>
          <p className={styles.fieldHint}>قیمت فروش پیشنهادی</p>
          <p className={`${styles.num}`} style={{ fontSize: 22, fontWeight: 700, margin: "4px 0", color: "var(--p-text)" }}>
            {formatAmount(outcome.recommendation.suggestedPriceRial)}
          </p>
          <p className={styles.fieldHint}>
            بهای تمام‌شده {formatAmount(breakdown.costRial)}
            {overheadRial > 0 ? ` (سربار ${formatAmount(overheadRial)})` : ""} · سود {formatAmount(breakdown.grossProfitRial)}
            {outcome.preview.taxPreview && outcome.recommendation.inputs.taxMode === "exclusive"
              ? ` · مالیات جدا: ${formatAmount(outcome.preview.taxPreview.taxRial)}`
              : ""}
          </p>
        </div>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={alreadyApplied}
          onClick={() => onApply(suggestedText, outcome.recommendation)}
        >
          {alreadyApplied ? (
            <>
              <CheckIcon size={15} aria-hidden="true" />
              قیمت پیشنهادی اعمال شده
            </>
          ) : (
            "اعمال قیمت پیشنهادی"
          )}
        </button>
      </div>
    );
  }

  const policySummary = policy
    ? [
        policy.fixedOverheadRial || policy.percentOverhead
          ? `سربار ${[
              policy.percentOverhead ? percentText(policy.percentOverhead) : null,
              policy.fixedOverheadRial ? formatAmount(policy.fixedOverheadRial) : null,
            ]
              .filter(Boolean)
              .join(" + ")}`
          : "بدون سربار",
        policy.profitPercent == null
          ? "سود هدف تعیین نشده"
          : `${policy.profitMode === "margin" ? "حاشیهٔ سود" : "نشانه‌گذاری"} ${percentText(policy.profitPercent)}`,
        policy.rounding === "none" ? "بدون گردکردن" : `گرد به ${formatAmount(policy.roundStepRial)}`,
        policy.taxMode === "inclusive" ? "قیمت با مالیات" : "قیمت بدون مالیات",
      ]
    : [];

  const percentClassName = `${styles.input} ${styles.num}`;

  return (
    <section className={styles.subBlock} aria-label="پیشنهاد قیمت فروش">
      <div className={styles.subHead}>
        <div className={styles.subTitle}>
          <span className={styles.subIco} aria-hidden="true">
            <SparklesIcon size={15} />
          </span>
          <div>
            <h3>پیشنهاد قیمت فروش</h3>
            <p>بر پایهٔ قیمت خرید و تنظیمات قیمت‌گذاری کسب‌وکار محاسبه می‌شود. تا وقتی محصول را ذخیره نکنید چیزی ثبت نمی‌شود.</p>
          </div>
        </div>
        <Link href={PRICING_SETTINGS_HREF} className={`${styles.link} ${styles.linkBtn}`}>
          تنظیمات قیمت‌گذاری
        </Link>
      </div>

      <div className={styles.advisorResult}>{renderResult()}</div>

      {policy ? (
        <ul aria-label="تنظیمات قیمت‌گذاری کسب‌وکار" className={styles.advisorPills}>
          {policySummary.map((item) => (
            <li key={item} className={styles.advisorPill}>
              {item}
            </li>
          ))}
        </ul>
      ) : null}

      {policy ? (
        <div className={styles.disclosure}>
          <button
            type="button"
            aria-expanded={overridesOpen}
            aria-controls="retail-price-advisor-overrides"
            onClick={() => setOverridesOpen((open) => !open)}
            className={styles.disclosureBtn}
          >
            <span>
              <SlidersHorizontalIcon size={15} aria-hidden="true" />
              سربار یا سود اختصاصی برای این محصول
              {hasOverrides ? (
                <span className={`${styles.pill} ${styles.pillSuccess}`}>فعال</span>
              ) : null}
            </span>
            <ChevronDownIcon size={15} aria-hidden="true" />
          </button>
          {overridesOpen ? (
            <div id="retail-price-advisor-overrides" className={styles.disclosureBody}>
              <p style={{ marginBottom: 12 }}>فقط برای کالاهایی که با بقیه فرق دارند. فیلد خالی یعنی مقدار از تنظیمات قیمت‌گذاری خوانده می‌شود.</p>
              <div className={styles.grid2}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>سربار ثابت اختصاصی</span>
                  <PersianNumberInput
                    id="retail-advisor-fixed-overhead"
                    className={styles.input}
                    dir="ltr"
                    value={fixedOverhead}
                    allowNegative={false}
                    onChange={(event) => setFixedOverhead(event.target.value)}
                    placeholder={policy.fixedOverheadRial ? toPersianDigits(money.toInput(policy.fixedOverheadRial)) : "از تنظیمات"}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>سربار درصدی اختصاصی</span>
                  <PersianNumberInput
                    id="retail-advisor-percent-overhead"
                    className={percentClassName}
                    dir="ltr"
                    inputMode="decimal"
                    allowDecimal
                    allowNegative={false}
                    grouping={false}
                    value={percentOverhead}
                    onChange={(event) => setPercentOverhead(event.target.value)}
                    placeholder={policy.percentOverhead ? toPersianDigits(policy.percentOverhead) : "از تنظیمات"}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>روش سود اختصاصی</span>
                  <select
                    id="retail-advisor-profit-mode"
                    className={styles.input}
                    value={profitMode}
                    onChange={(event) => setProfitMode(event.target.value as ProfitMode)}
                  >
                    <option value="markup">نشانه‌گذاری روی بها</option>
                    <option value="margin">حاشیهٔ سود از قیمت فروش</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>
                    {profitMode === "margin" ? "حاشیهٔ سود اختصاصی" : "نشانه‌گذاری اختصاصی"}
                  </span>
                  <PersianNumberInput
                    id="retail-advisor-profit-percent"
                    className={percentClassName}
                    dir="ltr"
                    inputMode="decimal"
                    allowDecimal
                    allowNegative={false}
                    grouping={false}
                    value={profitPercent}
                    onChange={(event) => setProfitPercent(event.target.value)}
                    aria-invalid={profitOutOfRange || undefined}
                    placeholder={policy.profitPercent == null ? "از تنظیمات" : toPersianDigits(policy.profitPercent)}
                  />
                  {profitOutOfRange ? (
                    <span className={styles.fieldError}>
                      {profitMode === "margin"
                        ? "حاشیهٔ سود باید از ۰ تا کمتر از ۱۰۰ باشد."
                        : "نشانه‌گذاری باید از ۰ تا ۱۰٬۰۰۰ باشد."}
                    </span>
                  ) : (
                    <span className={styles.fieldHint}>اگر وارد کنید، جای سود هدف تنظیمات می‌نشیند.</span>
                  )}
                </label>
              </div>
              {hasOverrides ? (
                <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={clearOverrides}>
                  پاک‌کردن مقدارهای اختصاصی
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
