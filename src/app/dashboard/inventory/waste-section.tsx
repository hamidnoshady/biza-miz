"use client";

/**
 * «ضایعات» — the V20 waste register.
 *
 * Waste leaves stock without a sale. «ثبت ضایعات» opens the approved drawer;
 * the register below is the branch's recorded waste, valued at the moment it
 * was posted. The offline queue still receives a submission when the local
 * server connection drops.
 */
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useCallback, useEffect, useState } from "react";
import { PlusIcon } from "lucide-react";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { compareUnsignedDecimalText, validateQuantityText } from "@/lib/numeric-validation";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import { api, Field } from "../ui";
import { apiOrQueue } from "../offline-queue";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import type { InventoryItem, Runner } from "./inventory-manager";
import { LoadingSkeleton } from "../page-chrome";
import {
  InventoryEmpty,
  InventoryPanel,
  InventoryStat,
} from "./v20/inventory-v20-ui";

interface WasteEntry {
  id: string;
  inventory_item_id: string;
  inventory_item_name: string;
  unit: string;
  quantity: string | number;
  total_cost: string;
  waste_reason: string;
  note: string | null;
  occurred_at: string;
}

export function buildWasteRequestBody(inventoryItemId: string, quantity: string, reason: string, note: string) {
  return { inventoryItemId, quantity, reason, note };
}

const REASON_LABELS: Record<string, string> = {
  spoilage: "فساد",
  prep_error: "خطای آماده‌سازی",
  customer_return: "برگشت از مشتری",
  staff_meal: "غذای کارکنان",
  other: "سایر",
};

