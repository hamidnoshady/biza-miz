"use client";

/**
 * «لیست محصولات» for the specialist trades — a projection of the native
 * branch APIs (never a second product master), presented in the same compact
 * RTL table as the variants catalogue (Issue #1207 §B / product-list
 * unification): a card header with the result count, a search/status/order
 * toolbar, the shared `DataTable`, per-row status badges and expandable
 * details, and the shared pager. Each trade keeps its own API, its own row
 * subject and its own fields:
 *
 *   * watch — one row per model with the serial-numbered units registered
 *     under it in the active branch (available count, zero-unit models
 *     included);
 *   * jewelry — one row per weighted piece with its purity, weight and
 *     consignment facts.
 *
 * Reads are branch-scoped server-side; the effect re-runs on the shared
 * resource-identity generation so switching branch in place re-reads the list
 * instead of leaving the previous branch's rows on screen, and the
 * AbortController stops a late answer from the old branch from overwriting
 * the new one.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PackageSearchIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useMoney } from "@/components/money/money-context";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { normalizeListSearch, pageWindow } from "@/lib/product-list";
import { cn } from "@/lib/utils";
import type { WatchItemAttributes } from "@/lib/watch-attributes-service";
import { FilterChip, FilterChipRow, SearchField } from "../filters";
import {
  EmptyState,
  LoadingSkeleton,
  SectionCard,
  StatusBadge,
} from "../page-chrome";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "../data-table";
import { api, inputClass } from "../ui";
import { useResourceIdentityGeneration } from "../resource-identity";
import { PURITY_LABELS, WEIGHT_ITEM_STATUS_LABELS, type WeightItem } from "../jewelry/jewelry-manager";
import { SERIAL_STATUS_LABELS, type SerialUnit } from "../watch/watch-manager";
import styles from "./products-kpi-strip.module.css";

interface Model {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  attributes: WatchItemAttributes | null;
}
type Catalogue = { kind: "jewelry"; items: WeightItem[] } | { kind: "watch"; models: Model[]; units: SerialUnit[] };
const PAGE_SIZE = 20;
const MOVEMENT_LABELS: Record<string, string> = { automatic: "اتوماتیک", quartz: "کوارتز", manual: "کوکی", solar: "سولار", kinetic: "کینتیک", smart: "هوشمند" };
const GENDER_LABELS: Record<string, string> = { men: "مردانه", women: "زنانه", unisex: "یونیسکس" };

/** The status pill's tone, from the trade's own status vocabulary. */
function statusTone(status: string): "active" | "positive" | "neutral" | "danger" {
  if (status === "in_stock") return "positive";
  if (status === "reserved") return "active";
  if (status === "supplier_returned" || status === "written_off") return "danger";
  return "neutral";
}

