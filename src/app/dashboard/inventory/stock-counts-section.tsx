"use client";

/**
 * «انبارگردانی» — the V20 count register and its two drawers.
 *
 * The register lists the counts; «شمارش جدید» opens the approved 500px
 * left-edge drawer with the scanner, the session tally and the note. A row
 * opens the count's own drawer, where an uncorrected count can be amended or
 * reversed. The counting rules are unchanged: a count *sets* the quantity, a
 * shortage and a surplus post separately, and a posted count is corrected by
 * reversal.
 */
import { LoadingSkeleton } from "@/app/dashboard/page-chrome";

import { PersianNumberInput } from "@/components/ui/persian-number-input";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import Decimal from "decimal.js";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { useMoney } from "@/components/money/money-context";
import { useInventorySearch } from "@/lib/inventory-search";
import { api, ErrorBox, Field } from "../ui";
import { CountScanField, type ScanMatch } from "./count-scan-field";
import { VisionCountPanel } from "./vision-count-panel";
import type { InventoryItem, Runner } from "./inventory-manager";
import { StatusBadge } from "../page-chrome";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import {
  InventoryEmpty,
  InventoryPanel,
  InventorySectionTitle,
  InventoryStat,
} from "./v20/inventory-v20-ui";

interface StockCount {
  id: string;
  note: string | null;
  counted_at: string;
  counted_by_name: string | null;
  line_count: string | number;
  shortage_value: string;
  surplus_value: string;
  reversed: boolean;
}

interface CountLine {
  id: string;
  inventoryItemId: string;
  itemName: string;
  unit: string;
  systemQty: string;
  countedQty: string;
  variance: string;
  unitCarryingCost: string;
  varianceValue: string;
}

interface CountDetail {
  id: string;
  note: string | null;
  countedAt: string;
  countedByName: string | null;
  reversed: boolean;
  lines: CountLine[];
}

function countError(code: string | undefined): string {
  const map: Record<string, string> = {
    no_items: "حداقل یک قلم را برای شمارش وارد کنید.",
    invalid_item: "یکی از اقلام انتخاب‌شده معتبر نیست.",
    invalid_quantity: "مقدار شمارش‌شده باید صفر یا یک عدد مثبت باشد.",
    quantity_precision_exceeded: "مقدار شمارش‌شده بیش از ۹ رقم اعشار دارد.",
    duplicate_item: "یک قلم دوبار در فهرست شمارش آمده است.",
    item_not_found: "یکی از اقلام در این شعبه پیدا نشد.",
    ledger_account_missing: "حساب مورد نیاز در دفتر حساب‌ها موجود نیست.",
    periodic_system_unsupported: "در سیستم ادواری، شمارش باید از «بستن دوره» انجام شود.",
    count_not_found: "این شمارش پیدا نشد.",
    count_not_reversible: "این شمارش قابل اصلاح نیست.",
    already_reversed: "این شمارش قبلاً اصلاح یا حذف شده است.",
    count_layer_settled:
      "بخشی از کسری این شمارش بعداً با خرید یا شمارش دیگری تسویه شده و قابل اصلاح نیست.",
    count_stock_consumed:
      "موجودی اضافهٔ این شمارش بعداً مصرف شده و قابل اصلاح نیست؛ یک شمارش جدید ثبت کنید.",
    stock_count_reversal_inconsistent:
      "اصلاح این شمارش با سوابق موجودی ناسازگار است.",
  };
  return map[code ?? ""] ?? "خطای غیرمنتظره. دوباره تلاش کنید.";
}

