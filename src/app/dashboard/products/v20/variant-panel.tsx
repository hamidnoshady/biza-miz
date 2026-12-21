"use client";

/**
 * Step 07 of the Products V20 studio — «تنوع‌های محصول».
 *
 * Real variant rows over the existing `FormState`: the live summary strip
 * (count, total stock, sale range, value at cost), the bulk apply bar, one
 * card per variant with its attributes/SKU/barcode/prices/quantity/image, and
 * the compact «ساخت ماتریس تنوع» disclosure. The draft reconciliation and
 * stale-value repair affordances stay exactly as they were in the V18 form.
 */
import Link from "next/link";
import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import {
  AlertTriangleIcon,
  BoxIcon,
  CheckIcon,
  InfoIcon,
  Layers3Icon,
  PlusIcon,
  ScanBarcodeIcon,
  Trash2Icon,
  WalletIcon,
} from "lucide-react";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { internalBarcodeForPayload } from "@/lib/barcode";
import { toPersianDigits } from "@/lib/digits";
import { attributeComparisonKey } from "@/lib/product-attributes";
import { accountingProductsHref } from "@/lib/app-routes";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import type { DraftAttributeReconciliationIssue } from "@/lib/product-attribute-drafts";
import type { ProductValidationIssue } from "@/lib/product-input";
import type { MatrixDraftSeed } from "@/lib/variant-matrix-draft";
import { MediaImageField } from "../../media/media-picker";
import { VariantMatrixBuilder } from "../variant-matrix-builder";
import type { ScannerTarget } from "./barcode-scan-drawer";
import {
  formatFaNumber,
  MAX_VARIANTS,
  parseDisplayNumber,
  type DraftId,
  type FormState,
  type VariantDraft,
} from "./studio-model";
import styles from "./products-v20.module.css";

type ReconciliationIssue = DraftAttributeReconciliationIssue;