export function WasteSection({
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
  const [entries, setEntries] = useState<WasteEntry[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [queuedNotice, setQueuedNotice] = useState(false);

  const loadEntries = useCallback(() => {
    setLoadFailed(false);
    void api<{ entries: WasteEntry[] }>("/api/inventory/waste")
      .then(({ ok, data }) => {
        if (!ok) throw new Error("waste_history_failed");
        setEntries(data.entries);
        setQueuedNotice(false);
      })
      .catch(() => {
        setEntries([]);
        setLoadFailed(true);
      });
  }, []);
  useEffect(loadEntries, [loadEntries]);

  const total = (entries ?? []).reduce((sum, entry) => sum + Number(entry.total_cost), 0);

  return (
    <>
      <InventoryPanel
        eyebrow="اقلام و عملیات"
        title="ضایعات"
        description="خروج غیرفروش موجودی با دلیل، مقدار و ارزش."
        actions={
          <V18Button
            size="sm"
            variant="primary"
            icon={PlusIcon}
            onClick={() => setCreating(true)}
            disabled={!canAdjust}
          >
            ثبت ضایعات
          </V18Button>
        }
        flush
      >
        <div className="p-4">
          <div className="statGrid !mb-3">
            <InventoryStat
              label="ضایعات این دوره"
              value={money.formatText(String(Math.round(total)))}
              hint={`${toPersianDigits(entries?.length ?? 0)} ثبت`}
            />
          </div>
        </div>
        {queuedNotice ? (
          <p
            role="status"
            className="mx-4 mb-3 rounded-lg border border-amber-500/25 bg-amber-50 px-3 py-2 text-xs leading-6 text-amber-800 dark:border-amber-500/60 dark:bg-amber-500/15 dark:text-amber-300"
          >
            اتصال به سرور محلی قطع است — این ضایعات ذخیره شد و پس از اتصال مجدد ارسال می‌شود.
          </p>
        ) : null}
        {entries === null ? (
          <div className="p-4 pt-0">
            <LoadingSkeleton rows={4} label="در حال بارگذاری ضایعات اخیر" />
          </div>
        ) : loadFailed ? (
          <div className="flex flex-col items-center gap-3 p-4 text-center" role="alert">
            <p className="text-sm text-destructive">سوابق ضایعات بارگذاری نشد. اتصال را بررسی و دوباره تلاش کنید.</p>
            <V18Button size="sm" onClick={loadEntries}>تلاش دوباره</V18Button>
          </div>
        ) : entries.length === 0 ? (
          <InventoryEmpty title="ضایعاتی ثبت نشده است">
            اولین ضایعات را با «ثبت ضایعات» وارد کنید.
          </InventoryEmpty>
        ) : (
          <ul className="divide-y divide-border/80">
            {entries.map((entry) => (
              <li key={entry.id} className="flex min-w-0 flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 break-words">
                  <span className="font-medium text-foreground">{entry.inventory_item_name}</span>
                  {" — "}
                  {formatQuantity(entry.quantity)} {entry.unit}
                  <span className="text-muted-foreground"> ({REASON_LABELS[entry.waste_reason] ?? entry.waste_reason})</span>
                  {entry.note ? <span className="mt-1 block text-xs text-muted-foreground">{entry.note}</span> : null}
                </span>
                <span className="flex shrink-0 items-center justify-between gap-3 text-xs text-muted-foreground sm:block sm:text-end">
                  <span className="font-medium tabular-nums text-foreground">{money.formatText(entry.total_cost)}</span>
                  <span className="sm:mt-1 sm:block">{formatJalali(entry.occurred_at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </InventoryPanel>

      <WasteDrawer
        open={creating}
        onClose={() => setCreating(false)}
        items={items}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
        onQueued={() => setQueuedNotice(true)}
        onDone={() => {
          setCreating(false);
          loadEntries();
        }}
      />
    </>
  );
}

function WasteDrawer({
  open,
  onClose,
  items,
  busy,
  run,
  canAdjust,
  onQueued,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  onQueued: () => void;
  onDone: () => void;
}) {
  const [inventoryItemId, setInventoryItemId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("spoilage");
  const [note, setNote] = useState("");
  const [quantityTouched, setQuantityTouched] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setInventoryItemId("");
    setQuantity("");
    setReason("spoilage");
    setNote("");
    setQuantityTouched(false);
    setError("");
  }, [open]);

  const activeItems = items.filter((i) => i.is_active);
  const selectedItem = activeItems.find((item) => item.id === inventoryItemId);
  const quantityValidation = validateQuantityText(quantity.trim());
  const validQuantity = quantityValidation.valid;
  const exceedsStock = Boolean(
    selectedItem &&
      validQuantity &&
      compareUnsignedDecimalText(quantity.trim(), String(selectedItem.stock)) > 0,
  );
  const quantityError = quantityTouched && !validQuantity ? quantityValidation.message : undefined;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    const qty = quantity.trim();
    setQuantityTouched(true);
    if (!inventoryItemId || !validateQuantityText(qty).valid) return;
    let wasQueued = false;
    const ok = await run(
      async () => {
        const { ok, queued, data } = await apiOrQueue<{ error?: string }>(
          "/api/inventory/waste",
          { method: "POST", body: buildWasteRequestBody(inventoryItemId, qty, reason, note) },
          {
            type: "inventory.waste.recorded",
            payload: { inventoryItemId, quantity: qty, reason, note: note || undefined },
            description: "ثبت ضایعات",
          },
        );
        wasQueued = queued;
        if (!ok && data.error) setError("ثبت ضایعات ناموفق بود؛ ورودی‌ها را بررسی کنید.");
        return { ok, data };
      },
      setError,
    );
    if (ok) {
      if (wasQueued) {
        onQueued();
        onClose();
      } else {
        onDone();
      }
    }
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title="ثبت ضایعات"
      eyebrow="اقلام و عملیات"
      description="ارزش ضایعات با بهای همان لحظهٔ موجودی محاسبه می‌شود."
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button
            type="submit"
            form="waste-form"
            variant="primary"
            busy={busy}
            busyLabel="در حال ثبت…"
            disabled={!canAdjust || activeItems.length === 0 || !inventoryItemId || !validQuantity}
          >
            ثبت ضایعات
          </V18Button>
        </div>
      }
    >
      <form id="waste-form" onSubmit={submit} className="space-y-3">
        <Field label="قلم انبار">
          <SearchableSelect
            value={inventoryItemId}
            onChange={setInventoryItemId}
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
        <Field label="مقدار">
          <PersianNumberInput
            className="v18-input"
            dir="ltr"
            inputMode="decimal"
            allowNegative={false}
            title="عدد بزرگ‌تر از صفر با حداکثر ۹ رقم اعشار"
            value={quantity}
            onChange={(e) => {
              setQuantity(e.target.value);
              setQuantityTouched(true);
            }}
            onBlur={() => setQuantityTouched(true)}
            aria-invalid={quantityError ? true : undefined}
            aria-describedby={quantityError ? "waste-quantity-error waste-stock-help" : "waste-stock-help"}
          />
          {quantityError ? (
            <span id="waste-quantity-error" className="text-xs font-medium text-destructive" role="alert">
              {quantityError}
            </span>
          ) : null}
          <span
            id="waste-stock-help"
            className={`text-xs ${exceedsStock ? "font-medium text-destructive" : "text-muted-foreground"}`}
            role={exceedsStock ? "alert" : undefined}
          >
            {selectedItem
              ? exceedsStock
                ? `این مقدار از موجودی فعلی (${formatQuantity(selectedItem.stock)} ${selectedItem.unit}) بیشتر است و موجودی را منفی می‌کند.`
                : `موجودی فعلی: ${formatQuantity(selectedItem.stock)} ${selectedItem.unit}`
              : "ابتدا قلم انبار را انتخاب کنید."}
          </span>
        </Field>
        <Field label="دلیل ضایعات">
          <SearchableSelect
            value={reason}
            onChange={setReason}
            options={Object.entries(REASON_LABELS).map(([key, label]) => ({ value: key, label }))}
          />
        </Field>
        <Field label="یادداشت">
          <input className="v18-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="اختیاری" />
        </Field>
        {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
      </form>
    </V18SlideOver>
  );
}
