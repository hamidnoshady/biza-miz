"use client";

/**
 * #1379 — read-only price-version history and affected-business preview.
 *
 * Reads the canonical history (`billing_price_versions`,
 * `service_price_schedules`, `service_term_offers`) and the current canonical
 * customer snapshot through `/api/platform/billing/price-history`. Nothing here
 * publishes a price, rewrites historical records or creates retroactive
 * charges; the preview explicitly describes only who currently matches the
 * selected price target.
 */
import { useState, type FormEvent } from "react";
import { platformFetch } from "@/lib/platform-client";
import { platformErrorText } from "@/lib/platform-errors";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { formatRial, tomanLabel } from "@/lib/platform-money";
import { Button, Card, EmptyState, ErrorBox, Field, InfoBox, inputClass, selectClass } from "../../ui";

type TargetType = "plan" | "meter" | "service" | "service_term" | "capability" | "addon";

const TARGET_LABELS: Record<TargetType, string> = {
  plan: "پلن (اشتراک ماهانه)",
  meter: "کنتور مصرف",
  service: "تعرفهٔ راه‌اندازی/ساعتی سرویس",
  service_term: "پیشنهاد ترم پیش‌پرداخت سرویس",
  capability: "قابلیت پلن",
  addon: "افزونهٔ پلن",
};

const BASIS_LABELS: Record<string, string> = {
  plan_subscription: "کسب‌وکارهای دارای این پلن جاری",
  meter_usage_current_month: "کسب‌وکارهای دارای مصرف این کنتور در ماه جاری تهران",
  service_activation: "کسب‌وکارهای دارای فعال‌سازی غیرحذف‌شدهٔ این سرویس",
  service_term_active: "کسب‌وکارهای دارای ترم فعال این سرویس",
};

const ERROR_LABELS: Record<string, string> = {
  unauthorized: "نشست مدیریت معتبر نیست.",
  forbidden: "دسترسی مشاهدهٔ صورت‌حساب را ندارید.",
  bad_request: "درخواست نامعتبر است.",
  invalid_target_type: "نوع هدف قیمت معتبر نیست.",
  invalid_target_key: "کلید هدف قیمت را وارد کنید.",
  invalid_term: "مدت ترم باید ۱، ۳ یا ۱۲ ماه باشد.",
  invalid_service: "شناسهٔ سرویس باید به شکل kind:key معتبر باشد (مثلاً app:accounting).",
};

export interface PriceHistoryOption {
  key: string;
  name?: string;
  label?: string;
  kind?: string;
  unit?: string;
}

export interface PriceHistoryVersion {
  id: string;
  source: "billing_price_versions" | "service_price_schedules" | "service_term_offers";
  version: number;
  amountRial: number | null;
  unit: string | null;
  unitSize: number | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  open: boolean;
  inForce: boolean;
  current: boolean;
  published: boolean | null;
  termMonths: number | null;
  setupMode: "fixed" | "hour_equivalent" | null;
  setupFixedRial: number | null;
  setupEquivalentHours: number | null;
  hourlyRateRial: number | null;
  independentApp: boolean | null;
  note: string | null;
}

export interface AffectedBusiness {
  businessId: string;
  name: string;
  basis: string;
  subscriptionStatus: string | null;
  usageQuantity: number | null;
  usageEvents: number | null;
  activationStates: string[];
  setupPaid: boolean | null;
  hasOpenInterval: boolean | null;
  activeTerm: {
    termMonths: number;
    priceRial: number;
    priceVersion: number;
    periodEnd: string;
    autoRenew: boolean;
  } | null;
}

export interface PriceHistoryResult {
  readOnly: true;
  asOf: string;
  target: {
    type: TargetType;
    key: string;
    label: string | null;
    termMonths?: number;
    configuration?: {
      state: "matched" | "missing" | "mismatch";
      pricingModel: string | null;
    };
  };
  versions: PriceHistoryVersion[];
  current: PriceHistoryVersion | null;
  affected: {
    basis: string;
    asOf: string;
    totalBusinesses: number;
    limit: number;
    businesses: AffectedBusiness[];
    truncated: boolean;
    caveats: string[];
  };
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return formatJalali(value, { withMonthName: true, withTime: true });
}

