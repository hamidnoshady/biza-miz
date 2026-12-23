"use client";

/**
 * «موجودی انبار» on the RETAIL model, in the approved V20 panel dialect.
 *
 * One row per active sellable item of the selected warehouse: quantity and
 * running cost from `item_stock` (for a batch-tracked item, the 0078 rollup of
 * its batches), value = quantity × cost, and a low/out badge from the item's
 * reorder point. The warehouse cards above the table are the approved scope
 * strip; search and the counted status chips filter client-side; the footer
 * totals (units and value) come from the server.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useDeferredValue,
} from "react";
import { RotateCwIcon } from "lucide-react";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { normalizePosSearchText } from "@/lib/pos-selection";
import { useMoney } from "@/components/money/money-context";
import { api, ErrorBox } from "../ui";
import { LoadingSkeleton, StatusBadge } from "../page-chrome";
import { type Warehouse, warehouseErrorMessage } from "./warehouses-section";
import {
  DataTable,
  DataTableBody,
  DataTableFoot,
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
  InventoryStat,
  InventoryToolbar,
  toFa,
} from "../inventory/v20/inventory-v20-ui";

interface StockItem {
  id: string;
  name: string;
  sku: string | null;
  tracking: string;
  quantity: string;
  unitCost: number | null;
  reorderPoint: string;
  valueRial: number;
  valueRialText?: string;
  category?: string | null;
  hasMissingCost?: boolean;
  level: "out" | "low" | "ok";
}

interface StockTotals {
  count: number;
  lowStockCount: number;
  outOfStockCount?: number;
  totalUnits: string;
  totalValueRial: string;
}

interface StockLevelsResponse {
  locationId: string;
  items: StockItem[];
  totals: StockTotals;
}

export type StatusFilter = "all" | "low" | "out" | "ok";
type SortKey = "name" | "qty" | "status" | "unitCost" | "value";

/** Render at most one page of rows so an 8,738-item catalogue never mounts at once. */
export const STOCK_TABLE_PAGE_SIZE = 50;

const STATUS_META: Record<
  "out" | "low" | "ok",
  { label: string; tone: "danger" | "active" | "neutral" }
> = {
  out: { label: "ناموجود", tone: "danger" },
  low: { label: "کم‌موجودی", tone: "active" },
  ok: { label: "کافی", tone: "neutral" },
};

const TRACKING_LABELS: Record<string, string> = {
  none: "عادی",
  batch: "بچ‌محور",
  serial: "سریالی",
  weight: "وزنی",
};

const STATUS_ORDER: Record<StockItem["level"], number> = { out: 0, low: 1, ok: 2 };