export function SpecialistCatalogue({ industry, canEdit }: { industry: "jewelry" | "watch"; canEdit: boolean }) {
  const [data, setData] = useState<Catalogue | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState("");
  const [movement, setMovement] = useState("");
  const [order, setOrder] = useState<"ascending" | "descending">("ascending");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const money = useMoney();
  // A branch switch stays mounted (branch-switcher.tsx calls router.refresh,
  // not a navigation), so the list must re-read when the effective identity
  // changes rather than keep the previous branch's rows.
  const identityGeneration = useResourceIdentityGeneration();

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(false);
    if (industry === "jewelry") {
      const response = await api<{ items?: WeightItem[] }>("/api/jewelry/items", { signal });
      if (signal?.aborted) return;
      if (!response.ok || !Array.isArray(response.data.items)) setError(true);
      else setData({ kind: "jewelry", items: response.data.items });
    } else {
      const [models, units] = await Promise.all([
        api<{ items?: Model[] }>("/api/watch/items", { signal }),
        api<{ units?: SerialUnit[] }>("/api/watch/units", { signal }),
      ]);
      if (signal?.aborted) return;
      if (!models.ok || !units.ok || !Array.isArray(models.data.items) || !Array.isArray(units.data.units)) setError(true);
      else setData({ kind: "watch", models: models.data.items, units: units.data.units });
    }
    setLoading(false);
  }, [industry]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, identityGeneration]);

  /** Units grouped by model — one pass, read by the row, the filter and the pager. */
  const unitsByModel = useMemo(() => {
    const grouped = new Map<string, SerialUnit[]>();
    if (data?.kind !== "watch") return grouped;
    for (const unit of data.units) {
      const rows = grouped.get(unit.itemId) ?? [];
      rows.push(unit);
      grouped.set(unit.itemId, rows);
    }
    return grouped;
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = normalizeListSearch(search);
    if (data.kind === "jewelry") {
      return data.items
        .filter(
          (item) =>
            (!status || item.status === status) &&
            normalizeListSearch(`${item.name} ${item.sku ?? ""} ${item.consignorName ?? ""}`).includes(needle),
        )
        .sort((a, b) => a.name.localeCompare(b.name, "fa") * (order === "ascending" ? 1 : -1));
    }
    return data.models
      .filter((model) => {
        const units = unitsByModel.get(model.id) ?? [];
        // A model with no registered units still belongs in the list; only an
        // explicit device-status filter narrows it out.
        if (status && !units.some((unit) => unit.status === status)) return false;
        if (movement && model.attributes?.movement !== movement) return false;
        return normalizeListSearch(
          `${model.name} ${model.sku ?? ""} ${model.attributes?.referenceNo ?? ""} ${units.map((unit) => unit.serialNumber).join(" ")}`,
        ).includes(needle);
      })
      .sort((a, b) => a.name.localeCompare(b.name, "fa") * (order === "ascending" ? 1 : -1));
  }, [data, search, status, movement, order, unitsByModel]);

  const searching = search.trim().length > 0;
  const filtering = searching || status !== "" || movement !== "" || order !== "ascending";
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const pages = pageWindow(currentPage + 1, pageCount);
  const rangeStart = currentPage * PAGE_SIZE + 1;
  const rangeEnd = Math.min((currentPage + 1) * PAGE_SIZE, filtered.length);
  const total = data === null ? 0 : data.kind === "jewelry" ? data.items.length : data.models.length;

  const description = loading
    ? "در حال خواندن کالاها…"
    : error
      ? "خواندن کالاها ممکن نشد"
      : searching || status
        ? `${toPersianDigits(filtered.length)} نتیجه از ${toPersianDigits(total)} ${industry === "watch" ? "مدل" : "قطعه"}`
        : `${toPersianDigits(filtered.length)} ${industry === "watch" ? "مدل" : "قطعه"} در فهرست`;

  function clearFilters() {
    setSearch("");
    setStatus("");
    setMovement("");
    setOrder("ascending");
    setPage(0);
  }

  function toggleExpanded(id: string) {
    setExpandedId((current) => (current === id ? null : id));
  }

  const jewelryStatusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (data?.kind !== "jewelry") return counts;
    for (const piece of data.items) {
      counts.set(piece.status, (counts.get(piece.status) ?? 0) + 1);
    }
    return counts;
  }, [data]);

  const movementCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (data?.kind !== "watch") return counts;
    for (const model of data.models) {
      const key = model.attributes?.movement ?? "";
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [data]);

  /** The trade's own figures — every tile reads the rows on screen. */
  const metrics = useMemo(() => {
    if (!data) return null;
    if (data.kind === "jewelry") {
      const netWeight = data.items.reduce((sum, piece) => sum + Number(piece.netWeight ?? 0), 0);
      return {
        kind: "jewelry" as const,
        total: data.items.length,
        inStock: data.items.filter((piece) => piece.status === "in_stock").length,
        consignment: data.items.filter(
          (piece) => Boolean(piece.consignorId) || Boolean(piece.consignorName),
        ).length,
        netWeightText: formatQuantity(String(netWeight)),
      };
    }
    const allUnits = data.units;
    const now = new Date();
    return {
      kind: "watch" as const,
      total: data.models.length,
      available: allUnits.filter((unit) => unit.status === "in_stock").length,
      warrantied: allUnits.filter(
        (unit) => unit.warrantyEnd !== null && new Date(unit.warrantyEnd) >= now,
      ).length,
      noUnits: data.models.filter(
        (model) => (unitsByModel.get(model.id) ?? []).length === 0,
      ).length,
    };
  }, [data, unitsByModel]);

  return (
    <div className="space-y-4">
      <SpecialistMetricStrip industry={industry} metrics={metrics} loading={loading} error={error} />
      <SectionCard
      title={industry === "watch" ? "مدل‌های ساعت" : "قطعات طلا و جواهر"}
      description={description}
      flush
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/80 bg-muted/30 px-4 py-3 sm:gap-3 sm:px-5">
        <SearchField
          value={search}
          onChange={(value) => {
            setSearch(value);
            setPage(0);
          }}
          placeholder={
            industry === "watch"
              ? "جستجوی نام مدل، کد کالا، رفرنس یا شماره سریال…"
              : "جستجوی نام، کد کالا یا امانت‌گذار…"
          }
          label={industry === "watch" ? "جستجوی مدل، کد یا سریال" : "جستجوی نام، کد یا امانت‌گذار"}
          className="w-full min-w-0 sm:w-auto sm:flex-1"
        />
        {industry === "jewelry" ? (
          <FilterChipRow
            label="فیلتر وضعیت قطعه"
            className="flex-nowrap overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0"
          >
            <FilterChip
              selected={status === ""}
              onClick={() => {
                setStatus("");
                setPage(0);
              }}
            >
              همه
              <span className="ms-1 tabular-nums opacity-70">
                {toPersianDigits(data?.kind === "jewelry" ? data.items.length : 0)}
              </span>
            </FilterChip>
            {Object.entries(WEIGHT_ITEM_STATUS_LABELS).map(([key, label]) => (
              <FilterChip
                key={key}
                selected={status === key}
                onClick={() => {
                  setStatus(key);
                  setPage(0);
                }}
              >
                {label}
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(jewelryStatusCounts.get(key) ?? 0)}
                </span>
              </FilterChip>
            ))}
          </FilterChipRow>
        ) : (
          <>
            <FilterChipRow
              label="فیلتر نوع موتور"
              className="flex-nowrap overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0"
            >
              <FilterChip
                selected={movement === ""}
                onClick={() => {
                  setMovement("");
                  setPage(0);
                }}
              >
                همه
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(data?.kind === "watch" ? data.models.length : 0)}
                </span>
              </FilterChip>
              {Object.entries(MOVEMENT_LABELS).map(([key, label]) => (
                <FilterChip
                  key={key}
                  selected={movement === key}
                  onClick={() => {
                    setMovement(key);
                    setPage(0);
                  }}
                >
                  {label}
                  <span className="ms-1 tabular-nums opacity-70">
                    {toPersianDigits(movementCounts.get(key) ?? 0)}
                  </span>
                </FilterChip>
              ))}
            </FilterChipRow>
            <label className="flex w-full shrink-0 items-center gap-2 text-xs text-muted-foreground sm:w-auto">
              وضعیت دستگاه
              <select
                className={`${inputClass} w-auto`}
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setPage(0);
                }}
                aria-label="وضعیت دستگاه در مدل"
              >
                <option value="">همهٔ وضعیت‌ها</option>
                {Object.entries(SERIAL_STATUS_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label className="flex w-full shrink-0 items-center gap-2 text-xs text-muted-foreground sm:w-auto">
          ترتیب نام
          <select
            className={`${inputClass} w-auto`}
            value={order}
            onChange={(event) => {
              setOrder(event.target.value as "ascending" | "descending");
              setPage(0);
            }}
            aria-label="ترتیب نام"
          >
            <option value="ascending">صعودی</option>
            <option value="descending">نزولی</option>
          </select>
        </label>
      </div>

      {loading ? (
        <div className="p-4 sm:p-5">
          <LoadingSkeleton rows={6} label="در حال خواندن کالاها" />
        </div>
      ) : error ? (
        <div className="p-4 sm:p-5">
          <div role="alert" className="rounded-xl border border-dashed border-rose-300 py-6 text-center text-sm dark:border-rose-500/40">
            <p className="text-rose-600 dark:text-rose-400">فهرست دریافت نشد؛ اتصال و دسترسی را بررسی کنید.</p>
            <Button type="button" variant="outline" size="sm" className="mt-3 min-h-9" onClick={() => void load()}>
              تلاش دوباره
            </Button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-4 sm:p-5">
          {data && total > 0 && filtering ? (
            <EmptyState
              icon={PackageSearchIcon}
              title="موردی مطابق جستجو پیدا نشد."
              action={
                <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={clearFilters}>
                  پاک کردن فیلترها
                </Button>
              }
            >
              عبارت جستجو یا وضعیت را تغییر دهید.
            </EmptyState>
          ) : (
            <EmptyState>هنوز کالایی در این شعبه ثبت نشده است.</EmptyState>
          )}
        </div>
      ) : (
        <>
          <DataTable caption={industry === "watch" ? "مدل‌های ساعت و دستگاه‌های سریال‌دار" : "قطعات طلا و جواهر"}>
            <DataTableHead>
              <Th>{industry === "watch" ? "مدل و کد" : "قطعه و کد"}</Th>
              {industry === "watch" ? <Th>نوع موتور و جنسیت</Th> : null}
              <Th>{industry === "watch" ? "سریال‌های موجود" : "وزن خالص و عیار"}</Th>
              {industry === "watch" ? null : <Th>وضعیت و امانت</Th>}
              <Th aria-label="عملیات" />
            </DataTableHead>
            <DataTableBody>
              {visible.map((row) => {
                const isWatch = data?.kind === "watch";
                const model = isWatch ? (row as Model) : null;
                const piece = !isWatch ? (row as WeightItem) : null;
                const units = model ? unitsByModel.get(model.id) ?? [] : [];
                const available = units.filter((unit) => unit.status === "in_stock").length;
                const open = expandedId === row.id;
                return (
                  <Fragment key={row.id}>
                    <DataTableRow selected={open}>
                      <Td>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 font-medium text-foreground">{row.name}</span>
                            {piece && !piece.isActive ? <StatusBadge tone="neutral">غیرفعال</StatusBadge> : null}
                            {model && !model.isActive ? <StatusBadge tone="neutral">غیرفعال</StatusBadge> : null}
                          </div>
                          <p dir="ltr" className="mt-0.5 text-xs text-muted-foreground">
                            {row.sku ?? "بدون کد کالا"}
                          </p>
                          {model?.attributes?.referenceNo ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              رفرنس{" "}
                              <bdi dir="ltr" className="tabular-nums">
                                {model.attributes.referenceNo}
                              </bdi>
                            </p>
                          ) : null}
                        </div>
                      </Td>
                      {model ? (
                        <Td>
                          <span className="text-xs text-muted-foreground">
                            {model.attributes?.movement
                              ? (MOVEMENT_LABELS[model.attributes.movement] ?? model.attributes.movement)
                              : "نوع موتور ثبت نشده"}
                            {" · "}
                            {model.attributes?.gender
                              ? (GENDER_LABELS[model.attributes.gender] ?? model.attributes.gender)
                              : "جنسیت ثبت نشده"}
                          </span>
                          {model.attributes?.caseMaterial ? (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {model.attributes.caseMaterial}
                            </span>
                          ) : null}
                        </Td>
                      ) : null}
                      <Td>
                        {piece ? (
                          <span className="text-xs text-muted-foreground">
                            {PURITY_LABELS[piece.purity]} · وزن خالص {formatQuantity(piece.netWeight)} گرم · ناخالص{" "}
                            {formatQuantity(piece.grossWeight)} گرم
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <StatusBadge tone={available > 0 ? "positive" : "neutral"}>
                              {toPersianDigits(available)} دستگاه موجود
                            </StatusBadge>
                            <span className="text-xs text-muted-foreground">
                              از {toPersianDigits(units.length)} دستگاه ثبت‌شده
                            </span>
                          </div>
                        )}
                      </Td>
                      {piece ? (
                        <Td>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <StatusBadge tone={statusTone(piece.status)}>
                              {WEIGHT_ITEM_STATUS_LABELS[piece.status]}
                            </StatusBadge>
                            <span className="text-xs text-muted-foreground">
                              {piece.consignorName ? `امانی: ${piece.consignorName}` : "—"}
                            </span>
                          </div>
                        </Td>
                      ) : null}
                      <Td>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-8 whitespace-nowrap px-2 text-xs"
                          aria-expanded={open}
                          aria-controls={`specialist-details-${row.id}`}
                          onClick={() => toggleExpanded(row.id)}
                        >
                          جزئیات
                          <ChevronDownIcon
                            aria-hidden="true"
                            className={cn("size-3.5 transition-transform", open && "rotate-180")}
                          />
                        </Button>
                      </Td>
                    </DataTableRow>
                    {open ? (
                      <DataTableRow>
                        <Td colSpan={4} id={`specialist-details-${row.id}`}>
                          <div className="rounded-xl border border-amber-200/70 bg-amber-50/60 p-3 sm:p-4 dark:border-amber-500/25 dark:bg-amber-500/10">
                            {model ? <WatchDetails model={model} units={units} /> : piece ? <PieceDetails piece={piece} /> : null}
                          </div>
                        </Td>
                      </DataTableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </DataTableBody>
          </DataTable>
          {filtered.length > 0 ? (
            <nav
              aria-label="صفحه‌بندی فهرست کالاها"
              className="flex flex-wrap items-center justify-between gap-3 border-t border-border/80 bg-muted/40 px-4 py-3 sm:px-5"
            >
              <p className="text-xs text-muted-foreground">
                نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از {toPersianDigits(filtered.length)}{" "}
                {industry === "watch" ? "مدل" : "قطعه"}
              </p>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="size-8 p-0"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                  aria-label="صفحهٔ قبل"
                >
                  <ChevronRightIcon aria-hidden="true" className="size-4" />
                </Button>
                {pages.map((pageNumber) => {
                  const active = pageNumber - 1 === currentPage;
                  return (
                    <Button
                      key={pageNumber}
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`صفحهٔ ${toPersianDigits(pageNumber)}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setPage(pageNumber - 1)}
                      className={cn(
                        "size-8 p-0 text-xs tabular-nums",
                        active &&
                          "border-amber-200 bg-amber-100 font-semibold text-amber-950 hover:bg-amber-100 hover:text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-200 dark:hover:bg-amber-500/20 dark:hover:text-amber-200",
                      )}
                    >
                      {toPersianDigits(pageNumber)}
                    </Button>
                  );
                })}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="size-8 p-0"
                  disabled={currentPage >= pageCount - 1}
                  onClick={() => setPage(currentPage + 1)}
                  aria-label="صفحهٔ بعد"
                >
                  <ChevronLeftIcon aria-hidden="true" className="size-4" />
                </Button>
              </div>
            </nav>
          ) : null}
        </>
      )}

      {canEdit ? (
        <div className="border-t border-border/80 px-4 py-3 sm:px-5">
          <Link
            className={buttonVariants({ variant: "outline" })}
            href={industry === "watch" ? "/accounting/watch" : "/accounting/jewelry"}
          >
            مدیریت تخصصی {industry === "watch" ? "ساعت" : "طلا و جواهر"}
          </Link>
        </div>
      ) : null}
    </SectionCard>
    </div>
  );
}

type SpecialistMetrics =
  | {
      kind: "jewelry";
      total: number;
      inStock: number;
      consignment: number;
      netWeightText: string;
    }
  | {
      kind: "watch";
      total: number;
      available: number;
      warrantied: number;
      noUnits: number;
    };

/**
 * The dark four-tile service bar of the approved gold / watch modes
 * (`docs/design/bizamiz-products-v19.html`). It is the same strip the retail
 * catalogue carries, over this trade's own rows: gold counts pieces, weight
 * and consignment; watch counts models, available serials, live warranties and
 * models with no device registered yet.
 */
function SpecialistMetricStrip({
  industry,
  metrics,
  loading,
  error,
}: {
  industry: "jewelry" | "watch";
  metrics: SpecialistMetrics | null;
  loading: boolean;
  error: boolean;
}) {
  const tiles: Array<{ label: string; value: string; sub: string; tone?: "clear" }> = metrics
    ? metrics.kind === "jewelry"
      ? [
          { label: "کل قطعات", value: `${toPersianDigits(metrics.total)} قطعه`, sub: "ثبت‌شده در شعبهٔ فعال" },
          { label: "موجود در ویترین", value: `${toPersianDigits(metrics.inStock)} قطعه`, sub: "آماده فروش", tone: "clear" },
          { label: "مجموع وزن خالص", value: `${metrics.netWeightText} گرم`, sub: "بر پایهٔ وزن خالص قطعات" },
          { label: "قطعات امانی", value: `${toPersianDigits(metrics.consignment)} قطعه`, sub: "با امانت‌گذار ثبت‌شده" },
        ]
      : [
          { label: "کل مدل‌ها", value: `${toPersianDigits(metrics.total)} مدل`, sub: "ثبت‌شده در شعبهٔ فعال" },
          { label: "سریال‌های موجود", value: `${toPersianDigits(metrics.available)} دستگاه`, sub: "آماده فروش", tone: "clear" },
          { label: "دارای گارانتی فعال", value: `${toPersianDigits(metrics.warrantied)} دستگاه`, sub: "تا امروز معتبر" },
          { label: "مدل‌های بدون دستگاه", value: `${toPersianDigits(metrics.noUnits)} مدل`, sub: "هنوز سریالی ثبت نشده" },
        ]
    : [
        { label: industry === "watch" ? "کل مدل‌ها" : "کل قطعات", value: loading ? "…" : "—", sub: "در حال خواندن" },
        { label: industry === "watch" ? "سریال‌های موجود" : "موجود در ویترین", value: loading ? "…" : "—", sub: "در حال خواندن", tone: "clear" },
        { label: industry === "watch" ? "دارای گارانتی فعال" : "مجموع وزن خالص", value: loading ? "…" : "—", sub: "در حال خواندن" },
        { label: industry === "watch" ? "مدل‌های بدون دستگاه" : "قطعات امانی", value: loading ? "…" : "—", sub: "در حال خواندن" },
      ];

  return (
    <div
      className={styles.bar}
      role="group"
      aria-label={`شاخص‌های ${industry === "watch" ? "ساعت" : "طلا و جواهر"}`}
    >
      <span className={cn(styles.crosshair, styles.tl)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.tr)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.bl)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.br)} aria-hidden="true">+</span>
      <div className={styles.grid}>
        {tiles.map((tile) => (
          <div
            key={tile.label}
            className={cn(styles.metric, tile.tone === "clear" && styles.isClear)}
          >
            <div className={styles.label}>
              <span>{tile.label}</span>
            </div>
            <div className={styles.value}>{tile.value}</div>
            <div className={styles.sub}>{error ? "خواندن کالاها ممکن نشد" : tile.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** One labelled fact inside an expanded row. */
function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="break-words text-xs text-foreground">{children}</p>
    </div>
  );
}

/** A watch model's specifications and its serial-numbered units. */
function WatchDetails({ model, units }: { model: Model; units: SerialUnit[] }) {
  const money = useMoney();
  const attributes = model.attributes;
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-sm font-semibold text-amber-950 dark:text-amber-200">مشخصات مدل</p>
        <div className="grid min-w-0 gap-x-4 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <Detail label="کد کالا">
            <span dir="ltr">{model.sku ?? "—"}</span>
          </Detail>
          <Detail label="رفرنس">
            <span dir="ltr">{attributes?.referenceNo ?? "—"}</span>
          </Detail>
          {attributes?.movement ? (
            <Detail label="نوع موتور">{MOVEMENT_LABELS[attributes.movement] ?? attributes.movement}</Detail>
          ) : null}
          {attributes?.caseMaterial ? <Detail label="جنس قاب">{attributes.caseMaterial}</Detail> : null}
          {attributes?.caseDiameterMm != null ? (
            <Detail label="قطر قاب">{formatQuantity(attributes.caseDiameterMm)} میلی‌متر</Detail>
          ) : null}
          {attributes?.caseDimensionsMm?.length ? (
            <Detail label="ابعاد قاب">
              {attributes.caseDimensionsMm.map((dimension) => formatQuantity(dimension)).join(" × ")} میلی‌متر
            </Detail>
          ) : null}
          {attributes?.caseColor ? <Detail label="رنگ قاب">{attributes.caseColor}</Detail> : null}
          {attributes?.caseShape ? <Detail label="شکل قاب">{attributes.caseShape}</Detail> : null}
          {attributes?.waterResistanceM != null ? (
            <Detail label="مقاومت در برابر آب">{formatQuantity(attributes.waterResistanceM)} متر</Detail>
          ) : null}
          {attributes?.dialColor ? <Detail label="رنگ صفحه">{attributes.dialColor}</Detail> : null}
          {attributes?.braceletMaterial ? <Detail label="جنس بند">{attributes.braceletMaterial}</Detail> : null}
          {attributes?.braceletColor ? <Detail label="رنگ بند">{attributes.braceletColor}</Detail> : null}
          {attributes?.claspType ? <Detail label="نوع قفل">{attributes.claspType}</Detail> : null}
          {attributes?.gender ? <Detail label="دسته‌بندی">{GENDER_LABELS[attributes.gender] ?? attributes.gender}</Detail> : null}
        </div>
      </div>

      <div>
        <p className="mb-2 text-sm font-semibold text-amber-950 dark:text-amber-200">دستگاه‌های سریال‌دار</p>
        {units.length === 0 ? (
          <p className="text-xs text-muted-foreground">دستگاهی برای این مدل ثبت نشده است.</p>
        ) : (
          <ul className="space-y-2">
            {units.map((unit) => (
              <li key={unit.id} className="min-w-0 rounded-lg border border-border bg-card p-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <bdi dir="ltr" className="break-all text-xs font-medium tabular-nums">
                    {unit.serialNumber}
                  </bdi>
                  <StatusBadge tone={statusTone(unit.status)}>{SERIAL_STATUS_LABELS[unit.status]}</StatusBadge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  بهای دستگاه: {unit.unitCost == null ? "تعیین نشده" : money.format(unit.unitCost)} · گارانتی:{" "}
                  {toPersianDigits(unit.warrantyMonths)} ماه
                  {unit.warrantyEnd ? ` · پایان: ${formatJalali(unit.warrantyEnd)}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** A weighted piece's accounting-adjacent facts. */
function PieceDetails({ piece }: { piece: WeightItem }) {
  const money = useMoney();
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
      <Detail label="عیار">{PURITY_LABELS[piece.purity]}</Detail>
      <Detail label="وزن خالص">{formatQuantity(piece.netWeight)} گرم</Detail>
      <Detail label="وزن ناخالص">{formatQuantity(piece.grossWeight)} گرم</Detail>
      <Detail label="وضعیت قطعه">
        {piece.isActive ? WEIGHT_ITEM_STATUS_LABELS[piece.status] : "غیرفعال"}
      </Detail>
      <Detail label="امانت‌گذار">{piece.consignorName ?? "—"}</Detail>
      <Detail label="بهای سنگ‌ها">{piece.stoneCost > 0 ? money.format(piece.stoneCost) : "تعیین نشده"}</Detail>
    </div>
  );
}