function versionStatus(
  version: PriceHistoryVersion,
  asOf: string,
  configuration?: PriceHistoryResult["target"]["configuration"],
): string {
  if (version.current) return "فعلی";
  if (version.published === false) return "منتشرنشده";
  if (!version.inForce && Date.parse(version.effectiveFrom) > Date.parse(asOf)) return "زمان‌بندی‌شده";
  if (version.inForce) {
    return configuration && configuration.state !== "matched"
      ? "در بازه — بدون پیکربندی فعلی"
      : "در بازه";
  }
  return "تاریخی";
}

function currentSummary(result: PriceHistoryResult): string {
  if (result.current) {
    return `نسخهٔ ${toPersianDigits(result.current.version)} — ${amountLabel(result.current)}`;
  }
  if (
    result.target.configuration &&
    result.target.configuration.state !== "matched" &&
    result.versions.some((version) => version.inForce)
  ) {
    return result.target.configuration.state === "missing"
      ? "بازهٔ باز تاریخی؛ پیکربندی فعلی این قابلیت حذف شده است"
      : "بازهٔ باز تاریخی؛ مدل قیمت فعلی این قابلیت تغییر کرده است";
  }
  return "هیچ نسخهٔ منتشرشده/در بازه‌ای وجود ندارد";
}

function amountLabel(version: PriceHistoryVersion): string {
  if (version.source === "service_price_schedules") {
    const setup =
      version.setupMode === "hour_equivalent"
        ? `${toPersianDigits(version.setupEquivalentHours ?? 0)} ساعت معادل`
        : tomanLabel(version.setupFixedRial ?? 0);
    return `راه‌اندازی: ${setup} — نرخ ساعتی: ${tomanLabel(version.hourlyRateRial ?? 0)}`;
  }
  if (version.source === "service_term_offers") {
    return `${tomanLabel(version.amountRial ?? 0)} برای ${toPersianDigits(version.termMonths ?? 0)} ماه`;
  }
  const unitSize = version.unitSize ?? 1;
  const perUnit =
    unitSize > 1
      ? ` / ${toPersianDigits(unitSize)} ${version.unit ?? ""}`
      : version.unit
        ? ` / ${version.unit}`
        : "";
  return `${formatRial(version.amountRial ?? 0)} ریال${perUnit}`;
}

function affectedDetail(business: AffectedBusiness): string {
  if (business.activeTerm) {
    const term = business.activeTerm;
    return `${toPersianDigits(term.termMonths)} ماهه، ${tomanLabel(term.priceRial)}، نسخهٔ ${toPersianDigits(term.priceVersion)}، تا ${dateLabel(term.periodEnd)}${term.autoRenew ? "، تمدید خودکار" : ""}`;
  }
  if (business.basis === "meter_usage_current_month") {
    return `${toPersianDigits(business.usageQuantity ?? 0)} واحد در ${toPersianDigits(business.usageEvents ?? 0)} رویداد`;
  }
  if (business.basis === "service_activation") {
    const states = business.activationStates.length > 0 ? business.activationStates.join("، ") : "—";
    return `وضعیت: ${states} — Setup پرداخت‌شده: ${business.setupPaid ? "بله" : "خیر"} — بازهٔ باز: ${business.hasOpenInterval ? "بله" : "خیر"}`;
  }
  return business.subscriptionStatus
    ? `وضعیت اشتراک: ${business.subscriptionStatus}`
    : "بدون رکورد اشتراک (پلن قدیمی)";
}