export function VariantPanel({
  form,
  activeDefinitions,
  definitions,
  fieldErrors,
  issues,
  reconciliationIssues,
  replacementTargets,
  setReplacementTargets,
  busy,
  moneyUnitLabel,
  onSetVariant,
  onAddVariant,
  onRemoveVariant,
  onGenerateMatrix,
  onRepair,
  onOpenScanner,
  onNotice,
  onError,
  matrixOpen,
  onMatrixOpenChange,
  supportsVariants = true,
}: {
  form: FormState;
  activeDefinitions: AttributeDefinition[];
  definitions: AttributeDefinition[] | null;
  fieldErrors: Map<string, string>;
  issues: ProductValidationIssue[];
  reconciliationIssues: ReconciliationIssue[];
  replacementTargets: Record<string, string>;
  setReplacementTargets: Dispatch<SetStateAction<Record<string, string>>>;
  busy: boolean;
  moneyUnitLabel: string;
  onSetVariant: (variantId: DraftId, patch: Partial<VariantDraft>) => void;
  onAddVariant: () => void;
  onRemoveVariant: (variantId: DraftId) => void;
  onGenerateMatrix: (seeds: MatrixDraftSeed[], meta: { duplicates: number; truncated: number }) => void;
  onRepair: (issue: ReconciliationIssue, action: "replace" | "remove") => void;
  onOpenScanner: (target: ScannerTarget) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  matrixOpen: boolean;
  onMatrixOpenChange: (open: boolean) => void;
  supportsVariants?: boolean;
}) {
  const [bulkPrice, setBulkPrice] = useState("");
  const [bulkBuy, setBulkBuy] = useState("");
  const [bulkQty, setBulkQty] = useState("");
  const [bulkError, setBulkError] = useState<{ field: string; message: string } | null>(null);

  const defaultSell = parseDisplayNumber(form.sellPrice);
  const defaultBuy = parseDisplayNumber(form.purchasePrice);
  const defaultQty = parseDisplayNumber(form.quantity);
  const unit = form.unit.trim() || "عدد";

  const effective = useCallback(
    (variant: VariantDraft) => ({
      sell: parseDisplayNumber(variant.sellPrice) ?? defaultSell,
      buy: parseDisplayNumber(variant.purchasePrice) ?? defaultBuy,
      qty: parseDisplayNumber(variant.quantity) ?? defaultQty,
    }),
    [defaultSell, defaultBuy, defaultQty],
  );

  const summary = useMemo(() => {
    const variants = form.variants;
    const total = variants.length;
    const sells: number[] = [];
    const stocks: number[] = [];
    let sumValue = 0;
    let valueKnown = false;
    let outCount = 0;
    variants.forEach((variant) => {
      const { sell, buy, qty } = effective(variant);
      if (sell !== null && sell > 0) sells.push(sell);
      if (qty !== null) stocks.push(qty);
      if (qty !== null && buy !== null) {
        sumValue += qty * buy;
        valueKnown = true;
      }
      if (variant.quantity.trim() !== "") {
        const own = parseDisplayNumber(variant.quantity);
        if (own !== null && own <= 0) outCount += 1;
      }
    });
    let missing = 0;
    const owners = new Map<string, Set<string>>();
    const combos = new Map<string, number>();
    variants.forEach((variant) => {
      let missingOne = false;
      const comboParts: string[] = [];
      activeDefinitions.forEach((definition) => {
        const raw = (variant.values[definition.id] ?? "").trim();
        if (!raw) {
          missingOne = true;
          return;
        }
        const key = `${definition.id}=${attributeComparisonKey(raw)}`;
        comboParts.push(key);
        if (!owners.has(key)) owners.set(key, new Set());
        owners.get(key)!.add(String(variant.id));
      });
      if (missingOne) missing += 1;
      const comboKey = comboParts.sort().join("|");
      if (comboKey) combos.set(comboKey, (combos.get(comboKey) ?? 0) + 1);
    });
    const invariant = activeDefinitions
      .filter((definition) => {
        const carried = variants.length > 0 && variants.every((variant) => (variant.values[definition.id] ?? "").trim());
        if (!carried) return false;
        const keys = [...owners.keys()].filter((key) => key.startsWith(`${definition.id}=`));
        return keys.length === 1;
      })
      .map((definition) => definition.name);
    const duplicates = [...combos.values()].filter((count) => count > 1).length;
    const notes: string[] = [];
    if (missing) notes.push(`${toPersianDigits(missing)} تنوع هنوز همهٔ ویژگی‌ها را ندارد`);
    if (duplicates) notes.push("ترکیب تکراری در فهرست هست");
    if (invariant.length) notes.push(`ویژگی «${invariant.join("، ")}» برای همه یکی است`);
    return {
      total,
      totalStock: stocks.reduce((sum, value) => sum + value, 0),
      outCount,
      minSell: sells.length ? Math.min(...sells) : null,
      maxSell: sells.length ? Math.max(...sells) : null,
      sumValue: valueKnown ? sumValue : null,
      notes,
      missing,
      duplicates,
      invariant,
    };
  }, [form.variants, activeDefinitions, effective]);

  function applyBulk(kind: "price" | "buy" | "qty") {
    const field = kind === "price" ? "sellPrice" : kind === "buy" ? "purchasePrice" : "quantity";
    const raw = kind === "price" ? bulkPrice : kind === "buy" ? bulkBuy : bulkQty;
    const numeric = parseDisplayNumber(raw);
    const label = kind === "price" ? "قیمت فروش" : kind === "buy" ? "قیمت خرید" : "موجودی";
    if (raw.trim() === "" || numeric === null || numeric < 0 || (kind !== "qty" && numeric <= 0)) {
      const message = kind === "qty" ? "موجودی را به عدد صفر یا بیشتر وارد کنید." : "قیمت را به عددی بیشتر از صفر وارد کنید.";
      setBulkError({ field: kind, message });
      onError(message);
      return;
    }
    setBulkError(null);
    form.variants.forEach((variant) => onSetVariant(variant.id, { [field]: raw.trim() }));
    onNotice(kind === "qty" ? `موجودی برای همهٔ ${toPersianDigits(form.variants.length)} تنوع ثبت شد.` : `${label} برای همهٔ ${toPersianDigits(form.variants.length)} تنوع ثبت شد.`);
  }

  const vstatPrice =
    summary.minSell === null
      ? "—"
      : summary.maxSell !== null && summary.maxSell !== summary.minSell
        ? `از ${formatFaNumber(summary.minSell)}`
        : formatFaNumber(summary.minSell);

  const showEmptyDefinitions = activeDefinitions.length === 0 && form.variants.length === 0;

  return (
    <div>
      <div className={styles.vstat} aria-live="polite">
        <div className={styles.vstatCell}>
          <span className={styles.vstatIco} aria-hidden="true">
            <Layers3Icon size={15} />
          </span>
          <span className={styles.vstatCopy}>
            <small>تنوع‌ها</small>
            <strong className={styles.num}>{formatFaNumber(summary.total)} تنوع</strong>
          </span>
        </div>
        <div className={styles.vstatCell}>
          <span className={styles.vstatIco} aria-hidden="true">
            <BoxIcon />
          </span>
          <span className={styles.vstatCopy}>
            <small>
              موجودی کل · <span style={{ color: summary.outCount ? "var(--p-danger)" : undefined }}>ناموجود: {formatFaNumber(summary.outCount)}</span>
            </small>
            <strong className={styles.num}>
              {formatFaNumber(summary.totalStock, 3)} {unit}
            </strong>
          </span>
        </div>
        <div className={styles.vstatCell}>
          <span className={styles.vstatIco} aria-hidden="true">
            <WalletIcon size={15} />
          </span>
          <span className={styles.vstatCopy}>
            <small>قیمت فروش ({moneyUnitLabel})</small>
            <strong className={styles.num} title={summary.minSell !== null ? `از ${formatFaNumber(summary.minSell)} تا ${formatFaNumber(summary.maxSell ?? summary.minSell)}` : undefined}>
              {vstatPrice}
            </strong>
          </span>
        </div>
        <div className={styles.vstatCell}>
          <span className={styles.vstatIco} aria-hidden="true">
            <Layers3Icon size={15} />
          </span>
          <span className={styles.vstatCopy}>
            <small>ارزش موجودی به خرید ({moneyUnitLabel})</small>
            <strong className={styles.num}>{summary.sumValue !== null ? formatFaNumber(summary.sumValue) : "—"}</strong>
          </span>
        </div>
      </div>

      <p className={`${styles.vlive} ${summary.notes.length ? styles.vliveAlert : ""}`} aria-live="polite">
        {summary.notes.length
          ? summary.notes.join(" · ")
          : summary.total > 0
            ? "قیمت، موجودی، کد و بارکد هر تنوع جدا از بقیه ذخیره می‌شود."
            : ""}
      </p>

      <section className={styles.vlist} aria-label="فهرست تنوع‌های محصول">
        <div className={styles.vlistHead}>
          <div className={styles.vlistTitle}>
            <span className={styles.vlistIco} aria-hidden="true">
              <Layers3Icon size={15} />
            </span>
            <span className={styles.vlistTitleCopy}>
              <strong>تنوع‌های محصول</strong>
              <small>{summary.total > 0 ? `${toPersianDigits(summary.total)} تنوع ساخته شده` : "این محصول فعلاً ساده است"}</small>
            </span>
          </div>
          <div className={styles.vlistActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSoft} ${styles.btnSm}`}
              disabled={busy || form.variants.length >= MAX_VARIANTS || activeDefinitions.length === 0}
              onClick={onAddVariant}
            >
              {form.variants.length >= MAX_VARIANTS ? <CheckIcon size={15} aria-hidden="true" /> : <PlusIcon size={15} aria-hidden="true" />}
              {form.variants.length >= MAX_VARIANTS
                ? "حداکثر ۱۰۰ تنوع ثبت شده است"
                : activeDefinitions.length === 0
                  ? "برای تنوع، ویژگی فعال لازم است"
                  : "افزودن تنوع"}
            </button>
          </div>
        </div>

        {form.variants.length > 0 ? (
          <>
            <div className={styles.vapply} role="group" aria-label="اعمال گروهی روی همهٔ تنوع‌ها">
              <div className={styles.vapplyTitle}>
                <span>اعمال یک‌جا روی همه</span>
                <small>فیلد خالی یعنی مقدار پیش‌فرض همین صفحه</small>
              </div>
              <div className={styles.vapplyField}>
                <label className={styles.vapplyTxt} htmlFor="products-bulk-price">
                  قیمت فروش ({moneyUnitLabel})
                </label>
                <div className={styles.vapplyCtrl}>
                  <PersianNumberInput
                    id="products-bulk-price"
                    className={styles.input}
                    dir="ltr"
                    value={bulkPrice}
                    allowNegative={false}
                    onChange={(event) => {
                      setBulkPrice(event.target.value);
                      if (bulkError?.field === "price") setBulkError(null);
                      onError("");
                    }}
                    placeholder="مثلاً ۱٬۲۰۰٬۰۰۰"
                    aria-label="قیمت فروش برای همهٔ تنوع‌ها"
                    aria-invalid={bulkError?.field === "price" || undefined}
                  />
                  <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => applyBulk("price")}>
                    اعمال به همه
                  </button>
                </div>
                {bulkError?.field === "price" ? <span className={styles.fieldError}>{bulkError.message}</span> : null}
              </div>
              <div className={styles.vapplyField}>
                <label className={styles.vapplyTxt} htmlFor="products-bulk-buy">
                  قیمت خرید ({moneyUnitLabel})
                </label>
                <div className={styles.vapplyCtrl}>
                  <PersianNumberInput
                    id="products-bulk-buy"
                    className={styles.input}
                    dir="ltr"
                    value={bulkBuy}
                    allowNegative={false}
                    onChange={(event) => {
                      setBulkBuy(event.target.value);
                      if (bulkError?.field === "buy") setBulkError(null);
                      onError("");
                    }}
                    placeholder="مثلاً ۸۰۰٬۰۰۰"
                    aria-label="قیمت خرید برای همهٔ تنوع‌ها"
                    aria-invalid={bulkError?.field === "buy" || undefined}
                  />
                  <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => applyBulk("buy")}>
                    اعمال به همه
                  </button>
                </div>
                {bulkError?.field === "buy" ? <span className={styles.fieldError}>{bulkError.message}</span> : null}
              </div>
              <div className={styles.vapplyField}>
                <label className={styles.vapplyTxt} htmlFor="products-bulk-qty">
                  موجودی اولیه
                </label>
                <div className={styles.vapplyCtrl}>
                  <PersianNumberInput
                    id="products-bulk-qty"
                    className={styles.input}
                    dir="ltr"
                    inputMode="decimal"
                    allowDecimal
                    allowNegative={false}
                    value={bulkQty}
                    onChange={(event) => {
                      setBulkQty(event.target.value);
                      if (bulkError?.field === "qty") setBulkError(null);
                      onError("");
                    }}
                    placeholder="مثلاً ۵"
                    aria-label="موجودی برای همهٔ تنوع‌ها"
                    aria-invalid={bulkError?.field === "qty" || undefined}
                  />
                  <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => applyBulk("qty")}>
                    اعمال به همه
                  </button>
                </div>
                {bulkError?.field === "qty" ? <span className={styles.fieldError}>{bulkError.message}</span> : null}
              </div>
            </div>

            <div className={styles.vcards}>
              {form.variants.map((variant, index) => {
                const n = toPersianDigits(index + 1);
                const variantPrefix = `variants.${index}`;
                const rowError = issues.find(
                  (entry) => entry.field.startsWith(`${variantPrefix}.attributes`) || entry.field === variantPrefix,
                )?.message;
                const staleAttributeIssues = reconciliationIssues.filter(
                  (entry) =>
                    entry.variantId === variant.id &&
                    ["definition_removed", "definition_inactive", "unmapped_legacy_value"].includes(entry.reason),
                );
                const { sell, buy, qty } = effective(variant);
                const hasProfit = sell !== null && buy !== null && sell > 0 && buy > 0;
                const profit = hasProfit ? (sell as number) - (buy as number) : null;
                const loss = profit !== null && profit < 0;
                const stockValue = qty !== null && buy !== null ? qty * buy : null;
                const invalidValues = activeDefinitions.flatMap((definition) => {
                  const savedValue = (variant.values[definition.id] ?? "").trim();
                  if (!savedValue || definition.options.length === 0) return [];
                  const matching = definition.options.find(
                    (option) => attributeComparisonKey(option) === attributeComparisonKey(savedValue),
                  );
                  return matching ? [] : [{ definition, savedValue }];
                });
                return (
                  <article key={variant.id} className={styles.vcard} data-variant-id={String(variant.id)}>
                    <header className={styles.vcHead}>
                      <span className={`${styles.vcIdx} ${styles.num}`} aria-hidden="true">
                        {n}
                      </span>
                      <div className={styles.vname}>
                        <strong>تنوع {n}</strong>
                        <div className={styles.vcAttrs}>
                          {activeDefinitions.map((definition) => {
                            const savedValue = variant.values[definition.id] ?? "";
                            const matchingOption = definition.options.find(
                              (option) =>
                                attributeComparisonKey(option) === attributeComparisonKey(savedValue),
                            );
                            const invalidSavedOption = Boolean(
                              savedValue && definition.options.length > 0 && !matchingOption,
                            );
                            const label = `ویژگی ${definition.name} برای تنوع ${n}`;
                            if (definition.options.length > 0) {
                              return (
                                <label key={definition.id} className={styles.vattr}>
                                  <span className={styles.srOnly}>{label}</span>
                                  <select
                                    value={matchingOption ?? ""}
                                    aria-label={label}
                                    aria-invalid={invalidSavedOption || undefined}
                                    onChange={(event) =>
                                      onSetVariant(variant.id, {
                                        values: { ...variant.values, [definition.id]: event.target.value },
                                      })
                                    }
                                  >
                                    <option value="">
                                      {invalidSavedOption ? "انتخاب مقدار جایگزین" : `${definition.name}…`}
                                    </option>
                                    {definition.options.map((option) => (
                                      <option key={option} value={option}>
                                        {option}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              );
                            }
                            return (
                              <label key={definition.id} className={styles.vattr}>
                                <span className={styles.srOnly}>{label}</span>
                                <input
                                  value={savedValue}
                                  aria-label={label}
                                  maxLength={200}
                                  placeholder={definition.name}
                                  onChange={(event) =>
                                    onSetVariant(variant.id, {
                                      values: { ...variant.values, [definition.id]: event.target.value },
                                    })
                                  }
                                />
                              </label>
                            );
                          })}
                        </div>
                        {invalidValues.map(({ definition, savedValue }) => (
                          <span key={definition.id} className={styles.fieldError}>
                            مقدار پیش‌نویس «{savedValue}» دیگر مجاز نیست؛ برای جایگزینی، گزینه‌ای انتخاب کنید.
                          </span>
                        ))}
                      </div>
                      <div className={styles.vcHeadActions}>
                        <button
                          type="button"
                          className={styles.vdelBtn}
                          aria-label={`حذف تنوع ${n}`}
                          disabled={busy}
                          onClick={() => onRemoveVariant(variant.id)}
                        >
                          <Trash2Icon size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </header>

                    {rowError ? <p className={styles.fieldError} style={{ padding: "6px 12px 0" }}>{rowError}</p> : null}
                    {staleAttributeIssues.length > 0 ? (
                      <div className={styles.vcStale} role="alert">
                        <strong>این مقدارهای قدیمی تا انتخاب یا حذف صریح، در پیش‌نویس حفظ می‌شوند.</strong>
                        {staleAttributeIssues.map((entry) => {
                          const targetKey = JSON.stringify([String(variant.id), entry.source, entry.sourceKey]);
                          const existingDefinition = (definitions ?? []).find(
                            (definition) => definition.id === entry.definitionId,
                          );
                          return (
                            <div key={`${entry.source}-${entry.sourceKey}-${entry.reason}`} className={styles.vcStaleRow}>
                              <p>
                                {existingDefinition?.isActive === false ? "غیرفعال" : "حذف‌شده/قدیمی"} · {entry.previousName}: «{entry.value}»
                              </p>
                              {activeDefinitions.length > 0 ? (
                                <label className={styles.field} style={{ marginBottom: 0 }}>
                                  <span className={styles.fieldLabel}>جایگزینی با ویژگی فعال</span>
                                  <select
                                    className={styles.input}
                                    aria-label="جایگزینی با ویژگی فعال"
                                    value={replacementTargets[targetKey] ?? ""}
                                    onChange={(event) =>
                                      setReplacementTargets((current) => ({
                                        ...current,
                                        [targetKey]: event.target.value,
                                      }))
                                    }
                                  >
                                    <option value="">انتخاب کنید</option>
                                    {activeDefinitions.map((definition) => (
                                      <option key={definition.id} value={definition.id}>
                                        {definition.name}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              ) : (
                                <p>ابتدا یک ویژگی فعال بسازید یا دوباره فعال کنید.</p>
                              )}
                              <div style={{ display: "flex", gap: 4 }}>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnSm}`}
                                  disabled={!replacementTargets[targetKey]}
                                  onClick={() => onRepair(entry, "replace")}
                                >
                                  تطبیق
                                </button>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnGhost} ${styles.btnSm}`}
                                  onClick={() => onRepair(entry, "remove")}
                                >
                                  حذف مقدار
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className={styles.vcGrid}>
                      <label className={styles.vcField}>
                        <span className={styles.vcLabel}>کد کالا</span>
                        <input
                          className={`${styles.input} ${styles.ltr}`}
                          dir="ltr"
                          value={variant.sku}
                          maxLength={100}
                          autoComplete="off"
                          aria-label={`کد کالای تنوع ${n}`}
                          aria-invalid={fieldErrors.has(`${variantPrefix}.sku`) || undefined}
                          onChange={(event) => onSetVariant(variant.id, { sku: event.target.value })}
                        />
                        {fieldErrors.get(`${variantPrefix}.sku`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.sku`)}</span>
                        ) : null}
                      </label>

                      <div className={styles.vcField}>
                        <div className={styles.vcBarcodeTop}>
                          <span className={styles.vcLabel}>بارکد تنوع</span>
                          <button
                            type="button"
                            className={styles.vcScanBtn}
                            disabled={busy}
                            aria-label={`اسکن بارکد تنوع ${n}`}
                            onClick={() =>
                              onOpenScanner({
                                kind: "variant",
                                id: String(variant.id),
                                label: `تنوع ${n}`,
                              })
                            }
                          >
                            <ScanBarcodeIcon size={12} aria-hidden="true" />
                            اسکن
                          </button>
                        </div>
                        <input
                          className={`${styles.input} ${styles.ltr}`}
                          dir="ltr"
                          value={variant.barcode}
                          disabled={variant.autoBarcode}
                          maxLength={256}
                          autoComplete="off"
                          placeholder={variant.autoBarcode ? "خودکار" : "اسکن یا ورود بارکد"}
                          aria-label={`بارکد تنوع ${n}`}
                          aria-invalid={fieldErrors.has(`${variantPrefix}.barcode`) || undefined}
                          onChange={(event) => onSetVariant(variant.id, { barcode: event.target.value })}
                        />
                        {fieldErrors.get(`${variantPrefix}.barcode`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.barcode`)}</span>
                        ) : null}
                        <label className={styles.vauto}>
                          <input
                            type="checkbox"
                            checked={variant.autoBarcode}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              onSetVariant(variant.id, {
                                autoBarcode: checked,
                                barcode: checked ? generatedBarcodeForVariant() : variant.barcode,
                              });
                            }}
                          />
                          خودکار
                        </label>
                      </div>

                      <label className={styles.vcField}>
                        <span className={styles.vcLabel}>قیمت فروش ({moneyUnitLabel})</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          value={variant.sellPrice}
                          allowNegative={false}
                          placeholder={form.sellPrice || "پیش‌فرض"}
                          aria-label={`قیمت فروش تنوع ${n}`}
                          aria-invalid={fieldErrors.has(`${variantPrefix}.sellPrice`) || undefined}
                          onChange={(event) => onSetVariant(variant.id, { sellPrice: event.target.value })}
                        />
                        {fieldErrors.get(`${variantPrefix}.sellPrice`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.sellPrice`)}</span>
                        ) : null}
                      </label>

                      <label className={styles.vcField}>
                        <span className={styles.vcLabel}>قیمت خرید ({moneyUnitLabel})</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          value={variant.purchasePrice}
                          allowNegative={false}
                          placeholder={form.purchasePrice || "پیش‌فرض"}
                          aria-label={`قیمت خرید تنوع ${n}`}
                          aria-invalid={fieldErrors.has(`${variantPrefix}.purchasePrice`) || undefined}
                          onChange={(event) => onSetVariant(variant.id, { purchasePrice: event.target.value })}
                        />
                        {fieldErrors.get(`${variantPrefix}.purchasePrice`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.purchasePrice`)}</span>
                        ) : null}
                      </label>

                      <label className={styles.vcField}>
                        <span className={styles.vcLabel}>موجودی اولیه</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          inputMode="decimal"
                          allowDecimal
                          allowNegative={false}
                          value={variant.quantity}
                          placeholder={form.quantity || "پیش‌فرض"}
                          aria-label={`موجودی تنوع ${n}`}
                          aria-invalid={fieldErrors.has(`${variantPrefix}.quantity`) || undefined}
                          onChange={(event) => onSetVariant(variant.id, { quantity: event.target.value })}
                        />
                        {fieldErrors.get(`${variantPrefix}.quantity`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.quantity`)}</span>
                        ) : null}
                      </label>

                      <div className={`${styles.vcField} ${styles.vcSum}`}>
                        <span className={styles.vcLabel}>ارزش موجودی</span>
                        <strong className={`${styles.vcSumVal} ${styles.num}`}>
                          {stockValue !== null ? `${formatFaNumber(stockValue)} ${moneyUnitLabel}` : "—"}
                        </strong>
                      </div>

                      <div className={`${styles.vcField} ${styles.vcImageField}`}>
                        <MediaImageField
                          label={`تصویر تنوع ${n} (اختیاری)`}
                          value={variant.imageMediaId}
                          onChange={(mediaId) => onSetVariant(variant.id, { imageMediaId: mediaId })}
                          disabled={busy}
                          allowEdit
                        />
                        {fieldErrors.get(`${variantPrefix}.imageMediaId`) ? (
                          <span className={styles.fieldError}>{fieldErrors.get(`${variantPrefix}.imageMediaId`)}</span>
                        ) : null}
                      </div>
                    </div>

                    <footer className={`${styles.vcFoot} ${loss ? styles.vcFootLoss : ""}`}>
                      <span>
                        {loss ? <AlertTriangleIcon size={13} aria-hidden="true" /> : <InfoIcon size={13} aria-hidden="true" />}
                        {profit !== null
                          ? `${loss ? "زیان هر واحد" : "سود هر واحد"}: ${formatFaNumber(profit)} ${moneyUnitLabel}`
                          : "قیمت فروش و خرید را کامل کنید"}
                      </span>
                    </footer>
                  </article>
                );
              })}
            </div>
          </>
        ) : (
          <div className={styles.vempty}>
            <span className={styles.vemptyIco} aria-hidden="true">
              <Layers3Icon size={24} />
            </span>
            <strong>هنوز تنوعی نساخته‌اید</strong>
            <p>
              اگر این محصول رنگ، سایز یا مدل‌های جداگانه دارد، از ماتریس پایین همهٔ ترکیب‌ها را یک‌جا بسازید یا «افزودن تنوع» را بزنید. هر تنوع قیمت فروش، قیمت خرید، موجودی، کد کالا، بارکد و تصویر مستقل خودش را می‌گیرد؛ اگر ساده است همین‌جا رهایش کنید.
            </p>
            <div className={styles.vemptyActions}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSm}`}
                disabled={activeDefinitions.length === 0}
                onClick={() => onMatrixOpenChange(true)}
              >
                ساخت با ماتریس
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnGhost} ${styles.btnSm}`}
                disabled={busy || activeDefinitions.length === 0}
                onClick={onAddVariant}
              >
                افزودن تنوع دستی
              </button>
            </div>
          </div>
        )}

        <div className={styles.vfoot}>
          <div className={styles.vfootInfo}>
            {showEmptyDefinitions ? (
              <p className={styles.vfootItem}>
                {supportsVariants ? (
                  <>
                    ویژگی فعالی تعریف نشده است. ابتدا در{" "}
                    <Link href={accountingProductsHref("attributes")} className={styles.link}>
                      ویژگی محصول
                    </Link>{" "}
                    یک ویژگی مثل رنگ یا سایز بسازید.
                  </>
                ) : (
                  "تنوع‌های ویژگی‌محور برای فضای کار کالاهای خرده‌فروشی تعریف شده‌اند و برای این نوع کسب‌وکار در دسترس نیستند؛ می‌توانید محصول ساده ثبت کنید."
                )}
              </p>
            ) : (
              <>
                <div className={styles.vfootItem}>
                  <span>
                    تنوع‌ها: <span className={styles.num}>{formatFaNumber(summary.total)}</span>
                  </span>
                  <span>
                    مجموع موجودی: <span className={styles.num}>{formatFaNumber(summary.totalStock, 3)} {unit}</span>
                  </span>
                </div>
                {summary.notes.length ? (
                  <div className={`${styles.vfootItem} ${styles.vfootAlert}`}>
                    <AlertTriangleIcon size={13} aria-hidden="true" />
                    <span>{summary.notes.join(" ")}</span>
                  </div>
                ) : summary.total > 0 ? (
                  <div className={styles.vfootItem}>
                    <CheckIcon size={12} aria-hidden="true" />
                    <span>آماده است؛ قیمت یا موجودی خالی یعنی مقدار پیش‌فرض همین صفحه.</span>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </section>

      {activeDefinitions.length === 0 && form.variants.length > 0 ? (
        <div className={styles.vcStale} role="alert" style={{ marginTop: 12 }}>
          همهٔ ویژگی‌های قبلی غیرفعال یا حذف شده‌اند. مقدارهای پیش‌نویس نگه داشته شده‌اند؛ برای فعال‌سازی یا افزودن تعریف به{" "}
          <Link href={accountingProductsHref("attributes")} className={styles.link}>
            مدیریت ویژگی‌ها
          </Link>{" "}
          بروید و سپس این فرم را تازه‌سازی کنید.
        </div>
      ) : null}

      {activeDefinitions.length > 0 ? (
        <VariantMatrixBuilder
          definitions={activeDefinitions}
          existing={form.variants.map((variant) => ({ values: variant.values }))}
          maxTotal={MAX_VARIANTS}
          disabled={busy}
          onGenerate={onGenerateMatrix}
          open={matrixOpen}
          onOpenChange={onMatrixOpenChange}
        />
      ) : null}
    </div>
  );
}

function generatedBarcodeForVariant(): string {
  // Same EAN-13 minting rule as the product barcode (unique per branch).
  const values = new Uint32Array(2);
  if (typeof crypto !== "undefined" && "getRandomValues" in crypto) {
    crypto.getRandomValues(values);
  } else {
    values[0] = Math.floor(Math.random() * 0xffffffff);
    values[1] = Date.now();
  }
  const payload = ((BigInt(values[0]) * 100000n + BigInt(values[1] % 100000)) % 100_000_000_000n)
    .toString()
    .padStart(11, "0");
  return internalBarcodeForPayload(payload);
}
