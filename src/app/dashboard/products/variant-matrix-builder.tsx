"use client";

/**
 * «ساخت ماتریس تنوع» — the size × colour grid for the product form (#1567
 * P0 2.5), in the V20 Products studio's compact disclosure card
 * (`docs/design/bizamiz-products-new-v20.html`).
 *
 * Two axes (attribute definition + values, one per line or comma), a live
 * cell preview, and a generate button that appends one draft row per
 * combination — skipping combinations the form already holds and never
 * crossing the 100-variant ceiling.
 */
import { useMemo, useState } from "react";
import { ChevronDownIcon, Grid2X2Icon, PlusIcon } from "lucide-react";
import { toPersianDigits } from "@/lib/digits";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import {
  buildVariantDraftSeeds,
  parseAxisValues,
  type MatrixDraftSeed,
} from "@/lib/variant-matrix-draft";
import styles from "./v20/products-v20.module.css";

function unique(values: string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) === index);
}

export function VariantMatrixBuilder({
  definitions,
  existing,
  maxTotal,
  disabled,
  onGenerate,
  open: controlledOpen,
  onOpenChange,
}: {
  /** Only active definitions can anchor an axis — same rule as a variant row. */
  definitions: readonly AttributeDefinition[];
  /** Attribute-value sets the form already holds, for duplicate skipping. */
  existing: readonly MatrixDraftSeed[];
  /** The form's hard ceiling on total variant rows. */
  maxTotal: number;
  disabled?: boolean;
  /** Called with the cleaned seeds to append as draft rows. */
  onGenerate: (seeds: MatrixDraftSeed[], meta: { duplicates: number; truncated: number }) => void;
  /** Optional controlled disclosure state; defaults to local state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next);
    else setLocalOpen(next);
  };
  const [axisAId, setAxisAId] = useState("");
  const [axisAText, setAxisAText] = useState("");
  const [axisBId, setAxisBId] = useState("");
  const [axisBText, setAxisBText] = useState("");
  const [error, setError] = useState("");

  const preview = useMemo(
    () =>
      buildVariantDraftSeeds({
        axisA: { definitionId: axisAId, values: parseAxisValues(axisAText) },
        axisB: axisBId ? { definitionId: axisBId, values: parseAxisValues(axisBText) } : undefined,
        existing,
        maxTotal,
      }),
    [axisAId, axisAText, axisBId, axisBText, existing, maxTotal],
  );

  const sameAxis = Boolean(axisAId && axisBId && axisAId === axisBId);
  const remaining = Math.max(0, maxTotal - existing.length);
  const parsedA = unique(parseAxisValues(axisAText));
  const parsedB = unique(parseAxisValues(axisBText));

  function generate() {
    if (!preview.ok) {
      setError(preview.error);
      return;
    }
    if (preview.seeds.length === 0) {
      setError(
        preview.duplicates > 0
          ? "همهٔ ترکیب‌های این ماتریس از قبل در فرم وجود دارد."
          : "ترکیبی برای ساختن باقی نمانده است.",
      );
      return;
    }
    setError("");
    onGenerate(preview.seeds, { duplicates: preview.duplicates, truncated: preview.truncated });
  }

  if (definitions.length === 0) return null;

  const previewText = (() => {
    if (sameAxis) return "هر دو ویژگی نمی‌توانند یکی باشند؛ ویژگی دوم را عوض کنید یا بدون ویژگی دوم بسازید.";
    if (!preview.ok) {
      if (!axisAId) return "ابتدا ویژگی اول و دست‌کم یک مقدار وارد کنید.";
      if (parsedA.length === 0) return "مقادیر ویژگی اول را وارد کنید یا با کاما/خط جدید جدا کنید.";
      if (axisBId && parsedB.length === 0) return "مقادیر ویژگی دوم را وارد کنید یا آن را «بدون ویژگی دوم» بگذارید.";
      return "ابتدا ویژگی و مقادیر را وارد کنید.";
    }
    if (preview.seeds.length > 0) {
      let text = `${toPersianDigits(preview.seeds.length)} تنوع ساخته می‌شود`;
      if (preview.duplicates > 0) text += `؛ ${toPersianDigits(preview.duplicates)} تکراری رد می‌شود`;
      if (preview.truncated > 0) {
        text += `؛ ${toPersianDigits(preview.truncated)} مورد به خاطر سقف ${toPersianDigits(maxTotal)} ردیف ساخته نمی‌شود`;
      }
      return `${text}.`;
    }
    if (preview.duplicates > 0) return "همهٔ ترکیب‌های این ماتریس از قبل در فرم وجود دارد.";
    return "ترکیبی برای پیش‌نمایش نیست.";
  })();

  const canGenerate = !disabled && remaining > 0 && preview.ok && preview.seeds.length > 0 && !sameAxis;

  return (
    <section
      data-tour-id="product-new.matrix"
      className={`${styles.matrixCard} ${open ? styles.matrixCardOpen : ""}`}
      aria-label="ساخت ماتریس تنوع"
    >
      <button
        type="button"
        className={styles.matrixSum}
        aria-expanded={open}
        aria-controls="product-matrix-body"
        onClick={() => setOpen(!open)}
      >
        <span className={styles.subIco} aria-hidden="true">
          <Grid2X2Icon size={15} />
        </span>
        <span className={styles.matrixSumCopy}>
          <strong>ساخت ماتریس تنوع</strong>
          <small>سایز، رنگ و بقیهٔ ویژگی‌ها را یک‌جا ترکیب کنید</small>
        </span>
        <span className={styles.matrixSumState}>{open ? "بستن" : "ویژگی‌ها"}</span>
        <ChevronDownIcon className={styles.matrixSumChev} size={15} aria-hidden="true" />
      </button>

      {open ? (
        <div className={styles.matrixBody} id="product-matrix-body">
          <p className={styles.matrixLead}>
            هر ویژگی و مقادیرش را بنویسید؛ همهٔ ترکیب‌ها یک‌جا ساخته می‌شوند. ترکیب تکراری دوباره ساخته نمی‌شود و سقف {toPersianDigits(maxTotal)} تنوع است.
          </p>
          <div className={styles.axisFields}>
            <div className={styles.axisCol}>
              <div className={styles.axisHead}>
                <span className={`${styles.axisStep} ${styles.num}`} aria-hidden="true">
                  ۱
                </span>
                <span className={styles.fieldLabel}>ویژگی اول</span>
              </div>
              <div className={styles.axisPick}>
                <select
                  className={styles.input}
                  value={axisAId}
                  onChange={(event) => {
                    setAxisAId(event.target.value);
                    setError("");
                  }}
                  aria-label="محور اول ماتریس"
                >
                  <option value="">انتخاب ویژگی…</option>
                  {definitions.map((definition) => (
                    <option key={definition.id} value={definition.id}>
                      {definition.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.axisVals}>
                <textarea
                  className={styles.input}
                  rows={1}
                  value={axisAText}
                  onChange={(event) => {
                    setAxisAText(event.target.value);
                    setError("");
                  }}
                  placeholder="M، L، XL"
                  aria-label="مقادیر محور اول"
                  disabled={!axisAId}
                />
                <p className={styles.fieldHint}>مقادیر را با کاما یا خط جدید از هم جدا کنید.</p>
                <div className={styles.chips} aria-live="polite">
                  {parsedA.length ? (
                    parsedA.map((value) => (
                      <span key={value} className={styles.chipVal}>
                        {value}
                      </span>
                    ))
                  ) : (
                    <span className={styles.chipsEmpty}>
                      {axisAId ? "هنوز مقداری وارد نشده." : "اول ویژگی را انتخاب کنید."}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className={styles.axisCol}>
              <div className={styles.axisHead}>
                <span className={`${styles.axisStep} ${styles.num}`} aria-hidden="true">
                  ۲
                </span>
                <span className={styles.fieldLabel}>ویژگی دوم (اختیاری)</span>
              </div>
              <div className={styles.axisPick}>
                <select
                  className={styles.input}
                  value={axisBId}
                  onChange={(event) => {
                    setAxisBId(event.target.value);
                    setError("");
                  }}
                  aria-label="محور دوم ماتریس"
                >
                  <option value="">بدون ویژگی دوم</option>
                  {definitions.map((definition) => (
                    <option key={definition.id} value={definition.id}>
                      {definition.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className={`${styles.axisVals} ${!axisBId ? styles.axisValsOff : ""}`}>
                <textarea
                  className={styles.input}
                  rows={1}
                  value={axisBText}
                  onChange={(event) => {
                    setAxisBText(event.target.value);
                    setError("");
                  }}
                  placeholder={axisBId ? "مشکی، سرمه‌ای، سفید" : "اول ویژگی دوم را انتخاب کنید"}
                  aria-label="مقادیر محور دوم"
                  disabled={!axisBId}
                />
                <p className={styles.fieldHint}>خالی یعنی فقط ویژگی اول.</p>
                <div className={styles.chips} aria-live="polite">
                  {parsedB.length ? (
                    parsedB.map((value) => (
                      <span key={value} className={styles.chipVal}>
                        {value}
                      </span>
                    ))
                  ) : (
                    <span className={styles.chipsEmpty}>
                      {axisBId ? "هنوز مقداری وارد نشده." : "بدون ویژگی دوم."}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className={styles.matrixResult}>
            <div className={styles.matrixFoot}>
              <p aria-live="polite" role={error ? "alert" : undefined}>
                {error || previewText}
              </p>
            </div>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={!canGenerate}
              onClick={generate}
            >
              <PlusIcon size={15} aria-hidden="true" />
              ساخت تنوع‌ها
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
