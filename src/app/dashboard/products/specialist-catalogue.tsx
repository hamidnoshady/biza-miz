"use client";

/**
 * «لیست محصولات» for the specialist trades — a projection of the native
 * branch APIs (never a second product master), presented in the unified
 * Accounting catalogue board shared with `/accounting/menu` and the retail
 * trades.
 *
 * Each trade keeps its own API, row subject and fields:
 *   * watch — one row per model with the serial-numbered units registered
 *     under it in the active branch (available count, zero-unit models
 *     included); the drawer separates the model specification from serial /
 *     warranty facts;
 *   * jewelry — one row per weighted piece with its purity, weight and
 *     consignment facts.
 *
 * Reads are branch-scoped server-side; the effect re-runs on the shared
 * resource-identity generation so switching branch in place re-reads the list
 * instead of leaving the previous branch's rows (or an open detail drawer) on
 * screen, and the AbortController stops a late answer from the old branch from
 * overwriting the new one.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  CheckCircle2Icon,
  ClockIcon,
  LayersIcon,
  PackageIcon,
  PackageSearchIcon,
  PlusIcon,
  RefreshCwIcon,
  ScaleIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  WatchIcon,
} from "lucide-react";
import { V18Button } from "../v18/v18-ui";
import { useMoney } from "@/components/money/money-context";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { normalizeListSearch, pageWindow } from "@/lib/product-list";
import type { WatchItemAttributes } from "@/lib/watch-attributes-service";
import { api } from "../ui";
import { useResourceIdentityGeneration } from "../resource-identity";
import { PURITY_LABELS, WEIGHT_ITEM_STATUS_LABELS, type WeightItem } from "../jewelry/jewelry-manager";
import { SERIAL_STATUS_LABELS, type SerialUnit } from "../watch/watch-manager";
import {
  CatalogueChip,
  CatalogueChipGroup,
  CatalogueDrawer,
  CatalogueHeader,
  CatalogueKpiStrip,
  CatalogueKpiStripSkeleton,
  CataloguePanel,
  CataloguePill,
  CatalogueSearch,
  CatalogueSkeletonList,
  CatalogueState,
  CatalogueToolbar,
  type CatalogueMetricTile,
  type CataloguePillTone,
} from "../catalogue/catalogue-ui";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "../data-table";
import catalogueStyles from "../catalogue/catalogue.module.css";

interface Model {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  attributes: WatchItemAttributes | null;
}
type Catalogue =
  | { kind: "jewelry"; items: WeightItem[] }
  | { kind: "watch"; models: Model[]; units: SerialUnit[] };
type DrawerTab = "detail" | "units";
const PAGE_SIZE = 20;
const MOVEMENT_LABELS: Record<string, string> = {
  automatic: "اتوماتیک",
  quartz: "کوارتز",
  manual: "کوکی",
  solar: "سولار",
  kinetic: "کینتیک",
  smart: "هوشمند",
};
const GENDER_LABELS: Record<string, string> = {
  men: "مردانه",
  women: "زنانه",
  unisex: "یونیسکس",
};

function statusTone(status: string): CataloguePillTone {
  if (status === "in_stock") return "ok";
  if (status === "reserved") return "warn";
  if (status === "supplier_returned" || status === "written_off") return "bad";
  if (status === "sold") return "neutral";
  return "neutral";
}

export function SpecialistCatalogue({
  industry,
  canEdit,
  canEditProduct = false,
  canSeeCost: canSeeCostProp = false,
  locationName = null,
  helpSlot,
}: {
  industry: "jewelry" | "watch";
  canEdit: boolean;
  canEditProduct?: boolean;
  canSeeCost?: boolean;
  locationName?: string | null;
  helpSlot?: ReactNode;
}) {
  const [data, setData] = useState<Catalogue | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [canSeeCost, setCanSeeCost] = useState(canSeeCostProp);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState("");
  const [movement, setMovement] = useState("");
  const [consignment, setConsignment] = useState("");
  const [order, setOrder] = useState<"ascending" | "descending">("ascending");
  const [drawer, setDrawer] = useState<{ id: string; tab: DrawerTab } | null>(null);
  const money = useMoney();
  const identityGeneration = useResourceIdentityGeneration();
  const requestSeq = useRef(0);
  const lastIdentityRef = useRef<number | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(false);
    if (industry === "jewelry") {
      const response = await api<{ items?: WeightItem[]; canSeeCost?: boolean }>("/api/jewelry/items", { signal });
      if (signal?.aborted || seq !== requestSeq.current || response.aborted) return;
      if (!response.ok || !Array.isArray(response.data.items)) {
        setError(true);
      } else {
        const allowed = typeof response.data.canSeeCost === "boolean" ? response.data.canSeeCost : canSeeCostProp;
        setCanSeeCost(allowed);
        setData({
          kind: "jewelry",
          items: allowed
            ? response.data.items
            : response.data.items.map((item) => ({ ...item, unitCostPerGram: null, stoneCost: 0 })),
        });
        setLoadedAt(Date.now());
      }
    } else {
      const [models, units] = await Promise.all([
        api<{ items?: Model[]; canSeeCost?: boolean }>("/api/watch/items", { signal }),
        api<{ units?: SerialUnit[]; canSeeCost?: boolean }>("/api/watch/units", { signal }),
      ]);
      if (signal?.aborted || seq !== requestSeq.current || models.aborted || units.aborted) return;
      if (!models.ok || !units.ok || !Array.isArray(models.data.items) || !Array.isArray(units.data.units)) {
        setError(true);
      } else {
        const allowed =
          typeof units.data.canSeeCost === "boolean"
            ? units.data.canSeeCost
            : typeof models.data.canSeeCost === "boolean"
              ? models.data.canSeeCost
              : canSeeCostProp;
        setCanSeeCost(allowed);
        setData({
          kind: "watch",
          models: models.data.items,
          units: allowed
            ? units.data.units
            : units.data.units.map((unit) => ({ ...unit, unitCost: null })),
        });
        setLoadedAt(Date.now());
      }
    }
    if (seq === requestSeq.current) setLoading(false);
  }, [industry, canSeeCostProp]);


  useEffect(() => {
    const controller = new AbortController();
    // Branch switch: drop the old branch's rows and close its drawer before
    // the new read lands; the aborted response can no longer paint over it.
    if (lastIdentityRef.current !== identityGeneration) {
      lastIdentityRef.current = identityGeneration;
      setData(null);
      setLoadedAt(null);
    }
    setDrawer(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load, identityGeneration]);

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
        .filter((item) => {
          if (status && item.status !== status) return false;
          if (consignment === "owned" && (item.consignorId || item.consignorName)) return false;
          if (consignment === "consigned" && !(item.consignorId || item.consignorName)) return false;
          return normalizeListSearch(`${item.name} ${item.sku ?? ""} ${item.consignorName ?? ""}`).includes(needle);
        })
        .sort((a, b) => a.name.localeCompare(b.name, "fa") * (order === "ascending" ? 1 : -1));
    }
    return data.models
      .filter((model) => {
        const units = unitsByModel.get(model.id) ?? [];
        if (status && !units.some((unit) => unit.status === status)) return false;
        if (movement && model.attributes?.movement !== movement) return false;
        return normalizeListSearch(
          `${model.name} ${model.sku ?? ""} ${model.attributes?.referenceNo ?? ""} ${units.map((unit) => unit.serialNumber).join(" ")}`,
        ).includes(needle);
      })
      .sort((a, b) => a.name.localeCompare(b.name, "fa") * (order === "ascending" ? 1 : -1));
  }, [data, search, status, movement, consignment, order, unitsByModel]);

  const searching = search.trim().length > 0;
  const filtering = searching || status !== "" || movement !== "" || consignment !== "" || order !== "ascending";
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const pages = pageWindow(currentPage + 1, pageCount);
  const rangeStart = currentPage * PAGE_SIZE + 1;
  const rangeEnd = Math.min((currentPage + 1) * PAGE_SIZE, filtered.length);
  const total = data === null ? 0 : data.kind === "jewelry" ? data.items.length : data.models.length;
  const unitWord = industry === "watch" ? "مدل" : "قطعه";

  const description = loading
    ? "در حال خواندن کالاها…"
    : error
      ? "خواندن کالاها ممکن نشد"
      : filtering
        ? `${toPersianDigits(filtered.length)} نتیجه از ${toPersianDigits(total)} ${unitWord}`
        : `${toPersianDigits(filtered.length)} ${unitWord} در فهرست`;

  function clearFilters() {
    setSearch("");
    setStatus("");
    setMovement("");
    setConsignment("");
    setOrder("ascending");
    setPage(0);
  }

  const jewelryStatusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (data?.kind !== "jewelry") return counts;
    for (const piece of data.items) counts.set(piece.status, (counts.get(piece.status) ?? 0) + 1);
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

  const metrics = useMemo(() => {
    if (!data) return null;
    if (data.kind === "jewelry") {
      const netWeight = data.items.reduce((sum, piece) => sum + Number(piece.netWeight ?? 0), 0);
      return {
        kind: "jewelry" as const,
        total: data.items.length,
        inStock: data.items.filter((piece) => piece.status === "in_stock").length,
        consignment: data.items.filter((piece) => Boolean(piece.consignorId) || Boolean(piece.consignorName)).length,
        netWeightText: formatQuantity(String(netWeight)),
      };
    }
    const allUnits = data.units;
    const now = new Date();
    return {
      kind: "watch" as const,
      total: data.models.length,
      available: allUnits.filter((unit) => unit.status === "in_stock").length,
      warrantied: allUnits.filter((unit) => unit.warrantyEnd !== null && new Date(unit.warrantyEnd) >= now).length,
      noUnits: data.models.filter((model) => (unitsByModel.get(model.id) ?? []).length === 0).length,
    };
  }, [data, unitsByModel]);

  const tiles: CatalogueMetricTile[] = metrics
    ? metrics.kind === "jewelry"
      ? [
          {
            key: "total",
            label: "کل قطعات",
            value: `${toPersianDigits(metrics.total)} قطعه`,
            hint: "در فهرست شعبه",
            icon: PackageIcon,
          },
          {
            key: "in_stock",
            label: "موجود در ویترین",
            value: `${toPersianDigits(metrics.inStock)} قطعه`,
            hint: "آمادهٔ فروش",
            icon: CheckCircle2Icon,
            tone: "ok",
          },
          {
            key: "weight",
            label: "مجموع وزن خالص",
            value: `${metrics.netWeightText} گرم`,
            hint: "بر پایهٔ وزن خالص قطعات",
            icon: ScaleIcon,
          },
          {
            key: "consignment",
            label: "قطعات امانی",
            value: `${toPersianDigits(metrics.consignment)} قطعه`,
            hint: "با امانت‌گذار ثبت‌شده",
            icon: LayersIcon,
          },
        ]
      : [
          {
            key: "total",
            label: "کل مدل‌ها",
            value: `${toPersianDigits(metrics.total)} مدل`,
            hint: "در فهرست شعبه",
            icon: WatchIcon,
          },
          {
            key: "available",
            label: "سریال‌های موجود",
            value: `${toPersianDigits(metrics.available)} دستگاه`,
            hint: "آمادهٔ فروش",
            icon: CheckCircle2Icon,
            tone: "ok",
          },
          {
            key: "warrantied",
            label: "دارای گارانتی فعال",
            value: `${toPersianDigits(metrics.warrantied)} دستگاه`,
            hint: "تا امروز معتبر",
            icon: ShieldCheckIcon,
          },
          {
            key: "no_units",
            label: "مدل‌های بدون دستگاه",
            value: `${toPersianDigits(metrics.noUnits)} مدل`,
            hint: "هنوز سریالی ثبت نشده",
            icon: ClockIcon,
          },
        ]
    : [];

  const sync: { tone: "ready" | "loading" | "error"; label: string } = error
    ? { tone: "error", label: "ارتباط برقرار نشد" }
    : loading
      ? { tone: "loading", label: "در حال دریافت" }
      : {
          tone: "ready",
          label: `همگام${loadedAt ? ` · ${formatJalali(new Date(loadedAt), { withTime: true, timeZone: "Asia/Tehran" })}` : ""}`,
        };

  const drawerRow = drawer
    ? data?.kind === "watch"
      ? (data.models.find((model) => model.id === drawer.id) ?? null)
      : data?.kind === "jewelry"
        ? (data.items.find((piece) => piece.id === drawer.id) ?? null)
        : null
    : null;

  useEffect(() => {
    if (drawer && data && !drawerRow) setDrawer(null);
  }, [drawer, data, drawerRow]);

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${catalogueStyles.page}`}>
        <CatalogueHeader
          title="محصولات"
          description={
            industry === "watch"
              ? "مدل‌ها، واحدهای سریال‌دار، وضعیت فروش و گارانتی."
              : "قطعات شعبهٔ فعال، وزن و عیار، وضعیت فروش و امانت."
          }
          sync={sync}
          scope={
            <>
              <LayersIcon size={12} aria-hidden="true" />
              {locationName ? `${locationName} · شعبهٔ فعال` : "شعبهٔ فعال"}
            </>
          }
          actions={
            <>
              {canEdit ? (
                <Link className="v18-btn is-primary is-sm" href="/accounting/products/new">
                  <PlusIcon size={14} aria-hidden="true" />
                  {industry === "watch" ? "افزودن مدل" : "افزودن قطعه"}
                </Link>
              ) : null}
              <V18Button
                size="sm"
                icon={RefreshCwIcon}
                onClick={() => void load()}
                busy={loading}
                busyLabel="در حال دریافت…"
              >
                به‌روزرسانی
              </V18Button>
              {canEdit ? (
                <Link
                  className="v18-btn is-sm"
                  href={industry === "watch" ? "/accounting/watch" : "/accounting/jewelry"}
                >
                  مدیریت تخصصی {industry === "watch" ? "ساعت" : "طلا و جواهر"}
                </Link>
              ) : null}
              {helpSlot}
            </>
          }
        />

        {loading && !data ? (
          <CatalogueKpiStripSkeleton
            label={`در حال خواندن شاخص‌های ${industry === "watch" ? "ساعت" : "طلا و جواهر"}`}
          />
        ) : (
        <CatalogueKpiStrip
          ariaLabel={`شاخص‌های ${industry === "watch" ? "ساعت" : "طلا و جواهر"}`}
          loading={loading && !data}
          tiles={
            tiles.length > 0
              ? tiles
              : [
                  {
                    key: "total",
                    label: industry === "watch" ? "کل مدل‌ها" : "کل قطعات",
                    value: "—",
                    hint: error ? "خواندن کالاها ممکن نشد" : "در حال خواندن",
                    icon: PackageIcon,
                  },
                ]
          }
        />
        )}

        <CataloguePanel
          title={industry === "watch" ? "مدل‌های ساعت" : "قطعات طلا و جواهر"}
          titleId={`specialist-${industry}-title`}
          description={description}
          count={
            data
              ? `${toPersianDigits(filtered.length)} ${unitWord}`
              : "—"
          }
          footerNote={
            industry === "watch"
              ? "سریال و گارانتی در سطح هر واحد ثبت می‌شوند."
              : "وضعیت فروش و امانت هر قطعه جداگانه ثبت می‌شود."
          }
          footerCount={
            filtered.length > 0
              ? `نمایش ${toPersianDigits(rangeStart)} تا ${toPersianDigits(rangeEnd)} از ${toPersianDigits(filtered.length)}`
              : ""
          }
          toolbar={
            <CatalogueToolbar
              start={
                <>
                  <CatalogueSearch
                    value={search}
                    onChange={(value) => {
                      setSearch(value);
                      setPage(0);
                    }}
                    placeholder={
                      industry === "watch"
                        ? "جستجوی مدل، کد یا شماره سریال…"
                        : "جستجوی نام، کد یا امانت‌گذار…"
                    }
                    label={industry === "watch" ? "جستجوی مدل، کد یا سریال" : "جستجوی نام، کد یا امانت‌گذار"}
                  />
                  {industry === "jewelry" ? (
                    <CatalogueChipGroup label="فیلتر وضعیت قطعه">
                      <CatalogueChip
                        selected={status === ""}
                        onClick={() => {
                          setStatus("");
                          setPage(0);
                        }}
                        count={data?.kind === "jewelry" ? data.items.length : 0}
                      >
                        همه
                      </CatalogueChip>
                      {Object.entries(WEIGHT_ITEM_STATUS_LABELS).map(([key, label]) => (
                        <CatalogueChip
                          key={key}
                          selected={status === key}
                          onClick={() => {
                            setStatus(key);
                            setPage(0);
                          }}
                          count={jewelryStatusCounts.get(key) ?? 0}
                        >
                          {label}
                        </CatalogueChip>
                      ))}
                    </CatalogueChipGroup>
                  ) : (
                    <CatalogueChipGroup label="فیلتر نوع موتور">
                      <CatalogueChip
                        selected={movement === ""}
                        onClick={() => {
                          setMovement("");
                          setPage(0);
                        }}
                        count={data?.kind === "watch" ? data.models.length : 0}
                      >
                        همه
                      </CatalogueChip>
                      {Object.entries(MOVEMENT_LABELS).map(([key, label]) => (
                        <CatalogueChip
                          key={key}
                          selected={movement === key}
                          onClick={() => {
                            setMovement(key);
                            setPage(0);
                          }}
                          count={movementCounts.get(key) ?? 0}
                        >
                          {label}
                        </CatalogueChip>
                      ))}
                    </CatalogueChipGroup>
                  )}
                </>
              }
              end={
                <>
                  {industry === "jewelry" ? (
                    <select
                      className={catalogueStyles.select}
                      value={consignment}
                      onChange={(event) => {
                        setConsignment(event.target.value);
                        setPage(0);
                      }}
                      aria-label="فیلتر نوع مالکیت"
                    >
                      <option value="">همهٔ انواع ثبت</option>
                      <option value="owned">ملکی</option>
                      <option value="consigned">امانی</option>
                    </select>
                  ) : (
                    <select
                      className={catalogueStyles.select}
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
                  )}
                  <select
                    className={catalogueStyles.select}
                    value={order}
                    onChange={(event) => {
                      setOrder(event.target.value as "ascending" | "descending");
                      setPage(0);
                    }}
                    aria-label="ترتیب نام"
                  >
                    <option value="ascending">نام، صعودی</option>
                    <option value="descending">نام، نزولی</option>
                  </select>
                  {filtering ? (
                    <V18Button size="sm" variant="ghost" onClick={clearFilters}>
                      پاک‌کردن فیلترها
                    </V18Button>
                  ) : null}
                </>
              }
            />
          }
        >
          {loading && !data ? (
            <CatalogueSkeletonList rows={6} label="در حال خواندن کالاها" />
          ) : error ? (
            <CatalogueState
              tone="error"
              role="alert"
              icon={TriangleAlertIcon}
              title="فهرست دریافت نشد؛ اتصال و دسترسی را بررسی کنید."
              action={
                <V18Button size="sm" icon={RefreshCwIcon} onClick={() => void load()}>
                  تلاش دوباره
                </V18Button>
              }
            />
          ) : filtered.length === 0 ? (
            data && total > 0 && filtering ? (
              <CatalogueState
                icon={PackageSearchIcon}
                title="موردی مطابق جستجو پیدا نشد."
                action={
                  <V18Button size="sm" onClick={clearFilters}>
                    پاک کردن فیلترها
                  </V18Button>
                }
              >
                عبارت جستجو یا وضعیت را تغییر دهید.
              </CatalogueState>
            ) : (
              <CatalogueState icon={PackageIcon} title="هنوز کالایی در این شعبه ثبت نشده است." />
            )
          ) : (
            <>
              <DataTable
                caption={industry === "watch" ? "مدل‌های ساعت و دستگاه‌های سریال‌دار" : "قطعات طلا و جواهر"}
                frame={false}
                className={catalogueStyles.tableWrap}
                tableClassName={catalogueStyles.table}
              >
                <DataTableHead>
                  <Th>{industry === "watch" ? "مدل و کد" : "قطعه و کد"}</Th>
                  <Th>{industry === "watch" ? "سریال‌ها و گارانتی" : "وزن خالص و عیار"}</Th>
                  <Th>{industry === "watch" ? "وضعیت فروش" : "وضعیت و امانت"}</Th>
                  <Th aria-label="عملیات">عملیات</Th>
                </DataTableHead>
                <DataTableBody>
                  {visible.map((row) => {
                    const isWatch = data?.kind === "watch";
                    const model = isWatch ? (row as Model) : null;
                    const piece = !isWatch ? (row as WeightItem) : null;
                    const units = model ? (unitsByModel.get(model.id) ?? []) : [];
                    const available = units.filter((unit) => unit.status === "in_stock").length;
                    const open = drawer?.id === row.id;
                    return (
                      <DataTableRow key={row.id} selected={open}>
                        <Td>
                          <div className={catalogueStyles.identity}>
                            <span className={catalogueStyles.itemIcon} aria-hidden="true">
                              {isWatch ? <WatchIcon size={16} /> : <LayersIcon size={16} />}
                            </span>
                            <div className={catalogueStyles.identityCopy}>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <button
                                  type="button"
                                  className={catalogueStyles.rowTitle}
                                  onClick={() => setDrawer({ id: row.id, tab: "detail" })}
                                >
                                  {row.name}
                                </button>
                                {piece && !piece.isActive ? <CataloguePill tone="neutral">غیرفعال</CataloguePill> : null}
                                {model && !model.isActive ? <CataloguePill tone="neutral">غیرفعال</CataloguePill> : null}
                              </div>
                              <div className={catalogueStyles.subline}>
                                <bdi dir="ltr" className={catalogueStyles.monocode}>
                                  {row.sku ?? "بدون کد کالا"}
                                </bdi>
                                {model?.attributes?.referenceNo ? (
                                  <span>
                                    رفرنس{" "}
                                    <bdi dir="ltr" className="tabular-nums">
                                      {model.attributes.referenceNo}
                                    </bdi>
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </Td>
                        <Td>
                          {piece ? (
                            <div>
                              <span className={catalogueStyles.dataMain}>
                                {formatQuantity(piece.netWeight)} گرم
                              </span>
                              <span className={catalogueStyles.subline}>
                                <CataloguePill tone="neutral">{PURITY_LABELS[piece.purity]}</CataloguePill>
                                <span>ناخالص {formatQuantity(piece.grossWeight)} گرم</span>
                              </span>
                            </div>
                          ) : (
                            <div>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <CataloguePill tone={available > 0 ? "ok" : "neutral"} icon={available > 0 ? "check" : undefined}>
                                  {toPersianDigits(available)} دستگاه موجود
                                </CataloguePill>
                              </div>
                              <span className={catalogueStyles.subline}>
                                از {toPersianDigits(units.length)} دستگاه ثبت‌شده
                              </span>
                              {(() => {
                                const warrantyEnd = units.find((unit) => unit.warrantyEnd)?.warrantyEnd;
                                return warrantyEnd ? (
                                  <span className={catalogueStyles.subline}>
                                    گارانتی تا {formatJalali(warrantyEnd, { timeZone: "Asia/Tehran" })}
                                  </span>
                                ) : null;
                              })()}
                            </div>
                          )}
                        </Td>
                        <Td>
                          {piece ? (
                            <div className={catalogueStyles.statusStack}>
                              <CataloguePill tone={statusTone(piece.status)}>
                                {WEIGHT_ITEM_STATUS_LABELS[piece.status]}
                              </CataloguePill>
                              <span className="text-xs text-muted-foreground">
                                {piece.consignorName ? `امانی: ${piece.consignorName}` : "ملکی"}
                              </span>
                            </div>
                          ) : (
                            <div className={catalogueStyles.statusStack}>
                              {units.length === 0 ? (
                                <CataloguePill tone="neutral">بدون دستگاه</CataloguePill>
                              ) : (
                                statusSummary(units).map(([key, count]) => (
                                  <CataloguePill key={key} tone={statusTone(key)}>
                                    {SERIAL_STATUS_LABELS[key as keyof typeof SERIAL_STATUS_LABELS] ?? key}: {toPersianDigits(count)}
                                  </CataloguePill>
                                ))
                              )}
                            </div>
                          )}
                        </Td>
                        <Td>
                          <div className={catalogueStyles.rowActions}>
                            <V18Button
                              size="sm"
                              aria-expanded={open}
                              aria-controls={`specialist-drawer-${row.id}`}
                              onClick={() => setDrawer({ id: row.id, tab: "detail" })}
                            >
                              جزئیات
                            </V18Button>
                          </div>
                        </Td>
                      </DataTableRow>
                    );
                  })}
                </DataTableBody>
              </DataTable>
              {filtered.length > 0 ? (
                <nav aria-label="صفحه‌بندی فهرست کالاها" className={catalogueStyles.panelFoot}>
                  <p>
                    نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از {toPersianDigits(filtered.length)}{" "}
                    {unitWord}
                  </p>
                  <div className="flex items-center gap-1">
                    <V18Button
                      size="sm"
                      variant="ghost"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                      aria-label="صفحهٔ قبل"
                    >
                      ›
                    </V18Button>
                    {pages.map((pageNumber) => {
                      const active = pageNumber - 1 === currentPage;
                      return (
                        <V18Button
                          key={pageNumber}
                          size="sm"
                          variant={active ? "soft" : "ghost"}
                          aria-label={`صفحهٔ ${toPersianDigits(pageNumber)}`}
                          aria-current={active ? "page" : undefined}
                          onClick={() => setPage(pageNumber - 1)}
                        >
                          {toPersianDigits(pageNumber)}
                        </V18Button>
                      );
                    })}
                    <V18Button
                      size="sm"
                      variant="ghost"
                      disabled={currentPage >= pageCount - 1}
                      onClick={() => setPage(currentPage + 1)}
                      aria-label="صفحهٔ بعد"
                    >
                      ‹
                    </V18Button>
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </CataloguePanel>

        {drawer && drawerRow ? (
          <CatalogueDrawer
            open
            onClose={() => setDrawer(null)}
            title={drawerRow.name}
            subtitle={`کد ${drawerRow.sku ?? "—"}`}
            tabs={[
              { key: "detail" as DrawerTab, label: industry === "watch" ? "مدل ساعت" : "مشخصات قطعه" },
              { key: "units" as DrawerTab, label: industry === "watch" ? "سریال و گارانتی" : "وضعیت و امانت" },
            ]}
            activeTab={drawer.tab}
            onTabChange={(tab) => setDrawer({ id: drawer.id, tab })}
            idPrefix={`specialist-drawer-${drawer.id}`}
            footer={
              <div className={catalogueStyles.drawerFooter}>
                <div className={catalogueStyles.drawerFooterGroup}>
                  <V18Button size="sm" variant="ghost" onClick={() => setDrawer(null)}>
                    بستن
                  </V18Button>
                  {canEditProduct ? (
                    <Link className="v18-btn is-sm" href={`/accounting/products/${encodeURIComponent(drawerRow.id)}`}>
                      جزئیات محصول
                    </Link>
                  ) : null}
                </div>
              </div>
            }
          >
            <div className={catalogueStyles.drawerStack}>
              {data?.kind === "watch" ? (
                drawerRow === null ? null : (
                  <>
                    {drawer.tab === "detail" ? <WatchModelDetails model={drawerRow as Model} /> : null}
                    <section aria-label="واحدهای سریال‌دار" className={catalogueStyles.drawerStack}>
                      <h3 className="text-sm font-semibold">واحدهای سریال‌دار</h3>
                      <WatchUnitsDetails
                        units={unitsByModel.get(drawerRow.id) ?? []}
                        canSeeCost={canSeeCost}
                        money={money}
                      />
                    </section>
                  </>
                )
              ) : drawer.tab === "detail" ? (
                <PieceDetails piece={drawerRow as WeightItem} canSeeCost={canSeeCost} money={money} />
              ) : (
                <PieceOwnership piece={drawerRow as WeightItem} />
              )}
            </div>
          </CatalogueDrawer>
        ) : null}
      </div>
    </div>
  );
}

function statusSummary(units: SerialUnit[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const unit of units) counts.set(unit.status, (counts.get(unit.status) ?? 0) + 1);
  return [...counts.entries()];
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={catalogueStyles.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function WatchModelDetails({ model }: { model: Model }) {
  const attributes = model.attributes;
  return (
    <dl className={catalogueStyles.facts}>
      <Fact label="کد کالا">
        <span dir="ltr">{model.sku ?? "—"}</span>
      </Fact>
      <Fact label="رفرنس">
        <span dir="ltr">{attributes?.referenceNo ?? "—"}</span>
      </Fact>
      {attributes?.movement ? (
        <Fact label="نوع موتور">{MOVEMENT_LABELS[attributes.movement] ?? attributes.movement}</Fact>
      ) : null}
      {attributes?.caseMaterial ? <Fact label="جنس قاب">{attributes.caseMaterial}</Fact> : null}
      {attributes?.caseDiameterMm != null ? (
        <Fact label="قطر قاب">{formatQuantity(attributes.caseDiameterMm)} میلی‌متر</Fact>
      ) : null}
      {attributes?.caseDimensionsMm?.length ? (
        <Fact label="ابعاد قاب">
          {attributes.caseDimensionsMm.map((dimension) => formatQuantity(dimension)).join(" × ")} میلی‌متر
        </Fact>
      ) : null}
      {attributes?.caseColor ? <Fact label="رنگ قاب">{attributes.caseColor}</Fact> : null}
      {attributes?.caseShape ? <Fact label="شکل قاب">{attributes.caseShape}</Fact> : null}
      {attributes?.waterResistanceM != null ? (
        <Fact label="مقاومت در برابر آب">{formatQuantity(attributes.waterResistanceM)} متر</Fact>
      ) : null}
      {attributes?.dialColor ? <Fact label="رنگ صفحه">{attributes.dialColor}</Fact> : null}
      {attributes?.braceletMaterial ? <Fact label="جنس بند">{attributes.braceletMaterial}</Fact> : null}
      {attributes?.braceletColor ? <Fact label="رنگ بند">{attributes.braceletColor}</Fact> : null}
      {attributes?.claspType ? <Fact label="نوع قفل">{attributes.claspType}</Fact> : null}
      {attributes?.gender ? (
        <Fact label="دسته‌بندی">{GENDER_LABELS[attributes.gender] ?? attributes.gender}</Fact>
      ) : null}
      <Fact label="وضعیت مدل">{model.isActive ? "فعال" : "غیرفعال"}</Fact>
    </dl>
  );
}

function WatchUnitsDetails({
  units,
  canSeeCost,
  money,
}: {
  units: SerialUnit[];
  canSeeCost: boolean;
  money: ReturnType<typeof useMoney>;
}) {
  return (
    <div className={catalogueStyles.drawerStack}>
      {units.length === 0 ? (
        <p className={catalogueStyles.note}>دستگاهی برای این مدل ثبت نشده است.</p>
      ) : (
        <ul className="space-y-2">
          {units.map((unit) => (
            <li key={unit.id} className={catalogueStyles.note}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <bdi dir="ltr" className="break-all text-xs font-medium tabular-nums">
                  {unit.serialNumber}
                </bdi>
                <CataloguePill tone={statusTone(unit.status)}>{SERIAL_STATUS_LABELS[unit.status]}</CataloguePill>
              </div>
              <p className="mt-1 text-xs">
                {unit.unitCost == null ? (
                  <>بهای دستگاه: تعیین نشده · </>
                ) : canSeeCost ? (
                  <>بهای دستگاه: {money.format(unit.unitCost)} · </>
                ) : null}
                گارانتی: {toPersianDigits(unit.warrantyMonths)} ماه
                {unit.warrantyEnd ? ` · پایان: ${formatJalali(unit.warrantyEnd, { timeZone: "Asia/Tehran" })}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PieceDetails({
  piece,
  canSeeCost,
  money,
}: {
  piece: WeightItem;
  canSeeCost: boolean;
  money: ReturnType<typeof useMoney>;
}) {
  return (
    <dl className={catalogueStyles.facts}>
      <Fact label="کد کالا">
        <span dir="ltr">{piece.sku ?? "—"}</span>
      </Fact>
      <Fact label="عیار">{PURITY_LABELS[piece.purity]}</Fact>
      <Fact label="وزن خالص">{formatQuantity(piece.netWeight)} گرم</Fact>
      <Fact label="وزن ناخالص">{formatQuantity(piece.grossWeight)} گرم</Fact>
      <Fact label="وضعیت قطعه">{piece.isActive ? WEIGHT_ITEM_STATUS_LABELS[piece.status] : "غیرفعال"}</Fact>
      {canSeeCost ? (
        <>
          <Fact label="بهای هر گرم">{piece.unitCostPerGram ? money.format(Number(piece.unitCostPerGram)) : "تعیین نشده"}</Fact>
          <Fact label="بهای سنگ‌ها">{piece.stoneCost > 0 ? money.format(piece.stoneCost) : "تعیین نشده"}</Fact>
        </>
      ) : null}
    </dl>
  );
}

function PieceOwnership({ piece }: { piece: WeightItem }) {
  const consigned = Boolean(piece.consignorId) || Boolean(piece.consignorName);
  return (
    <dl className={catalogueStyles.facts}>
      <Fact label="وضعیت فروش">{WEIGHT_ITEM_STATUS_LABELS[piece.status]}</Fact>
      <Fact label="وضعیت قطعه">{piece.isActive ? "فعال" : "غیرفعال"}</Fact>
      <Fact label="نوع مالکیت">{consigned ? "امانی" : "ملکی"}</Fact>
      <Fact label="امانت‌گذار">{piece.consignorName ?? "—"}</Fact>
    </dl>
  );
}