export function StockLevelsSection({
  locationId: controlledLocationId,
  onLocationChange,
  statusFilter: controlledStatus,
  onStatusFilterChange,
}: {
  locationId?: string | null;
  onLocationChange?: (locationId: string) => void;
  statusFilter?: StatusFilter;
  onStatusFilterChange?: (status: StatusFilter) => void;
}) {
  const money = useMoney();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [locationId, setLocationId] = useState(controlledLocationId ?? "");
  const [data, setData] = useState<StockLevelsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [internalStatus, setInternalStatus] = useState<StatusFilter>(controlledStatus ?? "all");
  const statusFilter = controlledStatus ?? internalStatus;
  const setStatusFilter = useCallback(
    (next: StatusFilter) => {
      setInternalStatus(next);
      onStatusFilterChange?.(next);
    },
    [onStatusFilterChange],
  );
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [valuationFilter, setValuationFilter] = useState<"all" | "valued" | "missing">("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "status", dir: 1 });
  const [page, setPage] = useState(1);

  const loadWarehouses = useCallback(() => {
    api<{ warehouses: Warehouse[]; error?: string }>(
      "/api/stock/warehouses",
    ).then(({ ok, data }) => {
      if (ok && Array.isArray(data.warehouses)) {
        setWarehouses(data.warehouses);
      }
    });
  }, []);

  useEffect(() => {
    loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    if (controlledLocationId) {
      setLocationId(controlledLocationId);
    }
  }, [controlledLocationId]);

  // Default to the first active warehouse once the list lands.
  useEffect(() => {
    if (!locationId && warehouses.length > 0) {
      const active = warehouses.find((w) => w.is_active) ?? warehouses[0];
      if (active) setLocationId(active.id);
    }
  }, [warehouses, locationId]);

  const chooseWarehouse = useCallback(
    (id: string) => {
      setLocationId(id);
      onLocationChange?.(id);
    },
    [onLocationChange],
  );

  const loadStock = useCallback(() => {
    if (!locationId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ locationId });
    if (categoryFilter) params.set("category", categoryFilter);
    if (valuationFilter !== "all") params.set("valuation", valuationFilter);
    api<StockLevelsResponse & { error?: string }>(
      `/api/stock/stock-levels?${params.toString()}`,
    ).then(({ ok, data }) => {
      setLoading(false);
      if (ok && data) {
        setData(data);
      } else {
        setData(null);
        setError(
          warehouseErrorMessage(data?.error) ||
            "خطا در دریافت موجودی انبار. دوباره تلاش کنید.",
        );
      }
    });
  }, [locationId, categoryFilter, valuationFilter]);

  useEffect(() => {
    loadStock();
  }, [loadStock]);

  const counts = useMemo(() => {
    if (!data?.items) return { all: 0, low: 0, out: 0, ok: 0 };
    let low = 0;
    let out = 0;
    let ok = 0;
    for (const item of data.items) {
      if (item.level === "low") low++;
      else if (item.level === "out") out++;
      else ok++;
    }
    return { all: data.items.length, low, out, ok };
  }, [data]);

  // ⚡ Bolt: Pre-compute the searchable string for each item to avoid
  // running expensive string allocations and normalization on every keystroke.
  const normalizedItems = useMemo(() => {
    if (!data?.items) return [];
    return data.items.map((item) => {
      const searchable = [
        item.name,
        item.sku ?? "",
        item.category ?? "",
        TRACKING_LABELS[item.tracking] ?? item.tracking,
      ]
        .filter(Boolean)
        .join(" ");
      return { item, searchableText: normalizePosSearchText(searchable) };
    });
  }, [data]);

  // ⚡ Bolt: Use deferred search query to prevent UI blocking on slow text inputs.
  // Re-uses pre-computed searchable text for fast `.includes()` checking.
  const visibleItems = useMemo(() => {
    const normalizedQuery = normalizePosSearchText(deferredSearch);
    const filtered = normalizedItems
      .filter(({ item, searchableText }) => {
        if (statusFilter !== "all" && item.level !== statusFilter) return false;
        if (!normalizedQuery) return true;
        return searchableText.includes(normalizedQuery);
      })
      .map(({ item }) => item);

    const direction = sort.dir;
    return [...filtered].sort((a, b) => {
      switch (sort.key) {
        case "name":
          return a.name.localeCompare(b.name, "fa") * direction;
        case "qty":
          return (Number(a.quantity) - Number(b.quantity)) * direction;
        case "status":
          return (STATUS_ORDER[a.level] - STATUS_ORDER[b.level]) * direction;
        case "unitCost":
          return ((a.unitCost ?? -1) - (b.unitCost ?? -1)) * direction;
        case "value":
          return (a.valueRial - b.valueRial) * direction;
      }
    });
  }, [normalizedItems, deferredSearch, statusFilter, sort]);

  useEffect(() => {
    setPage(1);
  }, [deferredSearch, statusFilter, categoryFilter, valuationFilter, sort.key, sort.dir, locationId]);

  const pageCount = Math.max(1, Math.ceil(visibleItems.length / STOCK_TABLE_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * STOCK_TABLE_PAGE_SIZE;
    return visibleItems.slice(start, start + STOCK_TABLE_PAGE_SIZE);
  }, [visibleItems, currentPage]);

  const selectedWarehouse = useMemo(
    () => warehouses.find((w) => w.id === locationId) ?? null,
    [warehouses, locationId],
  );

  const statusChips: Array<{ key: StatusFilter; label: string }> = [
    { key: "all", label: "همه" },
    { key: "low", label: "کم‌موجودی" },
    { key: "out", label: "ناموجود" },
    { key: "ok", label: "کافی" },
  ];

  const sortHeader = (key: SortKey, label: string, numeric = false) => {
    const active = sort.key === key;
    return (
      <Th numeric={numeric} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          className="inline-flex w-full items-center gap-1 text-inherit"
          onClick={() =>
            setSort((current) =>
              current.key === key
                ? { key, dir: current.dir === 1 ? -1 : 1 }
                : { key, dir: 1 },
            )
          }
        >
          <span>{label}</span>
          <span aria-hidden="true" className="text-[10px] opacity-70">
            {active ? (sort.dir === 1 ? "▲" : "▼") : "↕"}
          </span>
        </button>
      </Th>
    );
  };

  return (
    <InventoryPanel
      eyebrow="انبارها"
      title="موجودی انبار"
      description="موجودی هر کالا در انبار انتخاب‌شده؛ برای کالای بچ‌محور، جمع موجودی بچ‌های آن است."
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
                ? `نمایش ${toPersianDigits(String(visibleItems.length))} از ${toPersianDigits(String(data.totals.count))} کالا`
                : `${toPersianDigits(String(data.totals.count))} کالا`}
              {counts.low > 0 ? ` · ${toPersianDigits(String(counts.low))} کم‌موجودی` : ""}
              {counts.out > 0 ? ` · ${toPersianDigits(String(counts.out))} ناموجود` : ""}
            </span>
            <span className="tabular-nums">
              جمع واحدها: {formatQuantity(data.totals.totalUnits)} · جمع ارزش:{" "}
              <span className="font-semibold text-foreground">
                {money.format(Number(data.totals.totalValueRial))}
              </span>
            </span>
          </>
        ) : undefined
      }
      flush
    >
      {warehouses.length > 0 ? (
        <div className="grid gap-2 border-b border-border/80 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {warehouses.map((warehouse) => (
            <InventoryStat
              key={warehouse.id}
              label={warehouse.is_active ? warehouse.name : `${warehouse.name} (غیرفعال)`}
              value={money.format(Number(warehouse.stock_value_rial))}
              hint={`${toFa(warehouse.low_stock_count)} کم‌موجودی · ${toFa(warehouse.out_of_stock_count ?? "0")} ناموجود · ${toFa(warehouse.item_count)} قلم`}
              selected={warehouse.id === locationId}
              onClick={() => chooseWarehouse(warehouse.id)}
            />
          ))}
        </div>
      ) : null}

      <InventoryToolbar
        start={
          <>
            <div className="w-full sm:w-56">
              <SearchableSelect
                value={locationId}
                onChange={chooseWarehouse}
                options={[
                  { value: "", label: "انبار را انتخاب کنید…" },
                  ...warehouses.map((w) => ({
                    value: w.id,
                    label: w.is_active ? w.name : `${w.name} (غیرفعال)`,
                  })),
                ]}
                ariaLabel="انتخاب انبار"
              />
            </div>
            <InventorySearch
              value={search}
              onChange={setSearch}
              placeholder="جستجوی نام، کد یا ردیابی کالا…"
              label="جستجوی کالا"
            />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="فیلتر وضعیت موجودی">
              {statusChips.map((chip) => (
                <InventoryChip
                  key={chip.key}
                  selected={statusFilter === chip.key}
                  onClick={() => setStatusFilter(chip.key)}
                  count={data ? counts[chip.key] : undefined}
                >
                  {chip.label}
                </InventoryChip>
              ))}
            </div>
          </>
        }
        end={
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              placeholder="فیلتر دسته…"
              className="w-36 rounded-lg border border-border bg-card px-2 py-1.5 text-xs"
              aria-label="فیلتر دسته"
            />
            <SearchableSelect
              value={valuationFilter}
              onChange={(value) => setValuationFilter(value as "all" | "valued" | "missing")}
              options={[
                { value: "all", label: "همه — وضعیت ارزش‌گذاری" },
                { value: "valued", label: "ارزش‌دار" },
                { value: "missing", label: "بدون بها (بها نامشخص)" },
              ]}
              className="w-44 text-xs"
              ariaLabel="فیلتر وضعیت ارزش‌گذاری"
            />
          </div>
        }
      />

      {error ? (
        <div className="px-4 pt-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
      ) : null}

      {!locationId ? (
        <InventoryEmpty title="برای مشاهده موجودی، یک انبار انتخاب کنید">
          {warehouses.length === 0
            ? "هنوز انباری ثبت نشده است. از بخش «لیست انبارها» اولین انبار را بسازید."
            : "انبار را از انتخابگر بالا برگزینید."}
        </InventoryEmpty>
      ) : loading && !data ? (
        <div className="p-4">
          <LoadingSkeleton
            rows={6}
            label={`در حال بارگذاری موجودی${selectedWarehouse?.name ? ` انبار ${selectedWarehouse.name}` : ""}`}
          />
        </div>
      ) : data && data.items.length === 0 ? (
        <InventoryEmpty title="این انبار کالایی ندارد">
          از صفحهٔ مدیریت کالاهای صنف، کالا اضافه کنید.
        </InventoryEmpty>
      ) : visibleItems.length === 0 ? (
        <InventoryEmpty
          title="کالایی با این فیلترها پیدا نشد"
          action={
            <V18Button
              size="sm"
              onClick={() => {
                setSearch("");
                setStatusFilter("all");
                setCategoryFilter("");
                setValuationFilter("all");
              }}
            >
              حذف فیلترها
            </V18Button>
          }
        >
          فیلترها یا جستجو را پاک کنید.
        </InventoryEmpty>
      ) : (
        <DataTable
          frame={false}
          caption="موجودی کالاها و نقطه سفارش"
          tableClassName="min-w-[720px]"
        >
          <DataTableHead>
            {sortHeader("name", "قلم")}
            {sortHeader("qty", "موجودی / آستانه", true)}
            {sortHeader("status", "وضعیت")}
            {sortHeader("unitCost", "بهای واحد", true)}
            {sortHeader("value", "ارزش کل", true)}
          </DataTableHead>
          <DataTableBody>
            {pagedItems.map((item) => (
              <DataTableRow key={item.id}>
                <Td>
                  <span className="block font-medium text-foreground">{item.name}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {item.sku ? (
                      <span
                        dir="ltr"
                        className="inline-block rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                      >
                        {item.sku}
                      </span>
                    ) : null}
                    {item.sku ? " · " : ""}
                    {TRACKING_LABELS[item.tracking] ?? item.tracking}
                    {item.category ? ` · ${item.category}` : ""}
                  </span>
                </Td>
                <Td numeric nowrap className="tabular-nums">
                  <div className="font-medium text-foreground">
                    {formatQuantity(item.quantity)}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {Number(item.reorderPoint) > 0
                      ? `حداقل: ${formatQuantity(item.reorderPoint)}`
                      : "یادآوری سفارش خاموش"}
                  </div>
                </Td>
                <Td>
                  <StatusBadge tone={STATUS_META[item.level].tone}>
                    {STATUS_META[item.level].label}
                  </StatusBadge>
                  {item.hasMissingCost ? (
                    <span className="ms-1 text-xs text-amber-700 dark:text-amber-300">
                      بها نامشخص
                    </span>
                  ) : null}
                </Td>
                <Td numeric nowrap muted>
                  {item.hasMissingCost ? (
                    <span className="text-amber-700 dark:text-amber-300">بها نامشخص</span>
                  ) : item.unitCost == null || item.unitCost === 0 ? (
                    Number(item.quantity) > 0 ? "بها ثبت نشده" : "—"
                  ) : (
                    money.format(item.unitCost)
                  )}
                </Td>
                <Td numeric nowrap className="font-semibold">
                  {item.hasMissingCost ? (
                    <span className="text-amber-700 dark:text-amber-300">نامشخص</span>
                  ) : (
                    money.formatText(String(item.valueRialText ?? item.valueRial))
                  )}
                </Td>
              </DataTableRow>
            ))}
          </DataTableBody>
          {data ? (
            <DataTableFoot className="text-xs sm:text-sm">
              <tr>
                <Td muted className="font-semibold">
                  {visibleItems.length !== data.items.length
                    ? `نمایش ${toPersianDigits(String(visibleItems.length))} از ${toPersianDigits(String(data.totals.count))} کالا`
                    : `${toPersianDigits(String(data.totals.count))} کالا`}
                </Td>
                <Td numeric nowrap className="font-semibold">
                  {formatQuantity(data.totals.totalUnits)}
                </Td>
                <Td muted colSpan={2}>
                  جمع ارزش:
                </Td>
                <Td numeric nowrap className="font-semibold">
                  {money.format(Number(data.totals.totalValueRial))}
                </Td>
              </tr>
            </DataTableFoot>
          ) : null}
        </DataTable>
      )}
      {pageCount > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 px-4 py-3 text-xs">
          <V18Button
            type="button"
            size="sm"
            disabled={currentPage <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            صفحهٔ قبل
          </V18Button>
          <span className="tabular-nums text-muted-foreground">
            صفحهٔ {toFa(currentPage)} از {toFa(pageCount)} · نمایش{" "}
            {toFa((currentPage - 1) * STOCK_TABLE_PAGE_SIZE + 1)} تا{" "}
            {toFa(Math.min(currentPage * STOCK_TABLE_PAGE_SIZE, visibleItems.length))} از{" "}
            {toFa(visibleItems.length)} کالا
          </span>
          <V18Button
            type="button"
            size="sm"
            disabled={currentPage >= pageCount}
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
          >
            صفحهٔ بعد
          </V18Button>
        </div>
      ) : null}
    </InventoryPanel>
  );
}
