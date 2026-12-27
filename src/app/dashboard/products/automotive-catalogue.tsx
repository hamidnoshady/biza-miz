"use client";

/**
 * «لیست محصولات» for the automotive trade — the unified Accounting catalogue
 * board projected over the dealership's existing vehicle APIs.
 *
 * The board shows each physical car with its stock number / VIN / chassis
 * identifiers and derived availability, while every cost and margin figure
 * stays behind `vehicles.cost_view` (the list and detail APIs already redact
 * those fields server-side; the drawer renders them only when the response
 * says the caller may see cost). Write workflows — acquire, edit, price,
 * reserve, sell, trade in, expenses — stay in the full showroom workspace at
 * `/accounting/automotive`, which the header and drawer link to directly.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  BanknoteIcon,
  CarIcon,
  CheckCircle2Icon,
  LayersIcon,
  PackageIcon,
  PackageSearchIcon,
  PlusIcon,
  RefreshCwIcon,
  TagIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { normalizeListSearch, pageWindow } from "@/lib/product-list";
import {
  VEHICLE_CONDITION_LABELS,
  VEHICLE_STATE_LABELS,
  type VehicleState,
} from "@/lib/automotive";
import {
  availabilityForVehicle,
  type VehicleAvailability,
} from "@/lib/automotive-board";
import { api } from "../ui";
import { useResourceIdentityGeneration } from "../resource-identity";
import { V18Button } from "../v18/v18-ui";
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

interface VehicleListItemDto {
  serialId: string;
  stockNumber: string;
  displayName: string;
  make: string;
  model: string;
  trim: string | null;
  modelYear: number | null;
  condition: "new" | "used";
  mileageKm: number | null;
  state: VehicleState;
  locationId: string;
  locationName: string | null;
  purchaseCostRial?: number;
  effectiveCostRial?: number;
  askingPriceRial: number;
  minimumPriceRial?: number | null;
  potentialMarginRial?: number;
  acquiredOn: string;
  daysInStock: number;
  vin: string | null;
  chassisNumber: string | null;
  plateNumber: string | null;
  reservedForName: string | null;
  reservedForCustomerId: string | null;
  reservedDepositRial: number;
  reservedUntil: string | null;
  soldOn: string | null;
  soldPriceRial: number | null;
}

interface VehicleListResponseDto {
  total: number;
  vehicles: VehicleListItemDto[];
  canSeeCost?: boolean;
  locations?: { id: string; name: string }[];
  activeLocationId?: string | null;
  error?: string;
  message?: string;
}

interface VehicleDetailDto extends VehicleListItemDto {
  itemId: string;
  engineNumber?: string | null;
  bodyType?: string | null;
  transmission?: string | null;
  fuelType?: string | null;
  engineSpec?: string | null;
  drivetrain?: string | null;
  exteriorColor?: string | null;
  interiorColor?: string | null;
  registrationDate?: string | null;
}

interface VehicleDetailResponseDto {
  vehicle?: VehicleDetailDto;
  canSeeCost?: boolean;
  error?: string;
  message?: string;
}

type StatusFilter = "all" | VehicleAvailability;
type DrawerTab = "detail" | "status";
const PAGE_SIZE = 20;

const AVAILABILITY_LABEL: Record<VehicleAvailability, string> = {
  available: "موجود",
  reserved: "رزروشده",
  sold: "فروخته‌شده",
  unavailable: "غیرقابل عرضه",
};

const AVAILABILITY_TONE: Record<VehicleAvailability, CataloguePillTone> = {
  available: "ok",
  reserved: "warn",
  sold: "neutral",
  unavailable: "bad",
};

function availabilityOf(vehicle: VehicleListItemDto): VehicleAvailability {
  return availabilityForVehicle({
    state: vehicle.state,
    hasActiveReservation: vehicle.reservedForCustomerId != null,
  });
}

async function fetchAllVehicles(
  signal: AbortSignal,
): Promise<{ ok: boolean; data: VehicleListResponseDto; aborted: boolean }> {
  const vehicles: VehicleListItemDto[] = [];
  let offset = 0;
  let last: VehicleListResponseDto = { total: 0, vehicles: [] };
  for (let guard = 0; guard < 200; guard += 1) {
    const params = new URLSearchParams({ limit: "500", offset: String(offset) });
    const page = await api<VehicleListResponseDto>(`/api/automotive/vehicles?${params.toString()}`, { signal });
    if (page.aborted || signal.aborted) return { ok: false, data: last, aborted: true };
    if (!page.ok || !Array.isArray(page.data.vehicles)) {
      return { ok: false, data: page.data, aborted: false };
    }
    last = page.data;
    vehicles.push(...page.data.vehicles);
    offset += page.data.vehicles.length;
    if (page.data.vehicles.length === 0 || offset >= page.data.total) break;
  }
  return { ok: true, data: { ...last, vehicles }, aborted: false };
}

export function AutomotiveCatalogue({
  canCreate,
  canEditProduct = false,
  canSeeCost: canSeeCostProp,
  locationName,
  helpSlot,
}: {
  canCreate: boolean;
  canEditProduct?: boolean;
  canSeeCost: boolean;
  locationName: string | null;
  helpSlot?: ReactNode;
}) {
  const [vehicles, setVehicles] = useState<VehicleListItemDto[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [canSeeCost, setCanSeeCost] = useState(canSeeCostProp);
  const [activeLocationName, setActiveLocationName] = useState<string | null>(locationName);
  const [reloadKey, setReloadKey] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [condition, setCondition] = useState<"all" | "new" | "used">("all");
  const [order, setOrder] = useState<"recent" | "price_asc" | "price_desc" | "name">("recent");
  const [page, setPage] = useState(0);
  const [drawer, setDrawer] = useState<{ id: string; tab: DrawerTab } | null>(null);
  const identityGeneration = useResourceIdentityGeneration();
  const lastIdentityRef = useRef<string | null>(null);
  const money = useMoney();

  useEffect(() => {
    const identityKey = String(identityGeneration);
    const identityChanged = lastIdentityRef.current !== identityKey;
    lastIdentityRef.current = identityKey;
    if (identityChanged) {
      setVehicles(null);
      setDrawer(null);
    }
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLoadError(false);
    void fetchAllVehicles(signal).then((result) => {
      if (result.aborted || signal.aborted) return;
      if (!result.ok) {
        setLoadError(true);
        setLoading(false);
        return;
      }
      const allowed = typeof result.data.canSeeCost === "boolean" ? result.data.canSeeCost : canSeeCostProp;
      setCanSeeCost(allowed);
      setVehicles(
        allowed
          ? result.data.vehicles
          : result.data.vehicles.map((vehicle) => ({
              ...vehicle,
              purchaseCostRial: undefined,
              effectiveCostRial: undefined,
              potentialMarginRial: undefined,
              minimumPriceRial: undefined,
            })),
      );
      const locations = result.data.locations ?? [];
      const active = locations.find((location) => location.id === result.data.activeLocationId);
      setActiveLocationName(active?.name ?? locationName);
      setLoadedAt(Date.now());
      setLoading(false);
    });
    return () => controller.abort();
  }, [identityGeneration, reloadKey, canSeeCostProp, locationName]);

  const searchIndex = useMemo(() => {
    if (!vehicles) return null;
    return vehicles.map((vehicle) => ({
      vehicle,
      haystack: normalizeListSearch(
        [
          vehicle.displayName,
          vehicle.stockNumber,
          vehicle.vin ?? "",
          vehicle.chassisNumber ?? "",
          vehicle.plateNumber ?? "",
          vehicle.make,
          vehicle.model,
          vehicle.trim ?? "",
        ].join(" "),
      ),
    }));
  }, [vehicles]);

  const needle = normalizeListSearch(search);
  const filtered = useMemo(() => {
    if (!vehicles || !searchIndex) return null;
    return searchIndex
      .filter(({ vehicle, haystack }) => {
        if (needle && !haystack.includes(needle)) return false;
        if (statusFilter !== "all" && availabilityOf(vehicle) !== statusFilter) return false;
        if (condition !== "all" && vehicle.condition !== condition) return false;
        return true;
      })
      .map(({ vehicle }) => vehicle);
  }, [vehicles, searchIndex, needle, statusFilter, condition]);

  const sorted = useMemo(() => {
    if (!filtered) return null;
    const rows = [...filtered];
    if (order === "price_asc") rows.sort((a, b) => a.askingPriceRial - b.askingPriceRial);
    else if (order === "price_desc") rows.sort((a, b) => b.askingPriceRial - a.askingPriceRial);
    else if (order === "name") rows.sort((a, b) => a.displayName.localeCompare(b.displayName, "fa"));
    else rows.sort((a, b) => b.daysInStock - a.daysInStock);
    return rows;
  }, [filtered, order]);

  useEffect(() => setPage(0), [search, statusFilter, condition, order]);

  const counts = useMemo(() => {
    const map: Record<StatusFilter, number> = { all: 0, available: 0, reserved: 0, sold: 0, unavailable: 0 };
    for (const vehicle of vehicles ?? []) {
      map.all += 1;
      map[availabilityOf(vehicle)] += 1;
    }
    return map;
  }, [vehicles]);

  const pageCount = sorted ? Math.max(1, Math.ceil(sorted.length / PAGE_SIZE)) : 1;
  const safePage = Math.min(page, pageCount - 1);
  const rows = sorted?.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE) ?? [];
  const pages = pageWindow(safePage + 1, pageCount);
  const rangeStart = safePage * PAGE_SIZE + 1;
  const rangeEnd = sorted ? Math.min((safePage + 1) * PAGE_SIZE, sorted.length) : 0;
  const filtering = needle.length > 0 || statusFilter !== "all" || condition !== "all" || order !== "recent";

  const sync: { tone: "ready" | "loading" | "error"; label: string } = loadError
    ? { tone: "error", label: "ارتباط برقرار نشد" }
    : loading
      ? { tone: "loading", label: "در حال دریافت" }
      : {
          tone: "ready",
          label: `همگام${loadedAt ? ` · ${formatJalali(new Date(loadedAt), { withTime: true, timeZone: "Asia/Tehran" })}` : ""}`,
        };

  const tiles: CatalogueMetricTile[] = vehicles
    ? [
        {
          key: "total",
          label: "کل خودروها",
          value: `${toPersianDigits(counts.all)} خودرو`,
          hint: "در فهرست شعبه",
          icon: PackageIcon,
          active: statusFilter === "all",
          onClick: () => setStatusFilter("all"),
        },
        {
          key: "available",
          label: "موجود",
          value: `${toPersianDigits(counts.available)} خودرو`,
          hint: "آمادهٔ فروش",
          icon: CheckCircle2Icon,
          tone: "ok",
          active: statusFilter === "available",
          onClick: () => setStatusFilter(statusFilter === "available" ? "all" : "available"),
        },
        {
          key: "reserved",
          label: "رزروشده",
          value: `${toPersianDigits(counts.reserved)} خودرو`,
          hint: "در انتظار تکمیل فروش",
          icon: TagIcon,
          tone: counts.reserved > 0 ? "warn" : undefined,
          active: statusFilter === "reserved",
          onClick: () => setStatusFilter(statusFilter === "reserved" ? "all" : "reserved"),
        },
        {
          key: "sold",
          label: "فروخته‌شده",
          value: `${toPersianDigits(counts.sold)} خودرو`,
          hint: "فروش ثبت شده",
          icon: BanknoteIcon,
          active: statusFilter === "sold",
          onClick: () => setStatusFilter(statusFilter === "sold" ? "all" : "sold"),
        },
      ]
    : [];

  const drawerRow = drawer ? (vehicles?.find((vehicle) => vehicle.serialId === drawer.id) ?? null) : null;
  useEffect(() => {
    if (drawer && vehicles && !drawerRow) setDrawer(null);
  }, [drawer, vehicles, drawerRow]);

  const description =
    filtered === null
      ? loadError
        ? "خواندن خودروها ممکن نشد"
        : "در حال خواندن خودروها…"
      : filtering
        ? `${toPersianDigits(filtered.length)} نتیجه از ${toPersianDigits(vehicles?.length ?? 0)} خودرو`
        : `${toPersianDigits(filtered.length)} خودرو در فهرست`;

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setCondition("all");
    setOrder("recent");
  }

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${catalogueStyles.page}`}>
        <CatalogueHeader
          title="محصولات"
          description="خودروها، کارکرد، قیمت پیشنهادی فروش و وضعیت هر خودرو."
          sync={sync}
          scope={
            <>
              <LayersIcon size={12} aria-hidden="true" />
              {activeLocationName ? `${activeLocationName} · شعبهٔ فعال` : "شعبهٔ فعال"}
            </>
          }
          actions={
            <>
              {canCreate ? (
                <Link className="v18-btn is-primary is-sm" href="/accounting/products/new">
                  <PlusIcon size={14} aria-hidden="true" />
                  افزودن خودرو
                </Link>
              ) : null}
              <Link className="v18-btn is-sm" href="/accounting/automotive">
                مدیریت جامع نمایشگاه
              </Link>
              <V18Button
                size="sm"
                icon={RefreshCwIcon}
                onClick={() => setReloadKey((key) => key + 1)}
                busy={loading}
                busyLabel="در حال دریافت…"
              >
                به‌روزرسانی
              </V18Button>
              {helpSlot}
            </>
          }
        />

        {loading && !vehicles ? (
          <CatalogueKpiStripSkeleton label="در حال خواندن شاخص‌های موجودی نمایشگاه" />
        ) : (
        <CatalogueKpiStrip
          ariaLabel="شاخص‌های موجودی نمایشگاه"
          loading={loading && !vehicles}
          tiles={
            tiles.length > 0
              ? tiles
              : [
                  {
                    key: "total",
                    label: "کل خودروها",
                    value: "—",
                    hint: loadError ? "خواندن خودروها ممکن نشد" : "در حال خواندن",
                    icon: CarIcon,
                  },
                ]
          }
        />
        )}

        <CataloguePanel
          title="موجودی نمایشگاه"
          titleId="automotive-catalogue-title"
          description={description}
          count={filtered ? `${toPersianDigits(filtered.length)} خودرو` : "—"}
          footerNote="قیمت فروش و اطلاعات هزینه تابع مجوزهای جداگانه‌اند."
          footerCount={
            filtered && filtered.length > 0
              ? `نمایش ${toPersianDigits(rangeStart)} تا ${toPersianDigits(rangeEnd)} از ${toPersianDigits(filtered.length)}`
              : ""
          }
          toolbar={
            <CatalogueToolbar
              start={
                <>
                  <CatalogueSearch
                    value={search}
                    onChange={setSearch}
                    placeholder="جستجوی خودرو، کد یا شماره شاسی…"
                    label="جستجوی خودرو"
                  />
                  <CatalogueChipGroup label="فیلتر وضعیت خودرو">
                    {(["all", "available", "reserved", "sold"] as const).map((key) => (
                      <CatalogueChip
                        key={key}
                        selected={statusFilter === key}
                        onClick={() => setStatusFilter(key)}
                        count={vehicles ? counts[key] : undefined}
                      >
                        {key === "all" ? "همه" : AVAILABILITY_LABEL[key]}
                      </CatalogueChip>
                    ))}
                  </CatalogueChipGroup>
                </>
              }
              end={
                <>
                  <select
                    className={catalogueStyles.select}
                    value={condition}
                    onChange={(event) => setCondition(event.target.value as "all" | "new" | "used")}
                    aria-label="فیلتر نوع خودرو"
                  >
                    <option value="all">همهٔ انواع</option>
                    <option value="new">نو</option>
                    <option value="used">کارکرده</option>
                  </select>
                  <select
                    className={catalogueStyles.select}
                    value={order}
                    onChange={(event) =>
                      setOrder(event.target.value as "recent" | "price_asc" | "price_desc" | "name")
                    }
                    aria-label="مرتب‌سازی خودروها"
                  >
                    <option value="recent">بیشترین روز در انبار</option>
                    <option value="name">نام، صعودی</option>
                    <option value="price_asc">قیمت، صعودی</option>
                    <option value="price_desc">قیمت، نزولی</option>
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
          {loading && !vehicles ? (
            <CatalogueSkeletonList rows={6} label="در حال خواندن خودروها" />
          ) : loadError ? (
            <CatalogueState
              tone="error"
              role="alert"
              icon={TriangleAlertIcon}
              title="فهرست خودروها دریافت نشد؛ اتصال و دسترسی را بررسی کنید."
              action={
                <V18Button size="sm" icon={RefreshCwIcon} onClick={() => setReloadKey((key) => key + 1)}>
                  تلاش دوباره
                </V18Button>
              }
            />
          ) : filtered && filtered.length === 0 ? (
            vehicles && vehicles.length > 0 && filtering ? (
              <CatalogueState
                icon={PackageSearchIcon}
                title="خودرویی با این فیلتر پیدا نشد"
                action={
                  <V18Button size="sm" onClick={clearFilters}>
                    پاک کردن فیلترها
                  </V18Button>
                }
              >
                عبارت جستجو یا فیلتر وضعیت را تغییر دهید.
              </CatalogueState>
            ) : (
              <CatalogueState icon={CarIcon} title="هنوز خودرویی در این شعبه ثبت نشده است." />
            )
          ) : (
            <>
              <DataTable
                caption="موجودی خودروهای نمایشگاه"
                frame={false}
                className={catalogueStyles.tableWrap}
                tableClassName={catalogueStyles.table}
              >
                <DataTableHead>
                  <Th>خودرو و کد</Th>
                  <Th>قیمت و کارکرد</Th>
                  <Th>وضعیت خودرو</Th>
                  <Th aria-label="عملیات">عملیات</Th>
                </DataTableHead>
                <DataTableBody>
                  {rows.map((vehicle) => {
                    const availability = availabilityOf(vehicle);
                    const open = drawer?.id === vehicle.serialId;
                    return (
                      <DataTableRow key={vehicle.serialId} selected={open}>
                        <Td>
                          <div className={catalogueStyles.identity}>
                            <span className={catalogueStyles.itemIcon} aria-hidden="true">
                              <CarIcon size={16} />
                            </span>
                            <div className={catalogueStyles.identityCopy}>
                              <button
                                type="button"
                                className={catalogueStyles.rowTitle}
                                onClick={() => setDrawer({ id: vehicle.serialId, tab: "detail" })}
                              >
                                {vehicle.displayName}
                              </button>
                              <div className={catalogueStyles.subline}>
                                <bdi dir="ltr" className={catalogueStyles.monocode}>
                                  {vehicle.stockNumber}
                                </bdi>
                                {vehicle.modelYear != null ? (
                                  <span>مدل {toPersianDigits(vehicle.modelYear)}</span>
                                ) : null}
                                {vehicle.vin ? (
                                  <bdi dir="ltr" className="text-[11px]">
                                    VIN {vehicle.vin}
                                  </bdi>
                                ) : vehicle.chassisNumber ? (
                                  <span>شاسی {vehicle.chassisNumber}</span>
                                ) : null}
                              </div>
                              {vehicle.plateNumber ? (
                                <div className={catalogueStyles.subline}>
                                  <span>پلاک {vehicle.plateNumber}</span>
                                  {vehicle.reservedForName ? (
                                    <span>رزرو برای {vehicle.reservedForName}</span>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </Td>
                        <Td>
                          <span className={catalogueStyles.dataMain}>{money.format(vehicle.askingPriceRial)}</span>
                          <span className={catalogueStyles.subline}>
                            <CataloguePill tone="neutral">
                              {vehicle.mileageKm == null
                                ? "کارکرد ثبت نشده"
                                : `${formatQuantity(String(vehicle.mileageKm))} کیلومتر`}
                            </CataloguePill>
                            <span>{VEHICLE_CONDITION_LABELS[vehicle.condition]}</span>
                          </span>
                        </Td>
                        <Td>
                          <div className={catalogueStyles.statusStack}>
                            <CataloguePill tone={AVAILABILITY_TONE[availability]}>
                              {AVAILABILITY_LABEL[availability]}
                            </CataloguePill>
                            <span className="text-xs text-muted-foreground">
                              {VEHICLE_STATE_LABELS[vehicle.state]}
                            </span>
                          </div>
                          <span className={catalogueStyles.subline}>
                            {toPersianDigits(vehicle.daysInStock)} روز در انبار
                          </span>
                        </Td>
                        <Td>
                          <div className={catalogueStyles.rowActions}>
                            <V18Button
                              size="sm"
                              aria-expanded={open}
                              onClick={() => setDrawer({ id: vehicle.serialId, tab: "detail" })}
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
              {filtered && filtered.length > 0 ? (
                <nav aria-label="صفحه‌بندی موجودی خودرو" className={catalogueStyles.panelFoot}>
                  <p>
                    نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از {toPersianDigits(filtered.length)} خودرو
                  </p>
                  <div className="flex items-center gap-1">
                    <V18Button
                      size="sm"
                      variant="ghost"
                      disabled={safePage === 0}
                      onClick={() => setPage(safePage - 1)}
                      aria-label="صفحهٔ قبل"
                    >
                      ›
                    </V18Button>
                    {pages.map((pageNumber) => {
                      const active = pageNumber - 1 === safePage;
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
                      disabled={safePage >= pageCount - 1}
                      onClick={() => setPage(safePage + 1)}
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
          <VehicleDrawer
            row={drawerRow}
            tab={drawer.tab}
            canEditProduct={canEditProduct}
            canSeeCost={canSeeCost}
            onTabChange={(tab) => setDrawer({ id: drawer.id, tab })}
            onClose={() => setDrawer(null)}
          />
        ) : null}
      </div>
    </div>
  );
}

function VehicleDrawer({
  row,
  tab,
  canEditProduct,
  canSeeCost,
  onTabChange,
  onClose,
}: {
  row: VehicleListItemDto;
  tab: DrawerTab;
  canEditProduct: boolean;
  canSeeCost: boolean;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
}) {
  const money = useMoney();
  const [detail, setDetail] = useState<VehicleDetailDto | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [detailLoading, setDetailLoading] = useState(true);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDetail(null);
    setDetailError(false);
    setDetailLoading(true);
    void api<VehicleDetailResponseDto>(`/api/automotive/vehicles/${encodeURIComponent(row.serialId)}`, { signal })
      .then((result) => {
        if (signal.aborted || result.aborted) return;
        if (!result.ok || !result.data.vehicle) {
          setDetailError(true);
          setDetailLoading(false);
          return;
        }
        const allowed = typeof result.data.canSeeCost === "boolean" ? result.data.canSeeCost : canSeeCost;
        const vehicle = result.data.vehicle;
        setDetail(
          allowed
            ? vehicle
            : {
                ...vehicle,
                purchaseCostRial: undefined,
                effectiveCostRial: undefined,
                potentialMarginRial: undefined,
                minimumPriceRial: undefined,
              },
        );
        setDetailLoading(false);
      })
      .catch(() => {
        if (!signal.aborted) {
          setDetailError(true);
          setDetailLoading(false);
        }
      });
    return () => controller.abort();
  }, [row.serialId, canSeeCost, reload]);

  const vehicle = detail ?? row;
  const availability = availabilityOf(vehicle);

  return (
    <CatalogueDrawer
      open
      onClose={onClose}
      title={vehicle.displayName}
      subtitle={`شماره انبار ${vehicle.stockNumber} · ${VEHICLE_STATE_LABELS[vehicle.state]}`}
      tabs={[
        { key: "detail" as DrawerTab, label: "مشخصات خودرو" },
        { key: "status" as DrawerTab, label: "وضعیت و قیمت" },
      ]}
      activeTab={tab}
      onTabChange={onTabChange}
      idPrefix={`vehicle-drawer-${vehicle.serialId}`}
      footer={
        <div className={catalogueStyles.drawerFooter}>
          <div className={catalogueStyles.drawerFooterGroup}>
            <V18Button size="sm" variant="ghost" onClick={onClose}>
              بستن
            </V18Button>
          </div>
          <div className={catalogueStyles.drawerFooterGroup}>
            {canEditProduct && detail?.itemId ? (
              <Link className="v18-btn is-sm" href={`/accounting/products/${encodeURIComponent(detail.itemId)}`}>
                جزئیات محصول
              </Link>
            ) : null}
            <Link className="v18-btn is-sm" href="/accounting/automotive">
              مدیریت جامع نمایشگاه
            </Link>
          </div>
        </div>
      }
    >
      <div className={catalogueStyles.drawerStack}>
        {detailError ? (
          <div className={catalogueStyles.note} role="alert">
            <span>جزئیات کامل خودرو دریافت نشد.</span>{" "}
            <button type="button" className={catalogueStyles.sortButton} onClick={() => setReload((key) => key + 1)}>
              تلاش دوباره
            </button>
          </div>
        ) : detailLoading ? (
          <CatalogueSkeletonList rows={3} label="در حال خواندن جزئیات خودرو" />
        ) : null}

        {tab === "detail" ? (
          <dl className={catalogueStyles.facts}>
            <Fact label="شماره انبار">
              <bdi dir="ltr">{vehicle.stockNumber}</bdi>
            </Fact>
            <Fact label="شناسه خودرو (VIN)">
              <bdi dir="ltr">{vehicle.vin ?? "—"}</bdi>
            </Fact>
            <Fact label="شماره شاسی">
              <bdi dir="ltr">{vehicle.chassisNumber ?? "—"}</bdi>
            </Fact>
            <Fact label="شماره پلاک">{vehicle.plateNumber ?? "—"}</Fact>
            <Fact label="برند و مدل">
              {[vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(" ")}
            </Fact>
            <Fact label="سال مدل">{vehicle.modelYear == null ? "—" : toPersianDigits(vehicle.modelYear)}</Fact>
            <Fact label="نوع">{VEHICLE_CONDITION_LABELS[vehicle.condition]}</Fact>
            <Fact label="کارکرد">
              {vehicle.mileageKm == null ? "—" : `${formatQuantity(String(vehicle.mileageKm))} کیلومتر`}
            </Fact>
            {detail?.engineNumber ? (
              <Fact label="شماره موتور">
                <bdi dir="ltr">{detail.engineNumber}</bdi>
              </Fact>
            ) : null}
            {detail?.engineSpec ? <Fact label="مشخصات موتور">{detail.engineSpec}</Fact> : null}
            {detail?.bodyType ? <Fact label="بدنه">{detail.bodyType}</Fact> : null}
            {detail?.transmission ? <Fact label="گیربکس">{detail.transmission}</Fact> : null}
            {detail?.fuelType ? <Fact label="سوخت">{detail.fuelType}</Fact> : null}
            {detail?.drivetrain ? <Fact label="دیفرانسیل">{detail.drivetrain}</Fact> : null}
            {detail?.exteriorColor ? <Fact label="رنگ بدنه">{detail.exteriorColor}</Fact> : null}
            {detail?.interiorColor ? <Fact label="رنگ داخل">{detail.interiorColor}</Fact> : null}
            <Fact label="شعبه">{vehicle.locationName ?? "—"}</Fact>
            <Fact label="تاریخ ورود به موجودی">
              {vehicle.acquiredOn ? formatJalali(vehicle.acquiredOn, { timeZone: "Asia/Tehran" }) : "—"}
            </Fact>
            {detail?.registrationDate ? (
              <Fact label="تاریخ ثبت">{formatJalali(detail.registrationDate, { timeZone: "Asia/Tehran" })}</Fact>
            ) : null}
          </dl>
        ) : (
          <>
            <dl className={catalogueStyles.facts}>
              <Fact label="وضعیت خودرو">
                <CataloguePill tone={AVAILABILITY_TONE[availability]}>
                  {AVAILABILITY_LABEL[availability]}
                </CataloguePill>{" "}
                {VEHICLE_STATE_LABELS[vehicle.state]}
              </Fact>
              <Fact label="قیمت پیشنهادی فروش">{money.format(vehicle.askingPriceRial)}</Fact>
              <Fact label="روز در انبار">{toPersianDigits(vehicle.daysInStock)} روز</Fact>
              {vehicle.reservedForName ? <Fact label="رزرو برای">{vehicle.reservedForName}</Fact> : null}
              {vehicle.reservedUntil ? (
                <Fact label="اعتبار رزرو">{formatJalali(vehicle.reservedUntil, { timeZone: "Asia/Tehran" })}</Fact>
              ) : null}
              {vehicle.soldOn ? (
                <Fact label="تاریخ فروش">{formatJalali(vehicle.soldOn, { timeZone: "Asia/Tehran" })}</Fact>
              ) : null}
              {vehicle.soldPriceRial != null ? (
                <Fact label="مبلغ فروش">{money.format(vehicle.soldPriceRial)}</Fact>
              ) : null}
            </dl>
            {canSeeCost ? (
              <dl className={catalogueStyles.facts}>
                <Fact label="بهای خرید">
                  {vehicle.purchaseCostRial == null ? "—" : money.format(vehicle.purchaseCostRial)}
                </Fact>
                <Fact label="بهای تمام‌شده مؤثر">
                  {vehicle.effectiveCostRial == null ? "—" : money.format(vehicle.effectiveCostRial)}
                </Fact>
                <Fact label="حاشیهٔ بالقوه">
                  {vehicle.potentialMarginRial == null ? "—" : money.format(vehicle.potentialMarginRial)}
                </Fact>
                {vehicle.minimumPriceRial != null ? (
                  <Fact label="حداقل قیمت مجاز">{money.format(vehicle.minimumPriceRial)}</Fact>
                ) : null}
              </dl>
            ) : (
              <p className={catalogueStyles.note}>
                اطلاعات هزینه و حاشیهٔ سود فقط با دسترسی «مشاهدهٔ بهای خودرو» نمایش داده می‌شود.
              </p>
            )}
            <p className={catalogueStyles.note}>
              ویرایش مشخصات، ثبت قیمت، رزرو، فروش، معاوضه و هزینه‌های خودرو در مدیریت جامع نمایشگاه انجام می‌شود.
            </p>
          </>
        )}
      </div>
    </CatalogueDrawer>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={catalogueStyles.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
