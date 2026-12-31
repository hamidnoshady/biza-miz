"use client";

/**
 * #1379 — plan term-discount and coupon-stacking configuration.
 *
 * The commercial settings API already stores 1/3/12-month discounts in basis
 * points and the opt-in stacking flag (migration 0306). This card exposes those
 * values through the existing Rules tab, keeps 0 = disabled explicit, and
 * previews the canonical plan quote (gross, savings, tax, final and monthly
 * equivalent) without writing any quote or coupon state.
 */
import { useEffect, useState, type FormEvent } from "react";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { tomanLabel } from "@/lib/platform-money";
import { platformFetch } from "@/lib/platform-client";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useUnsavedForm } from "./unsaved-changes-provider";
import {
  Button,
  Card,
  ErrorBox,
  Field,
  InfoBox,
  inputClass,
  selectClass,
} from "../../ui";

interface PlanPreviewQuote {
  termMonths: number;
  totals: {
    grossRial: number;
    discountRial: number;
    couponDiscountRial: number;
    taxRial: number;
    netRial: number;
  };
}

interface PlanPreviewSimulation {
  planKey: string;
  termMonths: number;
  taxRateBps: number;
  termDiscountRate: number;
  stackingPolicy: string;
  quote: PlanPreviewQuote | null;
  refusal: string | null;
}

interface PreviewResponse {
  simulation?: PlanPreviewSimulation;
  error?: string;
}

const REFUSAL_LABELS: Record<string, string> = {
  plan_not_found: "پلن پیدا نشد.",
  plan_not_purchasable: "پلن فعال نیست و قابل فروش نیست.",
  plan_price_missing: "قیمت پایه یا منتشرشده برای این پلن وجود ندارد.",
};

const STACKING_LABELS: Record<string, string> = {
  best_single: "بهترین تخفیف (بدون جمع)",
  stack: "جمع تخفیف‌ها",
};

function percentFromBps(value: unknown): string {
  const bps = Number(value ?? 0);
  if (!Number.isFinite(bps) || bps < 0 || bps > 10_000) return "0";
  const percent = Math.round(bps) / 100;
  return String(percent);
}

function parsePercentToBps(raw: string): number | null {
  const normalized = toLatinDigits(raw.trim()).replace(/[٬,\s]/g, "").replace("٫", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return Math.round(value * 100);
}

function percentLabel(rate: number): string {
  const percent = rate * 100;
  const text = Number.isInteger(percent) ? String(percent) : percent.toFixed(2).replace(/\.?0+$/, "");
  return `${toPersianDigits(text)}٪`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums text-foreground" dir="ltr">
        {value || "—"}
      </dd>
    </div>
  );
}

