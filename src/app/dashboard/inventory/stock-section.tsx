"use client";

/**
 * «موجودی انبار» — the V20 stock-on-hand board.
 *
 * One row per active item of the selected warehouse: quantity from the
 * append-only stock ledger, value from v_inventory_valuation (the canonical
 * figure the NRV and GL reconciliation views share), and a low/out badge from
 * the item's reorder threshold. Search and the status chips filter
 * client-side; the warehouse scope is the command header's own control.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useDeferredValue,
} from "react";
import { RotateCwIcon } from "lucide-react";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { normalizePosSearchText } from "@/lib/pos-selection";
import { useMoney } from "@/components/money/money-context";
import { api, ErrorBox } from "../ui";
import { LoadingSkeleton, StatusBadge } from "../page-chrome";
import { type Warehouse, warehouseErrorMessage } from "./warehouses-section";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import {
  InventoryChip,
  InventoryEmpty,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

interface StockItem {
  id: string;
  item_name: string;
  sku: string | null;
  unit: string;
  quantity: string;
  reorder_level: string | null;
  value_rial: string;
  unit_cost: string;
}

interface StockTotals {
  count: number;
  lowStockCount: number;
  outOfStockCount?: number;
  totalValueRial: string;
}

interface StockLevelsResponse {
  locationId: string;
  items: StockItem[];
  totals: StockTotals;
}

export type StockStatusFilter = "all" | "low" | "out" | "ok";

/** Same rule as isLowStock in src/lib/inventory: threshold set and stock at/below it. */
function stockStatus(item: StockItem): "out" | "low" | "ok" {
  const qty = Number(item.quantity);
  if (qty <= 0) return "out";
  const reorder =
    item.reorder_level === null ? null : Number(item.reorder_level);
  if (reorder !== null && qty <= reorder) return "low";
  return "ok";
}

const STATUS_META: Record<
  "out" | "low" | "ok",
  { label: string; tone: "danger" | "active" | "neutral" }
> = {
  out: { label: "ناموجود", tone: "danger" },
  low: { label: "کم‌موجودی", tone: "active" },
  ok: { label: "کافی", tone: "neutral" },
};

