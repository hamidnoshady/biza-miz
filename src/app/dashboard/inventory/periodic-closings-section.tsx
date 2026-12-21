"use client";

/**
 * سیستم ادواری — بستن دوره انبار (V20).
 *
 * Shown only to a business whose setup chose the periodic system. «بستن دوره»
 * opens the approved drawer: the period-end date and every item's counted
 * quantity. The server values the count under the locked method and posts
 * COGS = اول دوره + خرید − پایان دوره in one closing entry.
 */
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useCallback, useEffect, useState } from "react";
import { ClockIcon } from "lucide-react";
import { formatQuantity } from "@/lib/digits";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import { api, ErrorBox, Field } from "../ui";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { JalaliDatePicker } from "../jalali-date-picker";
import type { InventoryItem, Runner } from "./inventory-manager";
import { LoadingSkeleton } from "../page-chrome";
import { InventoryEmpty, InventoryPanel } from "./v20/inventory-v20-ui";

interface ClosingRow {
  id: string;
  periodEnd: string;
  method: string;
  beginningValueRial: string;
  purchasesValueRial: string;
  endingValueRial: string;
  cogsValueRial: string;
  note: string | null;
  createdAt: string;
}

const METHOD_LABELS: Record<string, string> = {
  fifo: "FIFO (ادواری)",
  lifo: "LIFO (ادواری)",
  weighted_average: "میانگین موزون",
};

export function PeriodicClosingsSection({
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
  const money = useMoney();
  const [closings, setClosings] = useState<ClosingRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);

  const loadClosings = useCallback(() => {
    setLoadError("");
    void api<{ closings: ClosingRow[] }>("/api/inventory/periodic-closings")
      .then(({ ok, data }) => {
        if (ok) setClosings(data.closings);
        else {
          setClosings([]);
          setLoadError("دریافت دوره‌های بسته‌شده ناموفق بود؛ دوباره تلاش کنید.");
        }
      })
      .catch(() => {
        setClosings([]);
        setLoadError("خطا در ارتباط؛ دوباره تلاش کنید.");
      });
  }, []);
  useEffect(loadClosings, [loadClosings]);

  return (
    <>
      <InventoryPanel
        eyebrow="سیستم ادواری"
        title="بستن دوره"
        description="در سیستم ادواری، بهای تمام‌شدهٔ فروش در پایان دوره محاسبه و سند آن ثبت می‌شود؛ ابزارهای بهای دقیق در این سیستم پنهان‌اند."
        actions={
          <V18Button
            size="sm"
            variant="primary"
            icon={ClockIcon}
            onClick={() => setCreating(true)}
            disabled={!canAdjust}
          >
            بستن دوره
          </V18Button>
        }
        flush
      >
        {loadError ? (
          <div className="flex flex-wrap items-center justify-between gap-2 p-3" role="alert">
            <p className="text-sm text-destructive">{loadError}</p>
            <V18Button size="sm" onClick={loadClosings}>
              تلاش دوباره
            </V18Button>
          </div>
        ) : closings === null ? (
          <div className="p-4">
            <LoadingSkeleton rows={3} label="در حال بارگذاری دوره‌ها" />
          </div>
        ) : closings.length === 0 ? (
          <InventoryEmpty title="هنوز دوره‌ای بسته نشده است">
            در سیستم ادواری، بهای تمام‌شده در همین بخش محاسبه می‌شود.
          </InventoryEmpty>
        ) : (
          <ul className="divide-y divide-border/80">
            {closings.map((closing) => (
              <li key={closing.id} className="min-w-0 space-y-1 px-4 py-3 text-sm">
                <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <span className="font-medium text-foreground">
                    پایان دوره: {formatJalali(closing.periodEnd)}
                    <span className="text-muted-foreground"> ({METHOD_LABELS[closing.method] ?? closing.method})</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatJalali(closing.createdAt)}</span>
                </div>
                <div className="text-xs leading-6 text-muted-foreground">
                  اول دوره: <span className="font-medium text-foreground">{money.formatText(closing.beginningValueRial)}</span>
                  {" — "}خرید طی دوره: <span className="font-medium text-foreground">{money.formatText(closing.purchasesValueRial)}</span>
                  {" — "}پایان دوره: <span className="font-medium text-foreground">{money.formatText(closing.endingValueRial)}</span>
                  {" — "}بهای تمام‌شده: <span className="font-medium text-foreground">{money.formatText(closing.cogsValueRial)}</span>
                </div>
                {closing.note ? <div className="text-xs text-muted-foreground">{closing.note}</div> : null}
              </li>
            ))}
          </ul>
        )}
      </InventoryPanel>

      <ClosingDrawer
        open={creating}
        onClose={() => setCreating(false)}
        items={items}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
        onDone={() => {
          setCreating(false);
          loadClosings();
        }}
      />
    </>
  );
}

function ClosingDrawer({
  open,
  onClose,
  items,
  busy,
  run,
  canAdjust,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  onDone: () => void;
}) {
  const [periodEnd, setPeriodEnd] = useState("");
  const [note, setNote] = useState("");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const activeItems = items.filter((i) => i.is_active);

  useEffect(() => {
    if (!open) return;
    setPeriodEnd("");
    setNote("");
    setCounts({});
    setError("");
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    setError("");
    if (!periodEnd) {
      setError("تاریخ پایان دوره را انتخاب کنید.");
      return;
    }
    const lines = activeItems.map((item) => ({
      inventoryItemId: item.id,
      countedQty: (counts[item.id] ?? "").trim() || "0",
    }));
    const ok = await run(
      () =>
        api("/api/inventory/periodic-closings", {
          method: "POST",
          body: JSON.stringify({ periodEnd, note: note.trim() || undefined, lines }),
        }),
      setError,
    );
    if (ok) onDone();
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title="بستن دوره انبار"
      eyebrow="سیستم ادواری"
      description="موجودی پایان دوره را بشمارید؛ بهای تمام‌شدهٔ دوره به صورت «اول دوره + خرید − پایان دوره» محاسبه می‌شود."
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button
            type="submit"
            form="periodic-closing-form"
            variant="primary"
            busy={busy}
            busyLabel="در حال ثبت…"
            disabled={!canAdjust || !periodEnd || activeItems.length === 0}
          >
            ثبت بستن دوره
          </V18Button>
        </div>
      }
    >
      <form id="periodic-closing-form" onSubmit={submit} className="space-y-3">
        <ErrorBox>{error}</ErrorBox>
        <Field label="تاریخ پایان دوره">
          <JalaliDatePicker value={periodEnd} onChange={setPeriodEnd} placeholder="انتخاب تاریخ" />
        </Field>
        <Field label="یادداشت">
          <input className="v18-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="اختیاری" />
        </Field>
        {activeItems.length === 0 ? (
          <InventoryEmpty title="هنوز قلمی در انبار تعریف نشده است" />
        ) : (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {activeItems.map((item) => (
              <Field key={item.id} label={`${item.name} (${item.unit})`}>
                <PersianNumberInput
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  value={counts[item.id] ?? ""}
                  onChange={(e) => setCounts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder="۰"
                />
              </Field>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {formatQuantity(activeItems.length)} قلم فعال؛ کالایی که موجود نیست را صفر بگذارید.
        </p>
      </form>
    </V18SlideOver>
  );
}