export function TermDiscountCard({
  settings,
  onSaved,
}: {
  settings: Record<string, unknown> | undefined;
  onSaved?: () => void;
}) {
  const [percent1, setPercent1] = useState("0");
  const [percent3, setPercent3] = useState("0");
  const [percent12, setPercent12] = useState("0");
  const [stacking, setStacking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [planKey, setPlanKey] = useState("");
  const [termMonths, setTermMonths] = useState("12");
  const [preview, setPreview] = useState<PlanPreviewSimulation | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setPercent1(percentFromBps(settings.term_discount_bps_1));
    setPercent3(percentFromBps(settings.term_discount_bps_3));
    setPercent12(percentFromBps(settings.term_discount_bps_12));
    setStacking(settings.coupon_stacking_enabled === true);
  }, [settings]);

  const baseline = settings
    ? JSON.stringify({
        percent1: percentFromBps(settings.term_discount_bps_1),
        percent3: percentFromBps(settings.term_discount_bps_3),
        percent12: percentFromBps(settings.term_discount_bps_12),
        stacking: settings.coupon_stacking_enabled === true,
      })
    : null;
  const current = JSON.stringify({ percent1, percent3, percent12, stacking });
  useUnsavedForm(baseline !== null && current !== baseline);

  function save(ev: FormEvent) {
    ev.preventDefault();
    setError("");
    setMessage("");
    const bps1 = parsePercentToBps(percent1);
    const bps3 = parsePercentToBps(percent3);
    const bps12 = parsePercentToBps(percent12);
    if (bps1 === null || bps3 === null || bps12 === null) {
      setError("درصد تخفیف هر ترم باید عددی بین ۰ تا ۱۰۰ با حداکثر دو رقم اعشار باشد.");
      return;
    }
    if (busy) return;
    setBusy(true);
    void platformFetch("/api/platform/billing/settings", {
      method: "PUT",
      body: {
        termDiscountBps1: bps1,
        termDiscountBps3: bps3,
        termDiscountBps12: bps12,
        couponStackingEnabled: stacking,
      },
    }).then((result) => {
      setBusy(false);
      if (result.ok) {
        setMessage("تنظیمات تخفیف مدت و سیاست کوپن ذخیره شد.");
        onSaved?.();
      } else {
        setError("ذخیرهٔ تنظیمات تخفیف مدت انجام نشد.");
      }
    });
  }

  async function runPreview() {
    setPreviewError("");
    const trimmedPlan = planKey.trim();
    const months = Number(termMonths);
    if (!trimmedPlan) {
      setPreviewError("کلید پلن را وارد کنید.");
      return;
    }
    if (months !== 1 && months !== 3 && months !== 12) {
      setPreviewError("مدت دوره باید ۱، ۳ یا ۱۲ ماه باشد.");
      return;
    }
    setPreviewLoading(true);
    const result = await platformFetch<PreviewResponse>("/api/platform/billing/simulator", {
      method: "POST",
      body: { mode: "plan", planKey: trimmedPlan, termMonths: months, policyVersion: 0 },
    });
    setPreviewLoading(false);
    if (result.ok && result.data?.simulation) {
      setPreview(result.data.simulation);
    } else {
      setPreview(null);
      setPreviewError("پیش‌نمایش محاسبه نشد.");
    }
  }

  const quote = preview?.quote ?? null;

  return (
    <Card title="تخفیف‌های مدت و سیاست کوپن">
      <InfoBox>
        نرخ تخفیف هر ترم (۱، ۳ و ۱۲ ماه) پیکربندی است و مقدار ۰ یعنی آن ترم بدون تخفیف است. تخفیف
        مدت پیش از مالیات و فقط روی مبلغ تکرارشونده اعمال می‌شود. جمع تخفیف کوپن با تخفیف مدت به‌صورت
        پیش‌فرض خاموش است و فقط با تصمیم صریح فعال می‌شود.
      </InfoBox>
      <ErrorBox>{error}</ErrorBox>
      {message && <InfoBox>{message}</InfoBox>}
      <form className="space-y-3 text-sm" onSubmit={save}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="تخفیف ترم ۱ ماهه (٪ — ۰ = غیرفعال)">
            <PersianNumberInput
              className={inputClass}
              inputMode="decimal"
              value={percent1}
              onChange={(event) => setPercent1(event.target.value)}
              disabled={busy}
            />
          </Field>
          <Field label="تخفیف ترم ۳ ماهه (٪ — ۰ = غیرفعال)">
            <PersianNumberInput
              className={inputClass}
              inputMode="decimal"
              value={percent3}
              onChange={(event) => setPercent3(event.target.value)}
              disabled={busy}
            />
          </Field>
          <Field label="تخفیف ترم ۱۲ ماهه (٪ — ۰ = غیرفعال)">
            <PersianNumberInput
              className={inputClass}
              inputMode="decimal"
              value={percent12}
              onChange={(event) => setPercent12(event.target.value)}
              disabled={busy}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={stacking}
            onChange={(event) => setStacking(event.target.checked)}
            disabled={busy}
          />
          اجازهٔ جمع تخفیف کوپن با تخفیف مدت (پیش‌فرض: خاموش)
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? "در حال ذخیره…" : "ذخیرهٔ تخفیف‌های مدت"}
        </Button>
      </form>

      <div className="mt-4 rounded-xl border border-border bg-card p-4">
        <p className="mb-3 text-sm font-semibold text-foreground">
          پیش‌نمایش معادل ماهانه و مبلغ نهایی
        </p>
        <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
          <Field label="کلید پلن">
            <input
              className={inputClass}
              dir="ltr"
              value={planKey}
              onChange={(event) => setPlanKey(event.target.value)}
              placeholder="business"
            />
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
          <Button type="button" onClick={() => void runPreview()} disabled={previewLoading}>
            {previewLoading ? "در حال محاسبه…" : "محاسبهٔ پیش‌نمایش"}
          </Button>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          پیش‌نمایش با تنظیمات ذخیره‌شده و موتور قیمت‌گذاری کانونیکال محاسبه می‌شود؛ پس از ذخیره دوباره
          اجرا کنید.
        </p>
        <ErrorBox>{previewError}</ErrorBox>
        {preview && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
            <p className="text-xs text-muted-foreground">
              پلن <span dir="ltr">{preview.planKey}</span> — دورهٔ{" "}
              {toPersianDigits(preview.termMonths)} ماهه — تخفیف مدت اعمال‌شده{" "}
              {percentLabel(preview.termDiscountRate)} — سیاست کوپن:{" "}
              {STACKING_LABELS[preview.stackingPolicy] ?? preview.stackingPolicy}
            </p>
            {quote ? (
              <div className="grid gap-2 sm:grid-cols-5">
                <Stat label="جمع پیش از تخفیف" value={tomanLabel(quote.totals.grossRial)} />
                <Stat
                  label="صرفه‌جویی (تخفیف)"
                  value={tomanLabel(quote.totals.discountRial + quote.totals.couponDiscountRial)}
                />
                <Stat label="مالیات" value={tomanLabel(quote.totals.taxRial)} />
                <Stat label="مبلغ نهایی" value={tomanLabel(quote.totals.netRial)} />
                <Stat
                  label="معادل ماهانه"
                  value={tomanLabel(Math.round(quote.totals.netRial / preview.termMonths))}
                />
              </div>
            ) : (
              <ErrorBox>
                امتناع: {REFUSAL_LABELS[preview.refusal ?? ""] ?? preview.refusal ?? "پیش‌نمایش در دسترس نیست."}
              </ErrorBox>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