export function StockCountsSection({
  items,
  busy,
  run,
  canAdjust = true,
  locationName,
}: {
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
  /** The active branch's name — the register is the active branch's own. */
  locationName?: string | null;
}) {
  const money = useMoney();
  const [counts, setCounts] = useState<StockCount[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const loadCounts = useCallback(() => {
    setLoadError("");
    api<{ counts: StockCount[]; error?: string }>("/api/inventory/stock-counts")
      .then(({ ok, data }) => {
        if (ok) setCounts(data.counts);
        else setLoadError(countError(data.error));
      })
      .catch(() => setLoadError("دریافت سوابق شمارش ناموفق بود؛ دوباره تلاش کنید."));
  }, []);
  useEffect(loadCounts, [loadCounts]);

  const activeItems = useMemo(() => items.filter((i) => i.is_active), [items]);
  const detailReversed = counts?.find((count) => count.id === detailId)?.reversed ?? false;

  return (
    <>
      <InventoryPanel
        eyebrow="انبارگردانی"
        title="شمارش و اصلاح موجودی"
        description="شمارش مقدار را تعیین می‌کند؛ کسری و اضافه هر یک سند جدا دارند و با هم ته‌نشین نمی‌شوند."
        actions={
          <V18Button
            size="sm"
            variant="primary"
            icon={PlusIcon}
            onClick={() => setCreating(true)}
            disabled={!canAdjust}
          >
            شمارش جدید
          </V18Button>
        }
        flush
      >
        {loadError ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
            <p role="alert" className="text-sm text-destructive">
              {loadError}
            </p>
            <V18Button size="sm" onClick={loadCounts}>
              تلاش دوباره
            </V18Button>
          </div>
        ) : null}

        {counts === null ? (
          <div className="p-4">
            <LoadingSkeleton rows={3} label="در حال بارگذاری سوابق شمارش" />
          </div>
        ) : counts.length === 0 ? (
          <InventoryEmpty title="هنوز شمارشی ثبت نشده است">
            شمارش را از دکمهٔ «شمارش جدید» شروع کنید.
          </InventoryEmpty>
        ) : (
          <>
            <DataTable
              caption="سوابق انبارگردانی"
              className="hidden border-0 md:block"
              tableClassName="min-w-[720px]"
            >
              <DataTableHead>
                <Th>تاریخ</Th>
                <Th>انبار و ثبت‌کننده</Th>
                <Th numeric>اقلام</Th>
                <Th numeric>مغایرت</Th>
                <Th>وضعیت</Th>
              </DataTableHead>
              <DataTableBody>
                {counts.map((count) => (
                  <DataTableRow key={count.id} onClick={() => setDetailId(count.id)}>
                    <Td className="tabular-nums">{formatJalali(count.counted_at)}</Td>
                    <Td>
                      {locationName ?? "شعبهٔ فعال"}
                      <span className="cell-sub block text-xs text-muted-foreground">
                        {count.counted_by_name ?? "—"}
                        {count.note ? ` · ${count.note}` : ""}
                      </span>
                    </Td>
                    <Td numeric>{toPersianDigits(count.line_count)}</Td>
                    <Td numeric>
                      {Number(count.shortage_value) > 0
                        ? `کسری ${money.formatText(count.shortage_value)}`
                        : "بدون کسری"}
                      <span className="cell-sub block text-xs text-muted-foreground">
                        {Number(count.surplus_value) > 0
                          ? `اضافه ${money.formatText(count.surplus_value)}`
                          : "بدون اضافه"}
                      </span>
                    </Td>
                    <Td>
                      {count.reversed ? (
                        <StatusBadge tone="neutral">اصلاح‌شده</StatusBadge>
                      ) : (
                        <StatusBadge tone="positive">ثبت‌شده</StatusBadge>
                      )}
                    </Td>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>

            <div className="divide-y divide-border/80 md:hidden">
              {counts.map((count) => (
                <button
                  key={count.id}
                  type="button"
                  onClick={() => setDetailId(count.id)}
                  className="block w-full space-y-2 p-4 text-start"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold tabular-nums text-foreground">
                        {formatJalali(count.counted_at)}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {locationName ?? "شعبهٔ فعال"} · {toPersianDigits(count.line_count)} قلم
                      </p>
                    </div>
                    {count.reversed ? (
                      <StatusBadge tone="neutral">اصلاح‌شده</StatusBadge>
                    ) : (
                      <StatusBadge tone="positive">ثبت‌شده</StatusBadge>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">کسری</p>
                      <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                        {Number(count.shortage_value) > 0 ? money.formatText(count.shortage_value) : "—"}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">اضافه</p>
                      <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                        {Number(count.surplus_value) > 0 ? money.formatText(count.surplus_value) : "—"}
                      </p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </InventoryPanel>

      <NewCountDrawer
        open={creating}
        onClose={() => setCreating(false)}
        items={activeItems}
        busy={busy}
        run={run}
        onDone={() => {
          setCreating(false);
          loadCounts();
        }}
      />

      {detailId ? (
        <CountDetailDrawer
          countId={detailId}
          reversed={detailReversed}
          activeItems={activeItems}
          canAdjust={canAdjust}
          onClose={() => setDetailId(null)}
          onChanged={loadCounts}
        />
      ) : null}
    </>
  );
}

function NewCountDrawer({
  open,
  onClose,
  items,
  busy,
  run,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [countedQty, setCountedQty] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [scannedIds, setScannedIds] = useState<string[]>([]);
  const [cameraCountedIds, setCameraCountedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setNote("");
    setCountedQty({});
    setScannedIds([]);
    setCameraCountedIds(new Set());
    setSearchQuery("");
    setError("");
  }, [open]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const visibleItems = useInventorySearch(items, deferredSearchQuery);
  const renderedItems = visibleItems.slice(0, 200);
  const activeIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const isCountable = useCallback((id: string) => activeIds.has(id), [activeIds]);

  const handleScan = useCallback((match: ScanMatch, qty: number) => {
    setScannedIds((prev) =>
      prev.includes(match.inventoryItemId) ? prev : [match.inventoryItemId, ...prev],
    );
    setCountedQty((prev) => {
      const current = prev[match.inventoryItemId]?.trim();
      const base = current && Number.isFinite(Number(current)) ? new Decimal(current) : new Decimal(0);
      return { ...prev, [match.inventoryItemId]: base.plus(qty).toFixed() };
    });
  }, []);

  const handleVisionApply = useCallback(
    (inventoryItemId: string, qty: string, mode: "add" | "replace") => {
      const value = new Decimal(qty);
      setScannedIds((prev) =>
        prev.includes(inventoryItemId) ? prev : [inventoryItemId, ...prev],
      );
      setCameraCountedIds((prev) => new Set(prev).add(inventoryItemId));
      setCountedQty((prev) => {
        if (mode === "replace") return { ...prev, [inventoryItemId]: value.toFixed() };
        const current = prev[inventoryItemId]?.trim();
        const base =
          current && Number.isFinite(Number(current)) ? new Decimal(current) : new Decimal(0);
        return { ...prev, [inventoryItemId]: base.plus(value).toFixed() };
      });
    },
    [],
  );

  // Read straight from the state rendered in this pass. A ref synced in a
  // parent useEffect lagged one commit behind the child's read-back effect, so
  // the scanner showed the previous tally (and nothing on the first scan).
  const runningTotal = useCallback(
    (inventoryItemId: string) => countedQty[inventoryItemId],
    [countedQty],
  );

  const scannedItems = useMemo(
    () =>
      scannedIds
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is InventoryItem => Boolean(i)),
    [scannedIds, items],
  );
  const tallyLines = useMemo(
    () => items.filter((i) => countedQty[i.id]?.trim()).length,
    [items, countedQty],
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const lines = items
      .filter((i) => countedQty[i.id]?.trim())
      .map((i) => ({
        inventoryItemId: i.id,
        countedQty: countedQty[i.id].trim(),
      }));
    if (lines.length === 0) {
      setError("حداقل یک قلم را برای شمارش وارد کنید.");
      return;
    }
    const ok = await run(
      () =>
        api("/api/inventory/stock-counts", {
          method: "POST",
          body: JSON.stringify({ note, lines }),
        }),
      setError,
    );
    if (ok) onDone();
  }

  function bump(id: string, delta: 1 | -1) {
    setCountedQty((prev) => {
      const current = prev[id]?.trim();
      const base =
        current && Number.isFinite(Number(current)) ? new Decimal(current) : new Decimal(0);
      return {
        ...prev,
        [id]: (delta > 0 ? base.plus(1) : Decimal.max(base.minus(1), 0)).toFixed(),
      };
    });
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title="انبارگردانی جدید"
      eyebrow="انبارگردانی"
      description="شمارش، مقدار را «تعیین» می‌کند، نه اینکه اختلاف را اضافه کند؛ بهای واحد تغییر نمی‌کند."
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button
            type="submit"
            form="new-count-form"
            variant="primary"
            busy={busy}
            busyLabel="در حال ثبت…"
            disabled={tallyLines === 0}
          >
            ثبت شمارش
          </V18Button>
        </div>
      }
    >
      <form id="new-count-form" onSubmit={submit} className="space-y-3">
        <ErrorBox>{error}</ErrorBox>
        <CountScanField onScan={handleScan} isCountable={isCountable} runningTotal={runningTotal} />
        {scannedItems.length > 0 ? (
          <div className="rounded-lg border border-border">
            <div className="flex items-center justify-between px-3 py-2 text-xs font-medium">
              <span>شمارش‌شده در این نشست ({toPersianDigits(scannedItems.length)})</span>
              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => {
                  setScannedIds([]);
                  setCameraCountedIds(new Set());
                  setCountedQty((prev) => {
                    const next = { ...prev };
                    for (const id of scannedIds) delete next[id];
                    return next;
                  });
                }}
              >
                پاک کردن شمارش‌های این نشست
              </button>
            </div>
            <ul className="divide-y divide-border border-t border-border">
              {scannedItems.map((i) => (
                <li
                  key={i.id}
                  className="flex min-w-0 flex-col gap-2 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="min-w-0 break-words">
                    {i.name}{" "}
                    {cameraCountedIds.has(i.id) ? (
                      <StatusBadge tone="active">دوربین</StatusBadge>
                    ) : null}{" "}
                    <span className="text-xs text-muted-foreground">
                      (موجودی سیستم: {formatQuantity(i.stock)} {i.unit})
                    </span>
                  </span>
                  <div className="flex min-w-0 items-end gap-1.5">
                    <button
                      type="button"
                      className="flex min-h-[3.25rem] min-w-11 items-center justify-center rounded-lg border border-border px-3 text-base font-semibold text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
                      onClick={() => bump(i.id, -1)}
                      aria-label={`کم کردن یک واحد از شمارش ${i.name}`}
                    >
                      −
                    </button>
                    <label className="grid min-w-0 flex-1 gap-1 text-xs font-medium sm:w-36 sm:flex-none">
                      <span>مقدار شمارش‌شده</span>
                      <PersianNumberInput
                        className="v18-input"
                        dir="ltr"
                        inputMode="decimal"
                        allowNegative={false}
                        value={countedQty[i.id] ?? ""}
                        onChange={(e) =>
                          setCountedQty((prev) => ({ ...prev, [i.id]: e.target.value }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="flex min-h-[3.25rem] min-w-11 items-center justify-center rounded-lg border border-border px-3 text-base font-semibold text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
                      onClick={() => bump(i.id, 1)}
                      aria-label={`اضافه کردن یک واحد به شمارش ${i.name}`}
                    >
                      +
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <Field label="یادداشت شمارش">
          <input
            className="v18-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="اختیاری"
          />
        </Field>

        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            className="v18-input ps-9"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="جستجوی نام یا کد قلم…"
            aria-label="جستجوی اقلام برای شمارش"
          />
        </div>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {renderedItems.map((i) => (
            <li
              key={i.id}
              className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="min-w-0 break-words">
                {i.name}{" "}
                {countedQty[i.id]?.trim() ? (
                  <StatusBadge tone="active">
                    شمارش‌شده: {formatQuantity(countedQty[i.id])}
                  </StatusBadge>
                ) : null}{" "}
                <span className="text-xs text-muted-foreground">
                  (موجودی سیستم: {formatQuantity(i.stock)} {i.unit})
                </span>
              </span>
              <label className="grid w-full gap-1 text-xs font-medium sm:w-40">
                <span>مقدار شمارش‌شده</span>
                <PersianNumberInput
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  allowNegative={false}
                  value={countedQty[i.id] ?? ""}
                  onChange={(e) =>
                    setCountedQty((prev) => ({
                      ...prev,
                      [i.id]: e.target.value,
                    }))
                  }
                />
              </label>
            </li>
          ))}
        </ul>
        {visibleItems.length > renderedItems.length ? (
          <p className="text-xs text-muted-foreground">
            {toPersianDigits(String(visibleItems.length - renderedItems.length))} قلم دیگر پیدا شد؛ جستجو را دقیق‌تر کنید.
          </p>
        ) : null}
        {visibleItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {searchQuery.trim()
              ? "قلمی با این جستجو یافت نشد."
              : "قلم فعالی برای شمارش موجود نیست."}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {tallyLines > 0
            ? `${toPersianDigits(tallyLines)} قلم آمادهٔ ثبت است.`
            : "هنوز قلمی شمارش نشده است."}
        </p>
      </form>

      <InventorySectionTitle icon={PlusIcon}>شمارش تصویری</InventorySectionTitle>
      <VisionCountPanel items={items} run={run} onApply={handleVisionApply} />
    </V18SlideOver>
  );
}

function CountDetailDrawer({
  countId,
  reversed,
  activeItems,
  canAdjust = true,
  onClose,
  onChanged,
}: {
  countId: string;
  reversed: boolean;
  activeItems: InventoryItem[];
  canAdjust?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const money = useMoney();
  const [detail, setDetail] = useState<CountDetail | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [addQuery, setAddQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setDetail(null);
    setError("");
    api<{ count: CountDetail }>(`/api/inventory/stock-counts/${countId}`)
      .then(({ ok, status, data }) => {
        if (ok) {
          setDetail(data.count);
          setNote(data.count.note ?? "");
          setDraft(
            Object.fromEntries(
              data.count.lines.map((l) => [l.inventoryItemId, l.countedQty]),
            ),
          );
        } else {
          setError(
            status === 404 ? "این شمارش پیدا نشد." : "خطا در دریافت شمارش.",
          );
        }
      })
      .catch(() => setError("دریافت جزئیات شمارش ناموفق بود؛ دوباره تلاش کنید."));
  }, [countId]);

  const deferredAddQuery = useDeferredValue(addQuery);
  const searchResults = useInventorySearch(activeItems, deferredAddQuery);
  const addableItems = useMemo(
    () => searchResults.filter((i) => !(i.id in draft)),
    [searchResults, draft],
  );

  const draftLines = useMemo(
    () => detail?.lines.filter((l) => l.inventoryItemId in draft) ?? [],
    [detail, draft],
  );
  const addedItemIds = useMemo(
    () =>
      Object.keys(draft).filter(
        (id) => !detail?.lines.some((l) => l.inventoryItemId === id),
      ),
    [draft, detail],
  );
  const itemById = useMemo(
    () => new Map(activeItems.map((i) => [i.id, i])),
    [activeItems],
  );
  const isReversed = reversed || Boolean(detail?.reversed);
  const isReadOnly = isReversed || !canAdjust;

  async function save() {
    setBusy(true);
    setError("");
    const lines = Object.entries(draft)
      .filter(([, value]) => value.trim())
      .map(([inventoryItemId, countedQty]) => ({
        inventoryItemId,
        countedQty: countedQty.trim(),
      }));
    const { ok, data } = await api<{ error?: string }>(
      `/api/inventory/stock-counts/${countId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ note, lines }),
      },
    );
    setBusy(false);
    if (!ok) {
      setError(countError(data.error));
      return;
    }
    onChanged();
    onClose();
  }

  async function remove() {
    if (
      !window.confirm(
        "این شمارش به‌طور کامل حذف و اثر آن بر موجودی و حسابداری برگردانده شود؟",
      )
    )
      return;
    setBusy(true);
    setError("");
    const { ok, data } = await api<{ error?: string }>(
      `/api/inventory/stock-counts/${countId}`,
      { method: "DELETE" },
    );
    setBusy(false);
    if (!ok) {
      setError(countError(data.error));
      return;
    }
    onChanged();
    onClose();
  }

  function setQty(inventoryItemId: string, value: string) {
    setDraft((prev) => ({ ...prev, [inventoryItemId]: value }));
  }

  function dropLine(inventoryItemId: string) {
    setDraft((prev) => {
      const next = { ...prev };
      delete next[inventoryItemId];
      return next;
    });
  }

  return (
    <V18SlideOver
      open
      onClose={onClose}
      title={
        detail
          ? `جزئیات انبارگردانی — ${formatJalali(detail.countedAt)}`
          : "جزئیات انبارگردانی"
      }
      eyebrow={detail?.countedByName ?? undefined}
      description={
        detail ? `${toPersianDigits(detail.lines.length)} قلم شمارش‌شده` : undefined
      }
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>بستن</V18Button>
          <div className="flex flex-wrap items-center gap-2">
            {!isReadOnly ? (
              <V18Button variant="danger" onClick={remove} busy={busy} busyLabel="در حال حذف…">
                حذف شمارش
              </V18Button>
            ) : null}
            {!isReadOnly ? (
              <V18Button variant="primary" onClick={save} busy={busy} busyLabel="در حال ذخیره…">
                ذخیره تغییرات
              </V18Button>
            ) : null}
          </div>
        </div>
      }
    >
      {detail === null ? (
        error ? (
          <ErrorBox>{error}</ErrorBox>
        ) : (
          <LoadingSkeleton rows={4} />
        )
      ) : (
        <div className="space-y-4">
          <ErrorBox>{error}</ErrorBox>
          {isReversed ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              این شمارش قبلاً برگشت خورده است و فقط برای مشاهده نمایش داده می‌شود.
            </p>
          ) : !canAdjust ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              دسترسی شما فقط مشاهده است؛ امکان اصلاح یا حذف این شمارش وجود ندارد.
            </p>
          ) : null}

          <div className="statGrid">
            <InventoryStat label="اقلام" value={toPersianDigits(detail.lines.length)} />
            <InventoryStat
              label="کسری"
              value={money.formatText(
                detail.lines
                  .reduce((sum, l) => sum + (Number(l.variance) < 0 ? Number(l.varianceValue) : 0), 0)
                  .toString(),
              )}
            />
            <InventoryStat
              label="اضافه"
              value={money.formatText(
                detail.lines
                  .reduce((sum, l) => sum + (Number(l.variance) > 0 ? Number(l.varianceValue) : 0), 0)
                  .toString(),
              )}
            />
          </div>

          <Field label="یادداشت">
            <input
              className="v18-input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="اختیاری"
              disabled={isReadOnly || busy}
            />
          </Field>

          <div>
            <InventorySectionTitle>اقلام شمارش‌شده</InventorySectionTitle>
            {draftLines.length === 0 && addedItemIds.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
                قلمی باقی نمانده است؛ ذخیرهٔ این تغییرات یعنی حذف کامل شمارش.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {draftLines.map((l) => (
                  <li key={l.id} className="flex flex-col gap-2 px-3 py-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words">
                        {l.itemName}{" "}
                        <span className="text-xs text-muted-foreground">
                          (موجودی سیستم: {formatQuantity(l.systemQty)} {l.unit})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => dropLine(l.inventoryItemId)}
                        disabled={isReadOnly || busy}
                        className="rounded-lg border border-border p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                        aria-label={`حذف ${l.itemName} از شمارش`}
                      >
                        <XIcon className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-3">
                      <label className="grid gap-1">
                        <span>مقدار شمارش‌شده</span>
                        <PersianNumberInput
                          className="v18-input"
                          dir="ltr"
                          inputMode="decimal"
                          value={draft[l.inventoryItemId] ?? ""}
                          onChange={(e) => setQty(l.inventoryItemId, e.target.value)}
                          allowNegative={false}
                          disabled={isReadOnly || busy}
                        />
                      </label>
                      <span>
                        اختلاف:{" "}
                        <span className="font-medium text-foreground">
                          {formatQuantity(l.variance)}
                        </span>
                      </span>
                      {l.varianceValue !== "0" ? (
                        <span>
                          ارزش اختلاف:{" "}
                          <span className="font-medium text-foreground">
                            {money.formatText(l.varianceValue)}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
                {addedItemIds.map((id) => {
                  const item = itemById.get(id);
                  if (!item) return null;
                  return (
                    <li key={id} className="flex flex-col gap-2 px-3 py-3 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 break-words">
                          {item.name}{" "}
                          <span className="text-xs text-muted-foreground">
                            (موجودی سیستم: {formatQuantity(item.stock)} {item.unit})
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => dropLine(id)}
                          disabled={isReadOnly || busy}
                          className="rounded-lg border border-border p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                          aria-label={`حذف ${item.name} از شمارش`}
                        >
                          <XIcon className="size-4" aria-hidden="true" />
                        </button>
                      </div>
                      <label className="grid w-full gap-1 text-xs font-medium sm:w-40">
                        <span>مقدار شمارش‌شده</span>
                        <PersianNumberInput
                          className="v18-input"
                          dir="ltr"
                          inputMode="decimal"
                          value={draft[id] ?? ""}
                          onChange={(e) => setQty(id, e.target.value)}
                          allowNegative={false}
                          disabled={isReadOnly || busy}
                        />
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {!isReadOnly ? (
            <div>
              <InventorySectionTitle>افزودن قلم</InventorySectionTitle>
              <div className="relative mb-2">
                <SearchIcon
                  className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  className="v18-input ps-9"
                  value={addQuery}
                  onChange={(e) => setAddQuery(e.target.value)}
                  placeholder="نام یا کد قلم…"
                  disabled={busy}
                />
              </div>
              {addableItems.length > 0 ? (
                <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                  {addableItems.slice(0, 8).map((i) => (
                    <li key={i.id}>
                      <button
                        type="button"
                        onClick={() => setQty(i.id, "")}
                        disabled={busy}
                        className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-muted/40 disabled:opacity-50"
                      >
                        <PlusIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="min-w-0 break-words">
                          {i.name}{" "}
                          <span className="text-xs text-muted-foreground">
                            ({formatQuantity(i.stock)} {i.unit})
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </V18SlideOver>
  );
}
