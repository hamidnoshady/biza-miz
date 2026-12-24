"use client";

/**
 * «موجودی انبار» on the RETAIL model, in the approved V20 panel dialect.
 *
 * One row per active sellable item of the selected warehouse: quantity and
 * running cost from `item_stock` (for a batch-tracked item, the 0078 rollup of
 * its batches), value = quantity × cost, and a low/out badge from the item's
 * reorder point. The warehouse cards above the table are the approved scope
 * strip; rows are fetched one page at a time. Counts and footer totals are
 * for the warehouse, category and valuation scope, not the current page.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { RotateCwIcon } from "lucide-react";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import {
  RETAIL_INVENTORY_PAGE_SIZE, RETAIL_INVENTORY_SEARCH_LIMIT, RETAIL_TRACKING_LABELS,
  type RetailStockSort, type RetailStockStatus,
} from "@/lib/retail-inventory-page";
import type { PagedRetailStockLevels } from "@/lib/retail-stock-levels-service";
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
import { useRetailPage } from "../inventory/use-retail-page";

export type StatusFilter = RetailStockStatus;
type SortKey = RetailStockSort;
export const STOCK_TABLE_PAGE_SIZE = RETAIL_INVENTORY_PAGE_SIZE;

const STATUS_META: Record<
  "out" | "low" | "ok",
  { label: string; tone: "danger" | "active" | "neutral" }
> = {
  out: { label: "ناموجود", tone: "danger" },
  low: { label: "کم‌موجودی", tone: "active" },
  ok: { label: "کافی", tone: "neutral" },
};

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
  const [selectedLocationId, setLocationId] = useState("");
  const locationId = controlledLocationId || selectedLocationId;
  const [search, setSearch] = useState("");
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

  const params = new URLSearchParams({
    locationId, search: search.trim(), status: statusFilter,
    sort: sort.key, direction: sort.dir === 1 ? "asc" : "desc",
  });
  if (categoryFilter) params.set("category", categoryFilter);
  if (valuationFilter !== "all") params.set("valuation", valuationFilter);
  const { data, loading, error, refresh, choosePage, currentPage, pageCount, totalCount } = useRetailPage<PagedRetailStockLevels>(
    "/api/stock/stock-levels", params, "خطا در دریافت موجودی انبار. دوباره تلاش کنید.", warehouseErrorMessage,
  );
  const { count: all = 0, lowStockCount: low = 0, outOfStockCount: out = 0 } = data?.totals ?? {};
  const counts = { all, low, out, ok: all - low - out };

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
          onClick={refresh}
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
              {totalCount !== data.totals.count
                ? `نمایش ${toPersianDigits(String(totalCount))} از ${toPersianDigits(String(data.totals.count))} کالا`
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
              onChange={(value) => setSearch(value.slice(0, RETAIL_INVENTORY_SEARCH_LIMIT))}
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
              maxLength={RETAIL_INVENTORY_SEARCH_LIMIT}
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
      ) : !data ? null : data.totals.count === 0 && !categoryFilter && valuationFilter === "all" ? (
        <InventoryEmpty title="این انبار کالایی ندارد">
          از صفحهٔ مدیریت کالاهای صنف، کالا اضافه کنید.
        </InventoryEmpty>
      ) : totalCount === 0 ? (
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
            {data.items.map((item) => (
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
                    {RETAIL_TRACKING_LABELS[item.tracking] ?? item.tracking}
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
                  {totalCount !== data.totals.count
                    ? `نمایش ${toPersianDigits(String(totalCount))} از ${toPersianDigits(String(data.totals.count))} کالا`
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
            onClick={() => choosePage(currentPage - 1)}
          >
            صفحهٔ قبل
          </V18Button>
          <span className="tabular-nums text-muted-foreground">
            صفحهٔ {toFa(currentPage)} از {toFa(pageCount)} · نمایش{" "}
            {toFa((currentPage - 1) * STOCK_TABLE_PAGE_SIZE + 1)} تا{" "}
            {toFa(Math.min(currentPage * STOCK_TABLE_PAGE_SIZE, totalCount))} از{" "}
            {toFa(totalCount)} کالا
          </span>
          <V18Button
            type="button"
            size="sm"
            disabled={currentPage >= pageCount}
            onClick={() => choosePage(currentPage + 1)}
          >
            صفحهٔ بعد
          </V18Button>
        </div>
      ) : null}
    </InventoryPanel>
  );
}