export function StockSection({
  locationId,
  onLocationChange,
  warehouses,
  initialStatus = "all",
  onStatusChange,
}: {
  locationId: string;
  onLocationChange: (locationId: string) => void;
  warehouses: Warehouse[] | null;
  initialStatus?: StockStatusFilter;
  onStatusChange?: (status: StockStatusFilter) => void;
}) {
  const money = useMoney();
  const [data, setData] = useState<StockLevelsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(0);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<StockStatusFilter>(initialStatus);

  // A header/hero action can drive the filter; keep the local chips in step
  // when the shell changes it.
  useEffect(() => setStatusFilter(initialStatus), [initialStatus]);

  const setStatus = useCallback(
    (next: StockStatusFilter) => {
      setStatusFilter(next);
      onStatusChange?.(next);
    },
    [onStatusChange],
  );

  // Default to the first active warehouse once the list lands.
  useEffect(() => {
    if (!locationId && warehouses && warehouses.length > 0) {
      const active = warehouses.find((w) => w.is_active) ?? warehouses[0];
      if (active) onLocationChange(active.id);
    }
  }, [warehouses, locationId, onLocationChange]);

  const loadStock = useCallback(() => {
    const requestId = ++requestRef.current;
    // Clear the previous warehouse's rows immediately so they are never shown
    // under the newly selected warehouse's name while the new request runs.
    setData(null);
    setError("");
    if (!locationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api<StockLevelsResponse & { error?: string }>(
      `/api/inventory/stock-levels?locationId=${encodeURIComponent(locationId)}`,
    )
      .then(({ ok, data }) => {
        // A slow response from a previously selected warehouse must not paint
        // over the warehouse the user is looking at now.
        if (requestId !== requestRef.current) return;
        setLoading(false);
        if (ok && data) {
          setData(data);
        } else {
          setError(
            warehouseErrorMessage(data?.error) ||
              "خطا در دریافت موجودی انبار. دوباره تلاش کنید.",
          );
        }
      })
      .catch(() => {
        if (requestId !== requestRef.current) return;
        setLoading(false);
        setError("خطا در دریافت موجودی انبار. دوباره تلاش کنید.");
      });
  }, [locationId]);

  useEffect(() => {
    loadStock();
  }, [loadStock]);

  const counts = useMemo(() => {
    if (!data?.items) return { all: 0, low: 0, out: 0, ok: 0 };
    let low = 0;
    let out = 0;
    let ok = 0;
    for (const item of data.items) {
      const s = stockStatus(item);
      if (s === "low") low++;
      else if (s === "out") out++;
      else ok++;
    }
    return { all: data.items.length, low, out, ok };
  }, [data]);

  const normalizedItems = useMemo(() => {
    if (!data?.items) return [];
    return data.items.map((item) => {
      const searchable = [item.item_name, item.sku ?? "", item.unit]
        .filter(Boolean)
        .join(" ");
      return { item, searchableText: normalizePosSearchText(searchable) };
    });
  }, [data]);

  const visibleItems = useMemo(() => {
    const normalizedQuery = normalizePosSearchText(deferredSearch);
    return normalizedItems
      .filter(({ item, searchableText }) => {
        if (statusFilter !== "all" && stockStatus(item) !== statusFilter)
          return false;
        if (!normalizedQuery) return true;
        return searchableText.includes(normalizedQuery);
      })
      .map(({ item }) => item);
  }, [normalizedItems, deferredSearch, statusFilter]);

  const selectedWarehouse = useMemo(
    () => warehouses?.find((w) => w.id === locationId) ?? null,
    [warehouses, locationId],
  );

  const statusChips: Array<{ key: StockStatusFilter; label: string }> = [
    { key: "all", label: "همه" },
    { key: "low", label: "کم‌موجودی" },
    { key: "out", label: "ناموجود" },
    { key: "ok", label: "کافی" },
  ];

  return (
    <InventoryPanel
      eyebrow="موجودی"
      title="موجودی انبار"
      description="مقدار، بهای واحد و ارزش هر قلم در انبارهای فعال. جستجو و فیلترها فقط همین فهرست را محدود می‌کنند."
      actions={
        <V18Button
          size="sm"
          icon={RotateCwIcon}
          onClick={loadStock}
          busy={loading}
          busyLabel="در حال بارگذاری…"
          disabled={!locationId}
        >
          به‌روزرسانی
        </V18Button>
      }
      footer={
        data ? (
          <>
            <span>
              {visibleItems.length !== data.items.length
                ? `نمایش ${toPersianDigits(String(visibleItems.length))} از ${toPersianDigits(String(data.totals.count))} قلم`
                : `${toPersianDigits(String(data.totals.count))} قلم`}
              {counts.low > 0 ? ` · ${toPersianDigits(String(counts.low))} کم‌موجودی` : ""}
              {counts.out > 0 ? ` · ${toPersianDigits(String(counts.out))} ناموجود` : ""}
            </span>
            <span className="font-semibold text-foreground">
              ارزش کل موجودی: {money.format(Number(data.totals.totalValueRial))}
            </span>
          </>
        ) : undefined
      }
      flush
    >
      <InventoryToolbar
        start={
          <>
            <InventorySearch
              value={search}
              onChange={setSearch}
              placeholder="جستجوی نام، کد یا واحد…"
              label="جستجوی اقلام"
            />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="فیلتر وضعیت موجودی">
              {statusChips.map((chip) => (
                <InventoryChip
                  key={chip.key}
                  selected={statusFilter === chip.key}
                  onClick={() => setStatus(chip.key)}
                  count={data ? counts[chip.key] : undefined}
                >
                  {chip.label}
                </InventoryChip>
              ))}
            </div>
          </>
        }
        end={
          <span>
            {selectedWarehouse ? selectedWarehouse.name : "همهٔ انبارها"}
            {data ? ` · ${toPersianDigits(String(visibleItems.length))} قلم` : ""}
          </span>
        }
      />

      {error ? (
        <div className="px-4 pt-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
      ) : null}

      {!locationId ? (
        <InventoryEmpty title="برای مشاهده موجودی، یک انبار انتخاب کنید">
          {warehouses && warehouses.length === 0
            ? "هنوز انباری ثبت نشده است. از بخش «لیست انبارها» اولین انبار را اضافه کنید."
            : "انبار را از انتخابگر بالای صفحه برگزینید."}
        </InventoryEmpty>
      ) : loading && !data ? (
        <div className="p-4">
          <LoadingSkeleton
            rows={6}
            label={`در حال بارگذاری موجودی${selectedWarehouse?.name ? ` انبار ${selectedWarehouse.name}` : ""}`}
          />
        </div>
      ) : visibleItems.length === 0 ? (
        <InventoryEmpty
          title={
            data && data.items.length === 0
              ? "این انبار هنوز قلمی ندارد"
              : "قلمی با این فیلتر پیدا نشد"
          }
          action={
            data && data.items.length > 0 ? (
              <V18Button
                size="sm"
                onClick={() => {
                  setSearch("");
                  setStatus("all");
                }}
              >
                حذف فیلترها
              </V18Button>
            ) : undefined
          }
        >
          {data && data.items.length === 0
            ? "اقلام را از بخش «اقلام انبار» بسازید."
            : "فیلترها یا جستجو را پاک کنید."}
        </InventoryEmpty>
      ) : (
        <>
          <DataTable
            caption="موجودی اقلام این انبار"
            className="hidden border-0 md:block"
            tableClassName="min-w-[720px]"
          >
            <DataTableHead>
              <Th>قلم</Th>
              <Th numeric>موجودی / آستانه</Th>
              <Th>وضعیت</Th>
              <Th numeric>بهای واحد</Th>
              <Th numeric>ارزش کل</Th>
            </DataTableHead>
            <DataTableBody>
              {visibleItems.map((item) => {
                const status = stockStatus(item);
                const unitCostNum = Math.round(Number(item.unit_cost));
                const valueNum = Math.round(Number(item.value_rial));
                return (
                  <DataTableRow key={item.id}>
                    <Td>
                      <span className="cell-title font-medium text-foreground">
                        {item.item_name}
                      </span>
                      <span className="cell-sub text-xs text-muted-foreground">
                        {item.sku ? <span className="code-chip me-1">{item.sku}</span> : null}
                        {selectedWarehouse?.name ?? ""}
                      </span>
                    </Td>
                    <Td numeric nowrap className="tabular-nums">
                      <div className="font-medium text-foreground">
                        {formatQuantity(item.quantity)} {item.unit}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        حداقل: {item.reorder_level === null ? "—" : formatQuantity(item.reorder_level)}
                      </div>
                    </Td>
                    <Td>
                      <StatusBadge tone={STATUS_META[status].tone}>
                        {STATUS_META[status].label}
                      </StatusBadge>
                    </Td>
                    <Td numeric nowrap muted>
                      {unitCostNum > 0 ? money.format(unitCostNum) : "—"}
                    </Td>
                    <Td numeric nowrap className="font-semibold">
                      {money.format(valueNum)}
                    </Td>
                  </DataTableRow>
                );
              })}
            </DataTableBody>
          </DataTable>

          <div className="divide-y divide-border/80 md:hidden">
            {visibleItems.map((item) => {
              const status = stockStatus(item);
              return (
                <article key={item.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{item.item_name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {selectedWarehouse?.name ?? ""}
                        {item.sku ? ` · ${item.sku}` : ""}
                      </p>
                    </div>
                    <StatusBadge tone={STATUS_META[status].tone}>
                      {STATUS_META[status].label}
                    </StatusBadge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">موجودی / آستانه</p>
                      <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                        {formatQuantity(item.quantity)} / {item.reorder_level === null ? "—" : formatQuantity(item.reorder_level)}
                      </p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">ارزش کل</p>
                      <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                        {money.format(Math.round(Number(item.value_rial)))}
                      </p>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </InventoryPanel>
  );
}
