"use client";

import Decimal from "decimal.js";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { useMoney } from "@/components/money/money-context";
import { expectedMaterialCost, productionUnitCost } from "@/lib/production";
import { quantityText, rialText } from "@/lib/inventory-exact";
import { FactoryIcon } from "lucide-react";
import { api, ErrorBox, Field } from "../ui";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import type { InventoryItem, Runner } from "./inventory-manager";
import { LoadingSkeleton } from "../page-chrome";
import { InventoryEmpty, InventoryPanel } from "./v20/inventory-v20-ui";

/**
 * Scale a per-batch value by the batch count with Decimal, not float.
 *
 * `Number("2.1") * 3` is `6.300000000000001` — sixteen decimals the API's
 * `positiveQuantityText` validator (nine-decimal cap) rejects with
 * `quantity_precision_exceeded`, which would fail the ordinary «انتخاب فرمول →
 * ثبت تولید» flow for any fractional yield or batch count. Rounding to nine
 * places here matches how the server scales the very same numbers.
 */
function scaleByBatches(perBatch: string, batches: string): string {
  try {
    const count = new Decimal(batches || "0");
    if (!count.isFinite() || count.lte(0)) return "";
    return new Decimal(perBatch || "0")
      .times(count)
      .toDecimalPlaces(9, Decimal.ROUND_HALF_UP)
      .toFixed();
  } catch {
    // A partially-typed value like "." or "-" is not yet a number; leave the
    // prefilled yield alone rather than throwing during keystrokes.
    return "";
  }
}



interface FormulaInputRow {
  inventoryItemId: string;
  itemName: string;
  unit: string;
  quantity: string;
  avgCost: string;
}

interface Formula {
  id: string;
  name: string;
  outputInventoryItemId: string;
  outputItemName: string;
  outputUnit: string;
  outputQuantity: string;
  conversionCostRial: string;
  notes: string | null;
  isActive: boolean;
  inputs: FormulaInputRow[];
}

interface Run {
  id: string;
  formulaName: string;
  outputItemName: string;
  outputUnit: string;
  batches: string;
  expectedQuantity: string;
  outputQuantity: string;
  materialCostRial: string;
  conversionCostRial: string;
  totalCostRial: string;
  unitCostRial: string;
  note: string | null;
  producedAt: string;
  producedByName: string | null;
  isReversal: boolean;
  reversedByRunId: string | null;
}

/**
 * تولید — the step between raw materials and the menu.
 *
 * A formula says what one batch consumes and how much it yields; a run records
 * an actual batch and moves the stock and the ledger. The produced item is an
 * ordinary inventory item, so once a batch is recorded its cost shows up in
 * «اقلام انبار», in the serving recipe on the «دستورالعمل مصرف» tab, and in the
 * menu item's suggested price, with nothing further to configure.
 */