export function BillingPriceHistoryCard({
  plans = [],
  meters = [],
  services = [],
}: {
  plans?: PriceHistoryOption[];
  meters?: PriceHistoryOption[];
  services?: PriceHistoryOption[];
}) {
  const [targetType, setTargetType] = useState<TargetType>("plan");
  const [targetKey, setTargetKey] = useState("pro");
  const [termMonths, setTermMonths] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PriceHistoryResult | null>(null);

  function defaultKeyFor(type: TargetType): string {
    if (type === "plan") return plans[0]?.key ?? "pro";
    if (type === "meter") return meters[0]?.key ?? "messaging.sms_segment";
    if (type === "service" || type === "service_term") {
      const first = services[0];
      return first?.kind && first.key ? `${first.kind}:${first.key}` : "app:accounting";
    }
    return "";
  }

  function changeType(next: TargetType) {
    setTargetType(next);
    setTargetKey(defaultKeyFor(next));
    setError("");
    setResult(null);
  }

  async function loadHistory(event: FormEvent) {
    event.preventDefault();
    setError("");
    setResult(null);
    const key = targetKey.trim();
    if (!key) {
      setError(ERROR_LABELS.invalid_target_key);
      return;
    }
    if ((targetType === "service" || targetType === "service_term") && !key.includes(":")) {
      setError(ERROR_LABELS.invalid_service);
      return;
    }
    const params = new URLSearchParams({ targetType, targetKey: key });
    if (targetType === "service_term") params.set("termMonths", termMonths);
    setBusy(true);
    const response = await platformFetch<PriceHistoryResult>(
      `/api/platform/billing/price-history?${params.toString()}`,
    );
    setBusy(false);
    if (response.ok && response.data) {
      setResult(response.data);
    } else {
      const code = response.ok ? "bad_request" : response.code;
      setError(ERROR_LABELS[code] ?? platformErrorText(code) ?? "خواندن تاریخچهٔ قیمت انجام نشد.");
    }
  }

  const datalistId = "price-history-target-options";
  const options =
    targetType === "plan"
      ? plans
      : targetType === "meter"
        ? meters
        : targetType === "service" || targetType === "service_term"
          ? services
          : [];

  return (
    <Card title="تاریخچهٔ نسخه‌های قیمت و کسب‌وکارهای اثرپذیر (خواندنی)">
      <InfoBox>
        این بخش فقط می‌خواند: نسخه‌های قیمت تاریخی و قیمت جاری از همان جدول‌های کانونی نمایش داده می‌شوند و هیچ قیمتی منتشر یا بازنویسی نمی‌شود،
        مصرف یا فاکتور گذشته بازمحاسبه نمی‌شود و کوپن، سرویس یا کیف پولی تغییر نمی‌کند. فهرست کسب‌وکارها یک عکس لحظه‌ای فعلی است، نه پیش‌بینی صورتحساب آینده.
      </InfoBox>

      <form className="mt-3 space-y-3" onSubmit={(event) => void loadHistory(event)}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="نوع هدف قیمت">
            <select
              className={selectClass}
              value={targetType}
              onChange={(event) => changeType(event.target.value as TargetType)}
            >
              {(Object.keys(TARGET_LABELS) as TargetType[]).map((type) => (
                <option key={type} value={type}>
                  {TARGET_LABELS[type]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="کلید هدف قیمت">
            <input
              className={inputClass}
              dir="ltr"
              list={options.length > 0 ? datalistId : undefined}
              value={targetKey}
              onChange={(event) => setTargetKey(event.target.value)}
              placeholder="مثلاً pro یا app:accounting"
            />
            {options.length > 0 && (
              <datalist id={datalistId}>
                {options.map((option) => {
                  const value =
                    targetType === "service" || targetType === "service_term"
                      ? `${option.kind ?? ""}:${option.key}`
                      : option.key;
                  return (
                    <option key={value} value={value}>
                      {option.label ?? option.name ?? value}
                    </option>
                  );
                })}
              </datalist>
            )}
          </Field>
          {targetType === "service_term" && (
            <Field label="مدت ترم">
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
          )}
          <div className="flex items-end">
            <Button type="submit" disabled={busy}>
              {busy ? "در حال خواندن…" : "نمایش تاریخچه و اثرپذیرها"}
            </Button>
          </div>
        </div>
      </form>

      {error && <div className="mt-3"><ErrorBox>{error}</ErrorBox></div>}

      {result && (
        <div className="mt-4 space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <div className="text-xs text-muted-foreground">هدف</div>
              <div className="mt-1 text-sm font-semibold text-foreground">
                {result.target.label ?? result.target.key}
                <span className="mr-2 font-mono text-xs text-muted-foreground" dir="ltr">
                  {result.target.key}
                </span>
              </div>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <div className="text-xs text-muted-foreground">نسخهٔ جاری</div>
              <div className="mt-1 text-sm font-semibold text-foreground">
                {currentSummary(result)}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3">
              <div className="text-xs text-muted-foreground">زمان مبنا</div>
              <div className="mt-1 text-sm font-semibold text-foreground">{dateLabel(result.asOf)}</div>
            </div>
          </div>

          <section>
            <h4 className="mb-2 text-sm font-semibold text-foreground">نسخه‌های قیمت</h4>
            {result.versions.length === 0 ? (
              <EmptyState title="برای این هدف نسخهٔ قیمتی ثبت نشده است" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-xs">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="py-2 text-right font-medium">نسخه</th>
                      <th className="py-2 text-right font-medium">منبع</th>
                      <th className="py-2 text-right font-medium">مبلغ / تعرفه</th>
                      <th className="py-2 text-right font-medium">شروع اعتبار</th>
                      <th className="py-2 text-right font-medium">پایان اعتبار</th>
                      <th className="py-2 text-right font-medium">وضعیت</th>
                      <th className="py-2 text-right font-medium">یادداشت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.versions.map((version) => (
                      <tr key={version.id} className="border-t border-border">
                        <td className="py-2 tabular-nums text-foreground">
                          {toPersianDigits(version.version)}
                        </td>
                        <td className="py-2 font-mono text-[11px] text-muted-foreground" dir="ltr">
                          {version.source}
                        </td>
                        <td className="py-2 tabular-nums text-foreground">{amountLabel(version)}</td>
                        <td className="py-2 text-muted-foreground">{dateLabel(version.effectiveFrom)}</td>
                        <td className="py-2 text-muted-foreground">
                          {version.effectiveUntil ? dateLabel(version.effectiveUntil) : "باز"}
                        </td>
                        <td className="py-2 text-muted-foreground">
                          {versionStatus(version, result.asOf, result.target.configuration)}
                          {version.independentApp ? " — اپ مستقل" : ""}
                        </td>
                        <td className="py-2 text-muted-foreground">{version.note ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <h4 className="mb-2 text-sm font-semibold text-foreground">
              کسب‌وکارهای اثرپذیر — {BASIS_LABELS[result.affected.basis] ?? result.affected.basis}
            </h4>
            <p className="mb-2 text-xs text-muted-foreground">
              {toPersianDigits(result.affected.totalBusinesses)} کسب‌وکار در این پیش‌نمایش
              {result.affected.truncated
                ? ` (فهرست به ${toPersianDigits(result.affected.limit)} مورد محدود شده است)`
                : ""}
              . این فهرست فقط تطابق فعلی با داده‌های کانونی است و تغییر قیمت هیچ نوشتن یا بازمحاسبهٔ گذشته‌ای ایجاد نمی‌کند.
            </p>
            {result.affected.businesses.length === 0 ? (
              <EmptyState title="هیچ کسب‌وکار فعلی با این هدف تطابق ندارد" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="py-2 text-right font-medium">کسب‌وکار</th>
                      <th className="py-2 text-right font-medium">شناسه</th>
                      <th className="py-2 text-right font-medium">جزئیات مبنای اثرپذیری</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.affected.businesses.map((business) => (
                      <tr key={business.businessId} className="border-t border-border">
                        <td className="py-2 text-foreground">{business.name}</td>
                        <td className="py-2 font-mono text-[11px] text-muted-foreground" dir="ltr">
                          {business.businessId}
                        </td>
                        <td className="py-2 text-muted-foreground">{affectedDetail(business)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </Card>
  );
}
