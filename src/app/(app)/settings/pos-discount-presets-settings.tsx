"use client";

import { useCallback, useEffect, useState } from "react";
import { PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import { SectionCard, SectionCardSkeleton } from "@/app/dashboard/page-chrome";
import { ErrorBox, Field, InfoBox, api, errorMessage, inputClass } from "@/app/dashboard/ui";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import {
  DEFAULT_POS_DISCOUNT_PRESETS,
  MAX_POS_DISCOUNT_PRESETS,
  type PosDiscountPreset,
  type PosDiscountPresetKind,
} from "@/lib/pos-discount-presets";

const PRESET_ERRORS: Record<string, string> = {
  duplicate_preset: "این تخفیف آماده قبلاً اضافه شده است.",
  too_many_presets: `حداکثر ${toPersianDigits(MAX_POS_DISCOUNT_PRESETS)} تخفیف آماده می‌توان ثبت کرد.`,
  invalid_preset_value: "مقدار تخفیف معتبر نیست.",
  invalid_presets: "فهرست تخفیف‌های آماده معتبر نیست.",
};

export function PosDiscountPresetsSettings() {
  const money = useMoney();
  const [presets, setPresets] = useState<PosDiscountPreset[]>(() =>
    DEFAULT_POS_DISCOUNT_PRESETS.map((entry) => ({ ...entry })),
  );
  const [initial, setInitial] = useState<PosDiscountPreset[]>(() =>
    DEFAULT_POS_DISCOUNT_PRESETS.map((entry) => ({ ...entry })),
  );
  const [kind, setKind] = useState<PosDiscountPresetKind>("percent");
  const [draftValue, setDraftValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { ok, data } = await api<{ presets?: PosDiscountPreset[]; error?: string }>(
      "/api/settings/pos-discounts",
    );
    if (ok && Array.isArray(data.presets)) {
      setPresets(data.presets);
      setInitial(data.presets);
      setError("");
    } else {
      setError(errorMessage(data.error));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function formatPresetLabel(preset: PosDiscountPreset): string {
    if (preset.kind === "percent") return `${toPersianDigits(preset.value)}٪`;
    return money.format(preset.value);
  }

  function addPreset() {
    setError("");
    setSaved(false);
    if (presets.length >= MAX_POS_DISCOUNT_PRESETS) {
      setError(PRESET_ERRORS.too_many_presets);
      return;
    }

    let normalizedValue: number;
    if (kind === "percent") {
      const cleaned = toLatinDigits(draftValue).replace(/[٬,\s]/g, "").trim();
      const num = Number(cleaned);
      if (!cleaned || !Number.isFinite(num) || num < 0 || num > 100) {
        setError("درصد تخفیف باید عددی بین ۰ تا ۱۰۰ باشد.");
        return;
      }
      normalizedValue = Math.round(num * 100) / 100;
    } else {
      const parsed = money.tryParse(draftValue);
      if (!parsed.ok || parsed.rial <= 0) {
        setError(`مبلغ تخفیف باید بیشتر از صفر (${money.unitLabel}) باشد.`);
        return;
      }
      normalizedValue = parsed.rial;
    }

    if (presets.some((entry) => entry.kind === kind && entry.value === normalizedValue)) {
      setError(PRESET_ERRORS.duplicate_preset);
      return;
    }

    const id = `preset-${kind}-${String(normalizedValue).replace(".", "_")}`;
    setPresets((current) => [...current, { id, kind, value: normalizedValue }]);
    setDraftValue("");
  }

  function removePreset(id: string) {
    setError("");
    setSaved(false);
    setPresets((current) => current.filter((entry) => entry.id !== id));
  }

  async function save(reset = false) {
    setSaving(true);
    setError("");
    setSaved(false);
    const { ok, data } = await api<{ presets?: PosDiscountPreset[]; error?: string }>(
      "/api/settings/pos-discounts",
      {
        method: "PUT",
        body: JSON.stringify(reset ? { resetToDefaults: true } : { presets }),
      },
    );
    setSaving(false);
    if (!ok || !Array.isArray(data.presets)) {
      setError((data.error && PRESET_ERRORS[data.error]) || errorMessage(data.error));
      return;
    }
    setPresets(data.presets);
    setInitial(data.presets);
    setSaved(true);
  }

  if (loading) return <SectionCardSkeleton rows={3} />;

  const dirty = JSON.stringify(presets) !== JSON.stringify(initial);

  return (
    <div className="space-y-4">
      <ErrorBox>{error}</ErrorBox>
      {saved ? (
        <InfoBox>تخفیف‌های آمادهٔ صندوق فروش ذخیره شد و بلافاصله در صندوق اعمال می‌شود.</InfoBox>
      ) : null}

      <SectionCard
        title="تخفیف‌های آمادهٔ صندوق فروش"
        description="دکمه‌های سریع تخفیف در سبد خرید صندوق فروش برای کل کسب‌وکار. علاوه بر این دکمه‌ها، صندوق‌دار دارای مجوز تخفیف می‌تواند تخفیف دستی (درصدی یا مبلغی) هم وارد کند."
      >
        <div className="space-y-4">
          {presets.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
              هیچ تخفیف آماده‌ای ثبت نشده است. در صندوق فروش فقط ورود دستی تخفیف نمایش داده می‌شود.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2" aria-label="فهرست تخفیف‌های آماده">
              {presets.map((preset) => (
                <li
                  key={preset.id}
                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
                >
                  <span className="font-medium">{formatPresetLabel(preset)}</span>
                  <span className="text-xs text-muted-foreground">
                    {preset.kind === "percent" ? "درصدی" : "مبلغی"}
                  </span>
                  <button
                    type="button"
                    onClick={() => removePreset(preset.id)}
                    aria-label={`حذف تخفیف ${formatPresetLabel(preset)}`}
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2Icon className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[160px_minmax(0,1fr)_auto] sm:items-end">
            <Field label="نوع تخفیف" htmlFor="pos-discount-preset-kind">
              <select
                id="pos-discount-preset-kind"
                className={inputClass}
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value as PosDiscountPresetKind);
                  setDraftValue("");
                  setError("");
                }}
              >
                <option value="percent">درصدی (٪)</option>
                <option value="amount">مبلغی ({money.unitLabel})</option>
              </select>
            </Field>
            <Field
              label={kind === "percent" ? "درصد تخفیف (۰ تا ۱۰۰)" : `مبلغ تخفیف (${money.unitLabel})`}
              htmlFor="pos-discount-preset-value"
            >
              <PersianNumberInput
                id="pos-discount-preset-value"
                className={inputClass}
                inputMode={kind === "percent" ? "decimal" : "numeric"}
                allowDecimal={kind === "percent"}
                allowNegative={false}
                grouping={kind === "amount"}
                value={draftValue}
                placeholder={kind === "percent" ? "مثلاً ۱۵" : "مثلاً ۵۰٬۰۰۰"}
                onChange={(event) => setDraftValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addPreset();
                  }
                }}
              />
            </Field>
            <Button
              type="button"
              variant="outline"
              disabled={saving || presets.length >= MAX_POS_DISCOUNT_PRESETS}
              onClick={addPreset}
            >
              <PlusIcon className="size-4" aria-hidden="true" />
              افزودن
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            حداکثر {toPersianDigits(MAX_POS_DISCOUNT_PRESETS)} مورد مجاز است ({toPersianDigits(presets.length)} از {toPersianDigits(MAX_POS_DISCOUNT_PRESETS)}).
          </p>
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void save(false)} disabled={!dirty || saving}>
          {saving ? "در حال ذخیره…" : "ذخیرهٔ تنظیمات"}
        </Button>
        <Button type="button" variant="outline" onClick={() => void save(true)} disabled={saving}>
          <RotateCcwIcon className="size-4" aria-hidden="true" />
          بازنشانی به پیش‌فرض (۰٪، ۵٪، ۱۰٪)
        </Button>
      </div>
    </div>
  );
}