export function ProductionSection({
  items,
  busy,
  run,
  canAdjust = true,
}: {
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
}) {
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [runOpen, setRunOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadError("");
    const [formulaResult, runResult] = await Promise.allSettled([
      api<{ formulas: Formula[] }>("/api/inventory/production/formulas"),
      api<{ runs: Run[] }>("/api/inventory/production/runs"),
    ]);
    let failed = false;
    if (formulaResult.status === "fulfilled" && formulaResult.value.ok) {
      setFormulas(formulaResult.value.data.formulas);
    } else {
      failed = true;
    }
    if (runResult.status === "fulfilled" && runResult.value.ok) {
      setRuns(runResult.value.data.runs);
    } else {
      failed = true;
    }
    if (failed) {
      setLoadError("دریافت فرمول‌ها یا سابقهٔ تولید ناموفق بود؛ دوباره تلاش کنید.");
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // The shared runner reloads the inventory overview; production has its own
  // two lists, so wrap it to refresh those on the same success.
  const runAndReload: Runner = useCallback(
    async (fn, onError) => {
      const ok = await run(fn, onError);
      if (ok) load();
      return ok;
    },
    [run, load],
  );

  if (!loaded) {
    return (
      <div className="space-y-5">
        <LoadingSkeleton rows={5} />
        <LoadingSkeleton rows={4} />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      {loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3" role="alert">
          <p className="text-sm text-destructive">{loadError}</p>
          <V18Button type="button" size="sm" onClick={() => void load()}>
            تلاش دوباره
          </V18Button>
        </div>
      ) : null}
      <FormulaCard items={items} formulas={formulas} busy={busy} run={runAndReload} canAdjust={canAdjust} />
      <RunCard
        formulas={formulas}
        runs={runs}
        busy={busy}
        run={runAndReload}
        canAdjust={canAdjust}
        onNew={() => setRunOpen(true)}
      />
      <V18SlideOver
        open={runOpen}
        onClose={() => setRunOpen(false)}
        title="ثبت تولید"
        eyebrow="اقلام و عملیات"
        description="مواد از انبار کم و قلم ساخته‌شده اضافه می‌شود؛ بهای آن از مواد مصرفی و هزینهٔ تبدیل می‌آید."
        width="sm"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <V18Button onClick={() => setRunOpen(false)}>انصراف</V18Button>
            <V18Button
              type="submit"
              form="production-run-form"
              variant="primary"
              busy={busy}
              busyLabel="در حال ثبت…"
              disabled={!canAdjust}
            >
              ثبت تولید
            </V18Button>
          </div>
        }
      >
        {runOpen ? (
          <RunForm
            formulas={formulas}
            busy={busy}
            run={runAndReload}
            canAdjust={canAdjust}
            onDone={() => setRunOpen(false)}
          />
        ) : null}
      </V18SlideOver>
    </div>
  );
}

function FormulaCard({
  items,
  formulas,
  busy,
  run,
  canAdjust,
}: {
  items: InventoryItem[];
  formulas: Formula[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
}) {
  const money = useMoney();
  const [formulaId, setFormulaId] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState("");
  const [name, setName] = useState("");
  const [outputItemId, setOutputItemId] = useState("");
  const [outputQuantity, setOutputQuantity] = useState("");
  const [conversionCost, setConversionCost] = useState("");
  const [inputItemId, setInputItemId] = useState("");
  const [inputQuantity, setInputQuantity] = useState("");
  const [inputOpen, setInputOpen] = useState(false);

  // Editing the picked formula's own header (name / yield / conversion cost).
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editOutputQuantity, setEditOutputQuantity] = useState("");
  const [editConversionCost, setEditConversionCost] = useState("");

  const selected = formulas.find((f) => f.id === formulaId) ?? null;
  const activeItems = items.filter((i) => i.is_active);

  // Priced from each ingredient's running average cost, so the owner can see
  // what a slice costs before ever baking one. An estimate: a real run is
  // costed by the exact FIFO/weighted-average path instead.
  const estimate = useMemo(() => {
    if (!selected) return null;
    const material = expectedMaterialCost(
      selected.inputs.map((i) => ({
        inventoryItemId: i.inventoryItemId,
        quantity: quantityText(i.quantity),
      })),
      new Map(selected.inputs.map((i) => [i.inventoryItemId, i.avgCost])),
    );
    const total = rialText((BigInt(material) + BigInt(selected.conversionCostRial)).toString());
    return {
      material: Number(material),
      total: Number(total),
      unit: productionUnitCost(total, quantityText(selected.outputQuantity)),
    };
  }, [selected]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    setFormError("");
    if (!name.trim() || !outputItemId || !outputQuantity.trim()) {
      setFormError("نام فرمول، محصول و مقدار تولید را کامل کنید.");
      return;
    }
    let conversionCostRial = "0";
    if (conversionCost.trim()) {
      try {
        conversionCostRial = String(money.parse(conversionCost));
      } catch {
        setFormError("هزینهٔ تبدیل معتبر نیست.");
        return;
      }
    }
    let createdId = "";
    const ok = await run(async () => {
      const result = await api<{ ok: boolean; id?: string; error?: string }>(
        "/api/inventory/production/formulas",
        {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            outputInventoryItemId: outputItemId,
            outputQuantity: outputQuantity.trim(),
            conversionCostRial,
          }),
        },
      );
      if (result.ok && result.data.id) createdId = result.data.id;
      return result;
    }, setFormError);
    if (ok) {
      setName("");
      setOutputItemId("");
      setOutputQuantity("");
      setConversionCost("");
      setCreating(false);
      // Jump straight to the new formula so its (mandatory) materials can be
      // added without hunting for it again in the picker.
      if (createdId) setFormulaId(createdId);
    }
  }

  async function addInput(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    setFormError("");
    if (!selected || !inputItemId || !inputQuantity.trim()) {
      setFormError("قلم انبار و مقدار مصرف را کامل کنید.");
      return;
    }
    const ok = await run(
      () =>
        api(`/api/inventory/production/formulas/${selected.id}/inputs`, {
          method: "POST",
          body: JSON.stringify({ inventoryItemId: inputItemId, quantity: inputQuantity.trim() }),
        }),
      setFormError,
    );
    if (ok) {
      setInputItemId("");
      setInputQuantity("");
      setInputOpen(false);
    }
  }

  function startEditing() {
    if (!selected) return;
    setFormError("");
    setEditName(selected.name);
    setEditOutputQuantity(selected.outputQuantity);
    setEditConversionCost(String(money.toInput(Number(selected.conversionCostRial))));
    setEditing(true);
  }

  async function saveEdits(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    setFormError("");
    if (!selected || !editName.trim() || !editOutputQuantity.trim()) {
      setFormError("نام فرمول و مقدار تولید را کامل کنید.");
      return;
    }
    let conversionCostRial = "0";
    if (editConversionCost.trim()) {
      try {
        conversionCostRial = String(money.parse(editConversionCost));
      } catch {
        setFormError("هزینهٔ تبدیل معتبر نیست.");
        return;
      }
    }
    const ok = await run(
      () =>
        api(`/api/inventory/production/formulas/${selected.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: editName.trim(),
            outputQuantity: editOutputQuantity.trim(),
            conversionCostRial,
          }),
        }),
      setFormError,
    );
    if (ok) setEditing(false);
  }

  async function toggleActive() {
    if (!selected || !canAdjust) return;
    setFormError("");
    await run(
      () =>
        api(`/api/inventory/production/formulas/${selected.id}`, {
          method: "PATCH",
          body: JSON.stringify({ isActive: !selected.isActive }),
        }),
      setFormError,
    );
  }

  async function removeFormula() {
    if (!selected || !canAdjust) return;
    if (
      !window.confirm(
        `فرمول «${selected.name}» حذف شود؟ فرمولی که سابقهٔ تولید دارد به‌جای حذف، غیرفعال می‌شود.`,
      )
    )
      return;
    setFormError("");
    const ok = await run(
      () => api(`/api/inventory/production/formulas/${selected.id}`, { method: "DELETE" }),
      setFormError,
    );
    if (ok) {
      setFormulaId("");
      setEditing(false);
    }
  }

  return (
    <InventoryPanel
      eyebrow="تولید"
      title="فرمول‌های تولید"
      description="برای کالاهایی که خودتان می‌سازید: یک بار پخت چه موادی مصرف می‌کند و چند واحد محصول می‌دهد. محصول به‌دست‌آمده مثل هر قلم انبار دیگری موجودی و بهای تمام‌شده دارد."
      actions={
        <>
          {selected ? (
            <V18Button
              type="button"
              size="sm"
              disabled={busy || !canAdjust}
              onClick={() => {
                setFormError("");
                setInputOpen(true);
              }}
            >
              افزودن ماده
            </V18Button>
          ) : null}
          <V18Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy || !canAdjust}
            onClick={() => {
              setFormError("");
              setCreating(true);
            }}
          >
            فرمول جدید
          </V18Button>
        </>
      }
    >

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <Field label="فرمول">
            <SearchableSelect
              value={formulaId}
              onChange={(id) => {
                setFormulaId(id);
                setEditing(false);
                setInputOpen(false);
                setInputItemId("");
                setInputQuantity("");
              }}
              options={[
                { value: "", label: "فرمول را انتخاب کنید…" },
                ...formulas.map((f) => ({
                  value: f.id,
                  label: f.isActive ? f.name : `${f.name} (غیرفعال)`,
                  searchString: [f.name, f.outputItemName].join(" "),
                })),
              ]}
            />
          </Field>
        </div>
      </div>

      <V18SlideOver
        open={creating}
        onClose={() => setCreating(false)}
        eyebrow="تولید"
        title="فرمول جدید"
        description="یک بار پخت چه موادی مصرف می‌کند و چند واحد محصول می‌دهد."
        width="sm"
      >
        <form onSubmit={create} className="grid min-w-0 gap-3">
          <ErrorBox>{formError}</ErrorBox>
          <Field label="نام فرمول">
            <input
              className="v18-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="مثلاً تولید کیک شکلاتی"
              required
            />
          </Field>
          <Field label="محصول تولیدشده (قلم انبار)">
            <SearchableSelect
              value={outputItemId}
              onChange={setOutputItemId}
              options={[
                { value: "", label: "قلم انبار را انتخاب کنید…" },
                ...activeItems.map((i) => ({
                  value: i.id,
                  label: `${i.name} (${i.unit})`,
                  searchString: [i.name, i.sku, i.unit].filter(Boolean).join(" "),
                })),
              ]}
            />
          </Field>
          <Field label="مقدار تولید در هر بار پخت" hint="به واحد پایهٔ محصول، مثلاً ۸ برش">
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="decimal"
              value={outputQuantity}
              onChange={(e) => setOutputQuantity(e.target.value)}
              placeholder="مثلاً ۸"
              required
            />
          </Field>
          <Field label={`هزینهٔ تبدیل هر بار پخت (${money.unitLabel})`} hint="دستمزد و سربار؛ اختیاری">
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="numeric"
              value={conversionCost}
              onChange={(e) => setConversionCost(e.target.value)}
              placeholder="اختیاری"
            />
          </Field>
          <V18Button type="submit" variant="primary" className="w-full" disabled={busy || !canAdjust} busy={busy} busyLabel="در حال ثبت…">
            ثبت فرمول
          </V18Button>
        </form>
      </V18SlideOver>

      {selected ? (
        <>
          <div className="mb-3 flex flex-col gap-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 px-4 py-3 text-sm text-amber-950 dark:text-amber-200 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="break-words">
                {!selected.isActive ? (
                  <span className="me-1 rounded-full bg-amber-200/70 dark:bg-amber-500/25 px-2 py-0.5 text-[0.7rem] font-medium">
                    غیرفعال
                  </span>
                ) : null}
                هر بار پخت: {formatQuantity(selected.outputQuantity)} {selected.outputUnit} از «
                {selected.outputItemName}»
              </p>
              {estimate ? (
                <p className="mt-1 text-xs leading-5">
                  بهای تخمینی مواد: {money.format(estimate.material)} + هزینهٔ تبدیل:{" "}
                  {money.format(Number(selected.conversionCostRial))} ← هر {selected.outputUnit} حدود{" "}
                  {money.format(Math.round(Number(estimate.unit)))}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <V18Button type="button" size="sm" disabled={busy || !canAdjust} onClick={startEditing}>
                ویرایش فرمول
              </V18Button>
              <V18Button type="button" size="sm" disabled={busy || !canAdjust} onClick={toggleActive}>
                {selected.isActive ? "غیرفعال‌کردن" : "فعال‌کردن"}
              </V18Button>
              <V18Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={busy || !canAdjust}
                onClick={removeFormula}
              >
                حذف
              </V18Button>
            </div>
          </div>

          <V18SlideOver
            open={editing}
            onClose={() => setEditing(false)}
            eyebrow="تولید"
            title="ویرایش فرمول"
            description={selected.name}
            width="sm"
          >
            <form onSubmit={saveEdits} className="grid min-w-0 gap-3">
              <ErrorBox>{formError}</ErrorBox>
              <Field label="نام فرمول">
                <input
                  className="v18-input"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                />
              </Field>
              <Field label="مقدار تولید در هر بار پخت" hint={`به ${selected.outputUnit}`}>
                <PersianNumberInput
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  value={editOutputQuantity}
                  onChange={(e) => setEditOutputQuantity(e.target.value)}
                  required
                />
              </Field>
              <Field label={`هزینهٔ تبدیل هر بار پخت (${money.unitLabel})`} hint="دستمزد و سربار؛ اختیاری">
                <PersianNumberInput
                  className="v18-input"
                  dir="ltr"
                  inputMode="numeric"
                  value={editConversionCost}
                  onChange={(e) => setEditConversionCost(e.target.value)}
                  placeholder="اختیاری"
                />
              </Field>
              <V18Button type="submit" variant="primary" className="w-full" disabled={busy || !canAdjust} busy={busy} busyLabel="در حال ذخیره…">
                ذخیرهٔ تغییرات
              </V18Button>
            </form>
          </V18SlideOver>

          <ul className="mb-3 divide-y divide-border rounded-lg border border-border">
            {selected.inputs.map((line) => (
              <li
                key={line.inventoryItemId}
                className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="break-words">
                  {line.itemName} — {formatQuantity(line.quantity)} {line.unit}
                </span>
                <V18Button type="button"
                  disabled={busy || !canAdjust}
                  onClick={() => {
                    if (!canAdjust) return;
                    if (!window.confirm(`مادهٔ «${line.itemName}» از فرمول حذف شود؟`)) return;
                    setFormError("");
                    void run(
                      () =>
                        api(
                          `/api/inventory/production/formulas/${selected.id}/inputs?inventoryItemId=${line.inventoryItemId}`,
                          { method: "DELETE" },
                        ),
                      setFormError,
                    );
                  }}
                >
                  حذف
                </V18Button>
              </li>
            ))}
            {selected.inputs.length === 0 ? (
              <li className="px-3 py-2 text-xs text-muted-foreground">
                هنوز ماده‌ای ثبت نشده است. تا وقتی حداقل یک ماده ثبت نشود، امکان ثبت تولید نیست.
              </li>
            ) : null}
          </ul>

          <V18SlideOver
            open={inputOpen}
            onClose={() => setInputOpen(false)}
            eyebrow="تولید"
            title="افزودن ماده به فرمول"
            description={selected.name}
            width="sm"
          >
            <form onSubmit={addInput} className="grid min-w-0 gap-3">
              <ErrorBox>{formError}</ErrorBox>
              <Field label="قلم انبار">
                <SearchableSelect
                  value={inputItemId}
                  onChange={setInputItemId}
                  options={[
                    { value: "", label: "قلم انبار را انتخاب کنید…" },
                    ...activeItems.map((i) => ({
                      value: i.id,
                      label: `${i.name} (${i.unit})${i.is_produced ? " — ساخت داخلی" : ""}`,
                      searchString: [i.name, i.sku, i.unit].filter(Boolean).join(" "),
                    })),
                  ]}
                />
              </Field>
              <Field label="مقدار مصرف در هر بار پخت">
                <PersianNumberInput
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  value={inputQuantity}
                  onChange={(e) => setInputQuantity(e.target.value)}
                  placeholder="مثلاً ۵۰۰"
                  required
                />
              </Field>
              <V18Button type="submit" variant="primary" className="w-full" disabled={busy || !canAdjust} busy={busy} busyLabel="در حال ثبت…">
                ثبت ماده
              </V18Button>
            </form>
          </V18SlideOver>
        </>
      ) : null}
    </InventoryPanel>
  );
}

function RunCard({
  formulas,
  runs,
  busy,
  run,
  canAdjust,
  onNew,
}: {
  formulas: Formula[];
  runs: Run[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  onNew: () => void;
}) {
  return (
    <InventoryPanel
      eyebrow="اقلام و عملیات"
      title="تولید"
      description="سفارش‌های تولید؛ بهای قلم ساخته‌شده از مواد مصرفی و هزینهٔ تبدیل می‌آید."
      actions={
        <V18Button
          size="sm"
          variant="primary"
          icon={FactoryIcon}
          onClick={onNew}
          disabled={!canAdjust || formulas.filter((f) => f.isActive && f.inputs.length > 0).length === 0}
        >
          ثبت تولید
        </V18Button>
      }
      flush
    >
      <ul className="divide-y divide-border/80">
        {runs.map((item) => (
          <RunRow key={item.id} item={item} busy={busy} run={run} canAdjust={canAdjust} />
        ))}
        {runs.length === 0 ? (
          <InventoryEmpty title="هنوز تولیدی ثبت نشده است">
            از فرمول‌های فعال یک سفارش تولید بسازید.
          </InventoryEmpty>
        ) : null}
      </ul>
    </InventoryPanel>
  );
}

function RunForm({
  formulas,
  busy,
  run,
  canAdjust,
  onDone,
}: {
  formulas: Formula[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  onDone: () => void;
}) {
  const money = useMoney();
  const [formulaId, setFormulaId] = useState("");
  const [batches, setBatches] = useState("1");
  const [outputQuantity, setOutputQuantity] = useState("");
  const [conversionCost, setConversionCost] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const selected = formulas.find((f) => f.id === formulaId) ?? null;

  function prefillFrom(formula: Formula, count: string) {
    setOutputQuantity(scaleByBatches(formula.outputQuantity, count));
    const scaledConversion = scaleByBatches(formula.conversionCostRial, count);
    if (scaledConversion) {
      setConversionCost(String(money.toInput(Math.round(Number(scaledConversion)))));
    }
  }

  function pickFormula(id: string) {
    setFormulaId(id);
    const formula = formulas.find((f) => f.id === id);
    if (!formula) return;
    prefillFrom(formula, batches.trim() || "1");
  }

  function changeBatches(value: string) {
    setBatches(value);
    const count = Number(value);
    if (!selected || !Number.isFinite(count) || count <= 0) return;
    prefillFrom(selected, value);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    setError("");
    if (!formulaId || !batches.trim()) {
      setError("فرمول و تعداد بار پخت را مشخص کنید.");
      return;
    }
    let conversionCostRial: string | null = null;
    if (conversionCost.trim()) {
      try {
        conversionCostRial = String(money.parse(conversionCost));
      } catch {
        setError("هزینهٔ تبدیل معتبر نیست.");
        return;
      }
    }
    const ok = await run(
      () =>
        api("/api/inventory/production/runs", {
          method: "POST",
          body: JSON.stringify({
            formulaId,
            batches: batches.trim(),
            outputQuantity: outputQuantity.trim() || null,
            conversionCostRial,
            note: note.trim() || null,
          }),
        }),
      setError,
    );
    if (ok) onDone();
  }

  return (
    <form id="production-run-form" onSubmit={submit} className="space-y-3">
      <ErrorBox>{error}</ErrorBox>
      <Field label="فرمول">
        <SearchableSelect
          value={formulaId}
          onChange={pickFormula}
          options={[
            { value: "", label: "فرمول را انتخاب کنید…" },
            ...formulas
              .filter((f) => f.isActive && f.inputs.length > 0)
              .map((f) => ({
                value: f.id,
                label: f.name,
                searchString: [f.name, f.outputItemName].join(" "),
              })),
          ]}
        />
      </Field>
      <Field label="تعداد بار پخت">
        <PersianNumberInput
          className="v18-input"
          dir="ltr"
          inputMode="decimal"
          value={batches}
          onChange={(e) => changeBatches(e.target.value)}
          required
        />
      </Field>
      <Field
        label="مقدار واقعی تولیدشده"
        hint={selected ? `به ${selected.outputUnit}` : "ابتدا فرمول را انتخاب کنید"}
      >
        <PersianNumberInput
          className="v18-input"
          dir="ltr"
          inputMode="decimal"
          value={outputQuantity}
          onChange={(e) => setOutputQuantity(e.target.value)}
          placeholder="مطابق فرمول"
        />
      </Field>
      <Field label={`هزینهٔ تبدیل (${money.unitLabel})`} hint="دستمزد و سربار این بار پخت">
        <PersianNumberInput
          className="v18-input"
          dir="ltr"
          inputMode="numeric"
          value={conversionCost}
          onChange={(e) => setConversionCost(e.target.value)}
          placeholder="اختیاری"
        />
      </Field>
      <Field label="توضیح">
        <input
          className="v18-input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="اختیاری"
        />
      </Field>
    </form>
  );
}

function RunRow({
  item,
  busy,
  run,
  canAdjust,
}: {
  item: Run;
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
}) {
  const money = useMoney();
  const [error, setError] = useState("");
  const shortfall = Number(item.expectedQuantity) - Number(item.outputQuantity);

  return (
    <li className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 break-words">
        <p className={item.isReversal ? "text-muted-foreground line-through" : ""}>
          {item.formulaName} — {formatQuantity(item.outputQuantity)} {item.outputUnit} «
          {item.outputItemName}»
        </p>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {toPersianDigits(formatJalali(item.producedAt, { withMonthName: true }))}
          {" · "}
          مواد {money.format(Number(item.materialCostRial))} + تبدیل{" "}
          {money.format(Number(item.conversionCostRial))} ← هر {item.outputUnit}{" "}
          {money.format(Math.round(Number(item.unitCostRial)))}
          {!item.isReversal && shortfall > 0
            ? ` · ${formatQuantity(shortfall)} ${item.outputUnit} کمتر از فرمول`
            : ""}
          {item.producedByName ? ` · ${item.producedByName}` : ""}
        </p>
        {item.note ? <p className="mt-0.5 text-xs text-muted-foreground">{item.note}</p> : null}
        {error ? (
          <p className="mt-1 text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {item.isReversal ? (
        <span className="shrink-0 text-xs text-muted-foreground">سند برگشت</span>
      ) : item.reversedByRunId ? (
        <span className="shrink-0 text-xs text-muted-foreground">برگشت خورده</span>
      ) : (
        <V18Button type="button"
          disabled={busy || !canAdjust}
          onClick={() => {
            if (!canAdjust) return;
            if (
              !window.confirm(
                `تولید «${item.formulaName}» برگشت بخورد؟ مواد به انبار بازمی‌گردد و محصول از موجودی کم می‌شود.`,
              )
            )
              return;
            setError("");
            void run(
              () =>
                api(`/api/inventory/production/runs/${item.id}/reverse`, {
                  method: "POST",
                  body: JSON.stringify({}),
                }),
              setError,
            );
          }}
        >
          برگشت
        </V18Button>
      )}
    </li>
  );
}
