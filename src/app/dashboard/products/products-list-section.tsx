"use client";

/**
 * «لیست محصولات» for the retail trades — the unified Accounting catalogue
 * board shared with `/accounting/menu`.
 *
 * One header and action group, the dark KPI strip, a compact contained list
 * toolbar, a four-column sortable table that becomes 2-column cards on narrow
 * screens, and one physical left-edge RTL detail/edit drawer with a fixed
 * footer. The trade's own `{apiBase}/items` API remains the source of every
 * row, KPI, filter and mutation; the store/duplicate reads stay gated on the
 * integration permission the server enforces.
 *
 * Stock state and online publication state are deliberately separate: the
 * stock status (existing / out of stock / non-sellable / family) is derived
 * from the trade's inventory row, while the publication/link state comes from
 * the real Woo link and duplicate-summary reads. A count is only ever shown
 * when its own source read succeeded — an unavailable read says so instead of
 * displaying a fabricated zero.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import {
  ArrowDownToLine as UploadIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  GlobeIcon,
  LayersIcon,
  PackageIcon,
  PackageSearchIcon,
  PlusIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import { accountingProductsHref } from "@/lib/app-routes";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import {
  buildProductsCsv,
  isVariantParent,
  nextSortState,
  normalizeListSearch,
  pageWindow,
  productKpis,
  productStatus,
  sortProducts,
  variantMatchesNeedle,
  variantMatchesStatusFilter,
  variantSearchNeedles,
  type ProductSortKey,
  type ProductStatusFilter,
  type SortDirection,
} from "@/lib/product-list";
import { api, errorMessage, inputClass } from "../ui";
import { cn } from "@/lib/utils";
import { itemSourceLabel } from "@/lib/item-source";
import type { VariantSummary } from "@/lib/accessories-service";
import { PRODUCT_PUBLISH_STATUS_LABELS } from "@/lib/product-content";
import { ProductContentFields, type ProductContentValue } from "./product-content-fields";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import type { ProductWooLink } from "@/lib/integrations/product-links-service";
import { ProductStoreActionButton, ProductPublicationPanel } from "./product-publication-panel";
import { ProductDuplicatePanel } from "./product-duplicate-panel";
import { ProductEditPanel } from "./product-edit-panel";
import { normaliseSku } from "@/lib/duplicate-items";
import {
  ALL_STORES,
  PRODUCT_SOURCE_FILTERS,
  PRODUCT_WOO_FILTERS,
  STORE_LINK_STATE_LABEL,
  STORE_LINK_STATE_TONE,
  matchesSourceFilter,
  matchesStoreFilter,
  matchesWooFilter,
  productLinkState,
  productRowAction,
  storeLinkState,
  storesInLinks,
  type ProductLinkState,
  type ProductSourceFilter,
  type ProductWooFilter,
} from "@/lib/product-row-actions";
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
  CatalogueSortHeader,
  CatalogueState,
  CatalogueToolbar,
  type CatalogueMetricTile,
} from "../catalogue/catalogue-ui";
import catalogueStyles from "../catalogue/catalogue.module.css";

const PAGE_SIZES = [10, 20, 50] as const;

const STATUS_FILTERS: readonly { value: ProductStatusFilter; label: string }[] = [
  { value: "all", label: "همه" },
  { value: "in_stock", label: "موجود" },
  { value: "out_of_stock", label: "ناموجود" },
  { value: "non_sellable", label: "غیر قابل فروش" },
];

const PRODUCT_COLUMNS = 4;

type ProductWooLinkLoadState = "loading" | "ready" | "unavailable" | "error";

type DrawerTab = "detail" | "stock" | "publish";

interface CatalogueDrawerState {
  id: string;
  tab: DrawerTab;
}

/** «۱۴۰۵/۰۸/۰۹ ۱۴:۳۰» — Shamsi everywhere, never a raw ISO string. */
function displayLinkTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatJalali(date, { withTime: true, timeZone: "Asia/Tehran" });
}

/** «۱۴۰۵/۰۹/۱۷» — the row's «آخرین تغییر» date, always Shamsi. */
function displayUpdatedDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatJalali(date, { timeZone: "Asia/Tehran" });
}

function displayDateOnly(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatJalali(date, { timeZone: "Asia/Tehran" });
}

/** A sortable column head; `aria-sort` sits on the `th`, not the button. */
function SortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
}: {
  label: string;
  sortKey: ProductSortKey;
  activeKey: ProductSortKey;
  direction: SortDirection;
  onSort: (key: ProductSortKey) => void;
}) {
  return (
    <CatalogueSortHeader
      label={label}
      active={activeKey === sortKey}
      direction={direction}
      onSort={() => onSort(sortKey)}
    />
  );
}

export function ProductsListSection({
  apiBase,
  canEditStock,
  canEditMeta,
  canManageStore,
  canImport = false,
  canViewIntegrations = true,
  canSeeCost: canSeeCostProp = false,
  locationName = null,
  helpSlot,
}: {
  apiBase: string;
  canEditStock: boolean;
  canEditMeta: boolean;
  canManageStore: boolean;
  canImport?: boolean;
  canViewIntegrations?: boolean;
  canSeeCost?: boolean;
  locationName?: string | null;
  helpSlot?: ReactNode;
}) {
  const [items, setItems] = useState<VariantSummary[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [canSeeCost, setCanSeeCost] = useState(canSeeCostProp);

  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<ProductStatusFilter>("all");
  const [sort, setSort] = useState<{ key: ProductSortKey; direction: SortDirection }>({
    key: "updated",
    direction: "desc",
  });
  const [wooFilter, setWooFilter] = useState<ProductWooFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<ProductSourceFilter>("all");
  const [storeFilter, setStoreFilter] = useState<string>(ALL_STORES);
  const [pageSize, setPageSize] = useState<number>(20);
  const [page, setPage] = useState(0);
  const [drawer, setDrawer] = useState<CatalogueDrawerState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const [wooLinks, setWooLinks] = useState<ProductWooLink[]>([]);
  const [wooLinksState, setWooLinksState] = useState<ProductWooLinkLoadState>(
    canViewIntegrations ? "loading" : "unavailable",
  );
  const [duplicateSkus, setDuplicateSkus] = useState<ReadonlySet<string>>(new Set());
  const [duplicateState, setDuplicateState] = useState<ProductWooLinkLoadState>(
    canViewIntegrations ? "loading" : "unavailable",
  );
  const money = useMoney();

  const identityGeneration = useResourceIdentityGeneration();
  const identityKey = `${apiBase}:${identityGeneration}:${canViewIntegrations ? "1" : "0"}`;
  const lastIdentityRef = useRef<string | null>(null);

  /** Load the link badges and duplicate flags (only when the permission allows). */
  const loadWooLinks = useCallback(async (signal?: AbortSignal) => {
    if (!canViewIntegrations) {
      setWooLinks([]);
      setDuplicateSkus(new Set());
      setWooLinksState("unavailable");
      setDuplicateState("unavailable");
      return;
    }
    setWooLinksState("loading");
    setDuplicateState("loading");
    const [linksResult, duplicateResult] = await Promise.all([
      api<{ links: ProductWooLink[]; error?: string }>("/api/products/woo-links", { signal }),
      api<{ skus?: string[]; error?: string }>("/api/products/duplicates?summary=1", { signal }),
    ]);
    if (signal?.aborted) return;
    if (!linksResult.ok) {
      setWooLinks([]);
      setWooLinksState(linksResult.data.error === "forbidden" ? "unavailable" : "error");
    } else {
      setWooLinks(Array.isArray(linksResult.data.links) ? linksResult.data.links : []);
      setWooLinksState("ready");
    }
    if (!duplicateResult.ok) {
      setDuplicateSkus(new Set());
      setDuplicateState(duplicateResult.data.error === "forbidden" ? "unavailable" : "error");
    } else {
      setDuplicateSkus(new Set(Array.isArray(duplicateResult.data.skus) ? duplicateResult.data.skus : []));
      setDuplicateState("ready");
    }
  }, [canViewIntegrations]);

  useEffect(() => {
    const identityChanged = lastIdentityRef.current !== identityKey;
    lastIdentityRef.current = identityKey;
    if (identityChanged) {
      // A branch or permission switch must not leave the old branch's rows or
      // an open detail drawer on screen while the new read is in flight.
      setItems(null);
      setDrawer(null);
      setNotice("");
      setLoadError(false);
      setWooLinks([]);
      setDuplicateSkus(new Set());
    }
    const controller = new AbortController();
    const { signal } = controller;
    setRefreshing(true);
    setLoadError(false);

    const itemsRequest = api<{ items: VariantSummary[]; canSeeCost?: boolean }>(`${apiBase}/items`, { signal })
      .then(({ ok, data, aborted }) => {
        if (signal.aborted || aborted) return;
        if (ok) {
          const allowed = typeof data.canSeeCost === "boolean" ? data.canSeeCost : canSeeCostProp;
          setCanSeeCost(allowed);
          setItems(
            allowed
              ? Array.isArray(data.items) ? data.items : []
              : (Array.isArray(data.items) ? data.items : []).map((item) => ({ ...item, unitCost: null })),
          );
          setLoadedAt(Date.now());
        } else {
          setLoadError(true);
        }
      })
      .catch(() => {
        if (!signal.aborted) setLoadError(true);
      });

    const linksRequest = loadWooLinks(signal).catch(() => {
      if (signal.aborted) return;
      setWooLinksState("error");
      setDuplicateState("error");
    });

    void Promise.all([itemsRequest, linksRequest]).finally(() => {
      if (!signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [apiBase, identityKey, reloadKey, canSeeCostProp, loadWooLinks]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const loadWooLinksOnly = useCallback(() => {
    void loadWooLinks();
  }, [loadWooLinks]);

  const wooLinksByLocalId = useMemo(() => {
    const grouped = new Map<string, ProductWooLink[]>();
    for (const link of wooLinks) {
      const rows = grouped.get(link.localId) ?? [];
      rows.push(link);
      grouped.set(link.localId, rows);
    }
    return grouped;
  }, [wooLinks]);

  const linkStateByLocalId = useMemo(() => {
    const states = new Map<string, ProductLinkState>();
    for (const [localId, links] of wooLinksByLocalId) states.set(localId, productLinkState(links));
    return states;
  }, [wooLinksByLocalId]);

  const isDuplicate = useCallback(
    (item: VariantSummary) => {
      const sku = normaliseSku(item.sku);
      return Boolean(sku && duplicateSkus.has(sku));
    },
    [duplicateSkus],
  );

  const searchIndex = useMemo(() => {
    if (!items) return null;
    return items.map((item) => ({ item, needles: variantSearchNeedles(item) }));
  }, [items]);

  const stores = useMemo(() => storesInLinks(wooLinks), [wooLinks]);

  const needle = normalizeListSearch(deferredSearch);
  const filtered = useMemo(() => {
    if (!items || !searchIndex) return null;
    return searchIndex
      .filter(
        ({ item, needles }) =>
          (!needle || variantMatchesNeedle(needles, needle)) &&
          variantMatchesStatusFilter(item, statusFilter) &&
          matchesWooFilter(linkStateByLocalId.get(item.id) ?? "unlinked", isDuplicate(item), wooFilter) &&
          matchesSourceFilter(item.source, sourceFilter) &&
          matchesStoreFilter(wooLinksByLocalId.get(item.id) ?? [], storeFilter),
      )
      .map(({ item }) => item);
  }, [
    items,
    searchIndex,
    needle,
    statusFilter,
    wooFilter,
    sourceFilter,
    storeFilter,
    wooLinksByLocalId,
    linkStateByLocalId,
    isDuplicate,
  ]);

  const sorted = useMemo(
    () => (filtered ? sortProducts(filtered, sort.key, sort.direction) : null),
    [filtered, sort],
  );

  useEffect(
    () => setPage(0),
    [deferredSearch, statusFilter, wooFilter, sourceFilter, storeFilter, pageSize, sort],
  );

  const searching = needle.length > 0;
  const filtering =
    searching ||
    statusFilter !== "all" ||
    wooFilter !== "all" ||
    sourceFilter !== "all" ||
    storeFilter !== ALL_STORES;
  const pageCount = sorted ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const safePage = Math.min(page, pageCount - 1);
  const rows = sorted?.slice(safePage * pageSize, safePage * pageSize + pageSize) ?? [];
  const pages = pageWindow(safePage + 1, pageCount);
  const rangeStart = safePage * pageSize + 1;
  const rangeEnd = sorted ? Math.min((safePage + 1) * pageSize, sorted.length) : 0;

  const kpis = useMemo(() => (items ? productKpis(items) : null), [items]);
  const statusCounts: Record<ProductStatusFilter, number> = {
    all: kpis?.total ?? 0,
    in_stock: kpis?.inStock ?? 0,
    out_of_stock: kpis?.outOfStock ?? 0,
    non_sellable: kpis?.nonSellable ?? 0,
  };

  /** Real linked-row count, only when the link read actually answered. */
  const linkedCount = useMemo(() => {
    if (!items || wooLinksState !== "ready" || duplicateState !== "ready") return null;
    let count = 0;
    for (const item of items) {
      if ((wooLinksByLocalId.get(item.id) ?? []).length > 0) count += 1;
    }
    return count;
  }, [items, wooLinksState, duplicateState, wooLinksByLocalId]);

  /** Real flagged-row count, only when the duplicate summary actually answered. */
  const duplicateCount = useMemo(() => {
    if (!items || duplicateState !== "ready") return null;
    return items.filter(isDuplicate).length;
  }, [items, duplicateState, isDuplicate]);

  function downloadCsv() {
    if (!sorted) return;
    const blob = new Blob([buildProductsCsv(sorted, money.unit)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "products.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function handleSort(key: ProductSortKey) {
    setSort((current) => nextSortState(current, key));
  }

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setWooFilter("all");
    setSourceFilter("all");
    setStoreFilter(ALL_STORES);
    setPage(0);
  }

  function refreshStoreState() {
    void loadWooLinksOnly();
    reload();
  }

  function openDrawer(id: string, tab: DrawerTab = "detail") {
    setNotice("");
    setDrawer({ id, tab });
  }

  const sync: { tone: "ready" | "loading" | "error"; label: string } = loadError
    ? { tone: "error", label: "ارتباط برقرار نشد" }
    : items === null || refreshing
      ? { tone: "loading", label: "در حال دریافت" }
      : {
          tone: "ready",
          label: `همگام${loadedAt ? ` · ${formatJalali(new Date(loadedAt), { withTime: true, timeZone: "Asia/Tehran" })}` : ""}`,
        };

  const tiles: CatalogueMetricTile[] = kpis
    ? [
        {
          key: "total",
          label: "کل محصولات",
          value: `${toPersianDigits(kpis.total)} کالا`,
          hint: "در فهرست انبار شعبه",
          icon: PackageIcon,
          active: statusFilter === "all",
          onClick: () => setStatusFilter("all"),
        },
        {
          key: "in_stock",
          label: "موجود در انبار",
          value: `${toPersianDigits(kpis.inStock)} کالا`,
          hint: "آمادهٔ فروش",
          icon: CheckCircle2Icon,
          tone: "ok",
          active: statusFilter === "in_stock",
          onClick: () => setStatusFilter(statusFilter === "in_stock" ? "all" : "in_stock"),
        },
        {
          key: "out_of_stock",
          label: "ناموجود",
          value: `${toPersianDigits(kpis.outOfStock)} کالا`,
          hint: kpis.outOfStock > 0 ? "نیازمند بررسی موجودی" : "همهٔ کالاهای فعال موجودند",
          icon: XCircleIcon,
          tone: kpis.outOfStock > 0 ? "warn" : undefined,
          active: statusFilter === "out_of_stock",
          onClick: () => setStatusFilter(statusFilter === "out_of_stock" ? "all" : "out_of_stock"),
        },
        {
          key: "linked",
          label: "متصل به فروشگاه",
          value:
            linkedCount == null
              ? "—"
              : `${toPersianDigits(linkedCount)} کالا`,
          hint:
            linkedCount == null
              ? canViewIntegrations
                ? "وضعیت اتصال در دسترس نیست"
                : "دسترسی اتصال‌ها لازم است"
              : "وضعیت اتصال فروشگاه",
          icon: GlobeIcon,
          active: wooFilter === "linked",
          onClick:
            linkedCount == null
              ? undefined
              : () => setWooFilter(wooFilter === "linked" ? "all" : "linked"),
        },
      ]
    : [];

  const drawerItem = drawer ? (items?.find((item) => item.id === drawer.id) ?? null) : null;
  useEffect(() => {
    if (drawer && items && !drawerItem) setDrawer(null);
  }, [drawer, items, drawerItem]);

  const description =
    filtered === null
      ? loadError
        ? "خواندن کالاها ممکن نشد"
        : "در حال خواندن کالاها…"
      : filtering
        ? `${toPersianDigits(filtered.length)} نتیجه از ${toPersianDigits(items?.length ?? 0)} کالا`
        : `${toPersianDigits(filtered.length)} کالا در فهرست`;

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${catalogueStyles.page}`}>
        <CatalogueHeader
          title="محصولات"
          description="مدیریت محصولات، موجودی، قیمت و اتصال به فروشگاه آنلاین."
          sync={sync}
          scope={
            <>
              <LayersIcon size={12} aria-hidden="true" />
              {locationName ? `${locationName} · ` : ""}
              مبالغ به {money.unitLabel}
            </>
          }
          actions={
            <>
              {canEditStock ? (
                <Link className="v18-btn is-primary is-sm" href={accountingProductsHref("new")}>
                  <PlusIcon size={14} aria-hidden="true" />
                  افزودن محصول
                </Link>
              ) : null}
              {canEditStock && canImport ? (
                <Link
                  className="v18-btn is-sm"
                  href="/settings/data-transfer?import=catalogue"
                >
                  <UploadIcon size={14} aria-hidden="true" />
                  ورود از اکسل
                </Link>
              ) : null}
              <V18Button size="sm" icon={RefreshCwIcon} onClick={refreshStoreState} busy={refreshing} busyLabel="در حال دریافت…">
                به‌روزرسانی
              </V18Button>
              {helpSlot}
            </>
          }
        />

        {loadError && filtered !== null ? (
          <div role="alert" className={catalogueStyles.note} style={{ marginBottom: 16 }}>
            <span>به‌روزرسانی فهرست محصولات ناموفق بود؛ ردیف‌های نمایش‌داده‌شده ممکن است قدیمی باشند.</span>{" "}
            <button type="button" className={catalogueStyles.sortButton} onClick={reload}>
              تلاش دوباره
            </button>
          </div>
        ) : null}

        <div data-tour-id="products.kpis">
        {items === null && !loadError ? (
          <CatalogueKpiStripSkeleton label="در حال خواندن شاخص‌های محصولات" />
        ) : (
          <CatalogueKpiStrip
            ariaLabel="شاخص‌های کلیدی محصولات"
            tiles={
              tiles.length > 0
                ? tiles
                : [
                    {
                      key: "total",
                      label: "کل محصولات",
                      value: "—",
                      hint: "خواندن کالاها ممکن نشد",
                      icon: PackageIcon,
                    },
                  ]
            }
            loading={false}
          />
        )}
        </div>

        <CataloguePanel
          title="فهرست محصولات فروشگاه"
          titleId="products-list-title"
          description={description}
          count={filtered ? `${toPersianDigits(filtered.length)} کالا` : "—"}
          footerNote="موجودی و انتشار در فروشگاه از بخش‌های مستقل جزئیات محصول مدیریت می‌شوند."
          footerCount={
            filtered && filtered.length > 0
              ? `نمایش ${toPersianDigits(rangeStart)} تا ${toPersianDigits(rangeEnd)} از ${toPersianDigits(filtered.length)}`
              : aroundFooter(
                  searching,
                  statusFilter,
                  wooFilter,
                  sourceFilter,
                  storeFilter,
                  ALL_STORES,
                )
          }
          toolbar={
            <div data-tour-id="products.toolbar" className={catalogueStyles.toolbarInner}>
            <CatalogueToolbar
              start={
                <>
                  <CatalogueSearch
                    value={search}
                    onChange={setSearch}
                    placeholder="جستجو در نام محصول، کد کالا یا بارکد…"
                    label="جستجوی محصول"
                  />
                  <CatalogueChipGroup label="فیلتر وضعیت محصول">
                    {STATUS_FILTERS.map((option) => (
                      <CatalogueChip
                        key={option.value}
                        selected={statusFilter === option.value}
                        onClick={() => setStatusFilter(option.value)}
                        count={kpis ? statusCounts[option.value] : undefined}
                      >
                        {option.label}
                      </CatalogueChip>
                    ))}
                  </CatalogueChipGroup>
                </>
              }
              end={
                <>
                  {canViewIntegrations ? (
                    <>
                      <select
                        className={catalogueStyles.select}
                        value={wooFilter}
                        disabled={wooLinksState === "loading" || duplicateState === "loading"}
                        onChange={(event) => setWooFilter(event.target.value as ProductWooFilter)}
                        aria-label="فیلتر پیوند فروشگاه و تکراری"
                      >
                        {PRODUCT_WOO_FILTERS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      {duplicateCount != null && duplicateCount > 0 ? (
                        <CataloguePill tone="warn" icon="warn">
                          احتمال تکراری: {toPersianDigits(duplicateCount)}
                        </CataloguePill>
                      ) : null}
                      {stores.length > 1 ? (
                        <select
                          className={catalogueStyles.select}
                          value={storeFilter}
                          disabled={wooLinksState === "loading"}
                          onChange={(event) => setStoreFilter(event.target.value)}
                          aria-label="فیلتر فروشگاه مشخص"
                        >
                          <option value={ALL_STORES}>همهٔ فروشگاه‌ها</option>
                          {stores.map((store) => (
                            <option key={store.id} value={store.id}>
                              {store.name}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </>
                  ) : null}
                  <select
                    className={catalogueStyles.select}
                    value={sourceFilter}
                    onChange={(event) => setSourceFilter(event.target.value as ProductSourceFilter)}
                    aria-label="فیلتر منبع محصول"
                  >
                    {PRODUCT_SOURCE_FILTERS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className={catalogueStyles.select}
                    value={sortSelectValue(sort)}
                    onChange={(event) => setSort(sortFromValue(event.target.value))}
                    aria-label="مرتب‌سازی"
                  >
                    <option value="updated:desc">تازه‌ترین تغییر</option>
                    <option value="name:asc">نام، صعودی</option>
                    <option value="name:desc">نام، نزولی</option>
                    <option value="price:asc">قیمت، صعودی</option>
                    <option value="price:desc">قیمت، نزولی</option>
                    <option value="status:asc">وضعیت، صعودی</option>
                  </select>
                  <select
                    className={catalogueStyles.select}
                    value={pageSize}
                    onChange={(event) => setPageSize(Number(event.target.value))}
                    aria-label="تعداد ردیف در صفحه"
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {toPersianDigits(size)} ردیف
                      </option>
                    ))}
                  </select>
                  {canViewIntegrations ? (
                    <V18Button
                      size="sm"
                      variant="ghost"
                      icon={RefreshCwIcon}
                      onClick={loadWooLinksOnly}
                      disabled={wooLinksState === "loading"}
                    >
                      تازه‌سازی وضعیت ارسال
                    </V18Button>
                  ) : null}
                  <V18Button
                    size="sm"
                    icon={DownloadIcon}
                    onClick={downloadCsv}
                    disabled={!filtered || filtered.length === 0}
                    data-tour-id="products.export"
                  >
                    دانلود CSV
                  </V18Button>
                </>
              }
            />
            </div>
          }
        >
          {filtered === null ? (
            loadError ? (
              <CatalogueState
                tone="error"
                role="alert"
                icon={TriangleAlertIcon}
                title="کالاها خوانده نشد؛ اتصال را بررسی کنید."
                action={
                  <V18Button size="sm" icon={RefreshCwIcon} onClick={reload}>
                    تلاش دوباره
                  </V18Button>
                }
              />
            ) : (
              <CatalogueSkeletonList rows={6} label="در حال خواندن کالاها" />
            )
          ) : filtered.length === 0 ? (
            filtering ? (
              <CatalogueState
                icon={PackageSearchIcon}
                title="محصولی با این فیلتر پیدا نشد"
                action={
                  <V18Button size="sm" icon={XCircleIcon} onClick={clearFilters}>
                    پاک کردن فیلترها
                  </V18Button>
                }
              >
                عبارت جستجو یا وضعیت را تغییر دهید.
              </CatalogueState>
            ) : (
              <CatalogueState
                icon={PackageIcon}
                title="هنوز محصولی ثبت نشده است"
                action={
                  canEditStock ? (
                    <Link className={buttonVariants({ size: "sm" })} href={accountingProductsHref("new")}>
                      افزودن محصول
                    </Link>
                  ) : undefined
                }
              >
                کالایی ثبت نشده است؛ از «افزودن محصول» اولین کالا را ثبت کنید.
              </CatalogueState>
            )
          ) : (
            <>
              <div data-tour-id="products.table">
              <DataTable
                caption="فهرست کالاها، موجودی و قیمت‌ها"
                frame={false}
                className={catalogueStyles.tableWrap}
                tableClassName={catalogueStyles.table}
              >
                <DataTableHead>
                  <SortHeader label="محصول" sortKey="name" activeKey={sort.key} direction={sort.direction} onSort={handleSort} />
                  <SortHeader label="موجودی و قیمت" sortKey="price" activeKey={sort.key} direction={sort.direction} onSort={handleSort} />
                  <SortHeader label="وضعیت و اتصال" sortKey="status" activeKey={sort.key} direction={sort.direction} onSort={handleSort} />
                  <SortHeader label="آخرین تغییر" sortKey="updated" activeKey={sort.key} direction={sort.direction} onSort={handleSort} />
                </DataTableHead>
                <DataTableBody>
                  {rows.map((item, index) => {
                    const links = wooLinksByLocalId.get(item.id) ?? [];
                    const duplicate = isDuplicate(item);
                    return (
                      <ProductRow
                        key={item.id}
                        item={item}
                        index={safePage * pageSize + index + 1}
                        links={links}
                        linksState={wooLinksState}
                        duplicate={duplicate}
                        duplicateState={duplicateState}
                        canManageStore={canManageStore}
                        canViewIntegrations={canViewIntegrations}
                        onRetryLinks={loadWooLinksOnly}
                        onOpen={(tab) => openDrawer(item.id, tab)}
                      />
                    );
                  })}
                </DataTableBody>
              </DataTable>
              </div>
              {filtered.length > 0 ? (
                <nav
                  aria-label="صفحه‌بندی لیست محصولات"
                  className={catalogueStyles.panelFoot}
                >
                  <p>
                    نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{" "}
                    {toPersianDigits(filtered.length)} محصول
                  </p>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="size-8 p-0"
                      disabled={safePage === 0}
                      onClick={() => setPage(safePage - 1)}
                      aria-label="صفحهٔ قبل"
                    >
                      <ChevronRightIcon aria-hidden="true" className="size-4" />
                    </Button>
                    {pages.map((pageNumber) => {
                      const active = pageNumber - 1 === safePage;
                      return (
                        <Button
                          key={pageNumber}
                          type="button"
                          variant="default"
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
                      disabled={safePage >= pageCount - 1}
                      onClick={() => setPage(safePage + 1)}
                      aria-label="صفحهٔ بعد"
                    >
                      <ChevronLeftIcon aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </CataloguePanel>

        {notice ? (
          <p role="status" className={catalogueStyles.note}>
            {notice}
          </p>
        ) : null}

        {drawerItem && drawer ? (
          <ProductDrawer
            item={drawerItem}
            apiBase={apiBase}
            links={wooLinksByLocalId.get(drawerItem.id) ?? []}
            linksState={wooLinksState}
            duplicate={isDuplicate(drawerItem)}
            canSeeCost={canSeeCost}
            canEditStock={canEditStock}
            canEditMeta={canEditMeta}
            canManageStore={canManageStore}
            canViewIntegrations={canViewIntegrations}
            busy={busy}
            setBusy={setBusy}
            tab={drawer.tab}
            onTabChange={(tab) => setDrawer({ id: drawer.id, tab })}
            onClose={() => setDrawer(null)}
            onRetryLinks={loadWooLinksOnly}
            onStoreStateChanged={refreshStoreState}
            onSaved={() => {
              setNotice("ذخیره شد.");
              reload();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function aroundFooter(
  searching: boolean,
  statusFilter: ProductStatusFilter,
  wooFilter: ProductWooFilter,
  sourceFilter: ProductSourceFilter,
  storeFilter: string,
  allStores: string,
) {
  if (!searching && statusFilter === "all" && wooFilter === "all" && sourceFilter === "all" && storeFilter === allStores) {
    return "";
  }
  return "فیلتری فعال است";
}

function sortSelectValue(sort: { key: ProductSortKey; direction: SortDirection }): string {
  return `${sort.key}:${sort.direction}`;
}

function sortFromValue(value: string): { key: ProductSortKey; direction: SortDirection } {
  const [key, direction] = value.split(":") as [ProductSortKey, SortDirection];
  return { key, direction: direction === "asc" ? "asc" : "desc" };
}

function ProductRow({
  item,
  index,
  links,
  linksState,
  duplicate,
  duplicateState,
  canManageStore,
  canViewIntegrations,
  onRetryLinks,
  onOpen,
}: {
  item: VariantSummary;
  index: number;
  links: ProductWooLink[];
  linksState: ProductWooLinkLoadState;
  duplicate: boolean;
  duplicateState: ProductWooLinkLoadState;
  canManageStore: boolean;
  canViewIntegrations: boolean;
  onRetryLinks: () => void;
  onOpen: (tab?: DrawerTab) => void;
}) {
  const money = useMoney();
  const isFamily = isVariantParent(item);
  const status = productStatus(item);
  const sourceLabel = itemSourceLabel(item.source);
  const action = productRowAction({ links, duplicate });
  const stockLabel =
    status === "family"
      ? "بدون موجودی مستقل"
      : status === "in_stock"
        ? "موجود"
        : status === "out_of_stock"
          ? "ناموجود"
          : "غیر قابل فروش";
  const stockTone: "ok" | "warn" | "bad" | "neutral" =
    status === "in_stock" ? "ok" : status === "out_of_stock" ? "warn" : status === "non_sellable" ? "bad" : "neutral";

  const batches = "batches" in item && Array.isArray((item as VariantSummary & { batches?: { batchNumber: string; expiryDate: string | null; quantity: string }[] }).batches)
    ? ((item as VariantSummary & { batches?: { batchNumber: string; expiryDate: string | null; quantity: string }[] }).batches ?? [])
    : [];
  const packUnit =
    item.unit && item.subUnit && item.conversionFactor
      ? `هر ${item.unit} = ${toPersianDigits(item.conversionFactor)} ${item.subUnit}`
      : null;

  return (
    <DataTableRow>
      <Td>
        <div className={catalogueStyles.identity}>
          <span className={catalogueStyles.itemIcon} aria-hidden="true">
            <PackageIcon size={16} />
          </span>
          <div className={catalogueStyles.identityCopy}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[11px] text-muted-foreground tabular-nums">{toPersianDigits(index)}</span>
              <button
                type="button"
                className={catalogueStyles.rowTitle}
                onClick={() => onOpen("detail")}
              >
                {item.name}
              </button>
              {isFamily ? (
                <CataloguePill tone="neutral">محصول اصلی</CataloguePill>
              ) : item.parentName ? (
                <CataloguePill tone="neutral">تنوع</CataloguePill>
              ) : null}
            </div>
            <div className={catalogueStyles.subline}>
              <bdi dir="ltr" className={catalogueStyles.monocode}>
                {item.sku ?? "بدون کد کالا"}
              </bdi>
              {!isFamily && item.parentName ? <span>از «{item.parentName}»</span> : null}
            </div>
            {item.attributes.length > 0 || batches.length > 0 || packUnit ? (
              <div className={catalogueStyles.subline}>
                {item.attributes.map((attribute) => (
                  <CataloguePill key={attribute.name} tone="neutral">
                    {attribute.name}: {attribute.value}
                  </CataloguePill>
                ))}
                {packUnit ? <span>{packUnit}</span> : null}
                {batches.slice(0, 2).map((batch) => (
                  <span key={batch.batchNumber}>
                    بچ {batch.batchNumber}
                    {batch.expiryDate ? ` · انقضا ${displayDateOnly(batch.expiryDate)}` : ""}
                  </span>
                ))}
                {batches.length > 2 ? <span>+{toPersianDigits(batches.length - 2)} بچ</span> : null}
              </div>
            ) : null}
          </div>
        </div>
      </Td>
      <Td>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {isFamily ? (
            <span className="text-xs text-muted-foreground">موجودی در تنوع‌ها</span>
          ) : (
            <>
              <span className={catalogueStyles.dataMain}>{formatQuantity(item.quantity)}</span>
              <span className="text-xs text-muted-foreground">
                {item.unitPrice != null ? money.format(item.unitPrice) : "قیمت تعیین نشده"}
              </span>
            </>
          )}
        </div>
        <div className={catalogueStyles.subline}>
          <CataloguePill tone={stockTone} icon={status === "in_stock" ? "check" : undefined}>
            {stockLabel}
          </CataloguePill>
        </div>
      </Td>
      <Td>
        <div className={catalogueStyles.statusStack}>
          <CataloguePill
            tone={item.publishStatus === "published" ? "ok" : "neutral"}
          >
            {PRODUCT_PUBLISH_STATUS_LABELS[item.publishStatus]}
          </CataloguePill>
          {sourceLabel ? <CataloguePill tone="neutral">{sourceLabel}</CataloguePill> : null}
          {duplicate && duplicateState === "ready" ? (
            <CataloguePill tone="warn" icon="warn">
              احتمال تکراری
            </CataloguePill>
          ) : null}
          {!canViewIntegrations ? null : linksState === "loading" ? (
            <span className="text-xs text-muted-foreground">در حال بررسی پیوندها…</span>
          ) : linksState === "unavailable" ? (
            <span className="text-xs text-muted-foreground">برای دیدن پیوند فروشگاه، دسترسی اتصال‌ها لازم است.</span>
          ) : linksState === "error" ? (
            <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              وضعیت پیوندها دریافت نشد.
              <button type="button" className={catalogueStyles.sortButton} onClick={onRetryLinks}>
                تلاش دوباره
              </button>
            </span>
          ) : links.length === 0 ? (
            <CataloguePill tone="neutral">بدون پیوند ووکامرس</CataloguePill>
          ) : (
            links.map((link) => {
              const state = storeLinkState(link);
              return (
                <span
                  key={`${link.connectionId}:${link.remoteId}`}
                  className={catalogueStyles.pill}
                  title={`${link.storeName} · Woo ID ${link.remoteId}`}
                >
                  <span className="max-w-24 truncate">{link.storeName}</span>
                  <CataloguePill tone={STORE_LINK_STATE_TONE[state] === "positive" ? "ok" : STORE_LINK_STATE_TONE[state] === "danger" ? "bad" : STORE_LINK_STATE_TONE[state] === "active" ? "active" : "neutral"}>
                    {STORE_LINK_STATE_LABEL[state]}
                  </CataloguePill>
                </span>
              );
            })
          )}
        </div>
      </Td>
      <Td>
        <div className={catalogueStyles.rowActions}>
          <span className={catalogueStyles.actionDate}>{displayUpdatedDate(item.updatedAt)}</span>
          {canManageStore && canViewIntegrations && linksState === "ready" && duplicateState === "ready" ? (
            <ProductStoreActionButton
              links={links}
              duplicate={duplicate}
              open={false}
              controls={`product-drawer-${item.id}`}
              onToggle={() => onOpen("publish")}
              onReviewDuplicate={() => onOpen("publish")}
            />
          ) : null}
          {canManageStore && canViewIntegrations && action.kind === "manual_update" && duplicate && duplicateState === "ready" ? (
            <button type="button" className={catalogueStyles.sortButton} onClick={() => onOpen("publish")}>
              بررسی تکراری
            </button>
          ) : null}
          <V18Button size="sm" onClick={() => onOpen("detail")}>
            جزئیات
          </V18Button>
        </div>
      </Td>
    </DataTableRow>
  );
}

function ProductDrawer({
  item,
  apiBase,
  links,
  linksState,
  duplicate,
  canSeeCost,
  canEditStock,
  canEditMeta,
  canManageStore,
  canViewIntegrations,
  busy,
  setBusy,
  tab,
  onTabChange,
  onClose,
  onRetryLinks,
  onStoreStateChanged,
  onSaved,
}: {
  item: VariantSummary;
  apiBase: string;
  links: ProductWooLink[];
  linksState: ProductWooLinkLoadState;
  duplicate: boolean;
  canSeeCost: boolean;
  canEditStock: boolean;
  canEditMeta: boolean;
  canManageStore: boolean;
  canViewIntegrations: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  tab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  onRetryLinks: () => void;
  onStoreStateChanged: () => void;
  onSaved: () => void;
}) {
  const [inlineMode, setInlineMode] = useState<"edit" | "content" | null>(null);
  const isFamily = isVariantParent(item);
  const tabs: { key: DrawerTab; label: string }[] = [
    { key: "detail", label: "جزئیات و ویرایش" },
    { key: "stock", label: "موجودی و بارکد" },
    { key: "publish", label: "انتشار در فروشگاه" },
  ];

  return (
    <CatalogueDrawer
      open
      onClose={onClose}
      title={item.name}
      subtitle={`کد ${item.sku ?? "—"} · آخرین تغییر ${displayUpdatedDate(item.updatedAt)}`}
      tabs={tabs}
      activeTab={tab}
      onTabChange={(next) => {
        setInlineMode(null);
        onTabChange(next);
      }}
      idPrefix={`product-drawer-${item.id}`}
      footer={
        <div className={catalogueStyles.drawerFooter}>
          <div className={catalogueStyles.drawerFooterGroup}>
            <V18Button size="sm" variant="ghost" onClick={onClose}>
              بستن
            </V18Button>
            {canEditMeta && !busy ? (
              <Link className="v18-btn is-primary is-sm" href={accountingProductsHref(encodeURIComponent(item.id))}>
                ویرایش کامل محصول
              </Link>
            ) : null}
          </div>
        </div>
      }
    >
      <div className={catalogueStyles.drawerStack}>
        {tab === "detail" ? (
          <>
            <ProductDetailsPanel
              item={item}
              links={links}
              linksState={linksState}
              duplicate={duplicate}
              canSeeCost={canSeeCost}
              canEditStock={canEditStock}
              canEditMeta={canEditMeta}
              canManageStore={canManageStore}
              canViewIntegrations={canViewIntegrations}
              busy={busy}
              onRetryLinks={onRetryLinks}
              onOpenTab={(next) => {
                setInlineMode(null);
                onTabChange(next);
              }}
              onInline={(mode) => setInlineMode((current) => (current === mode ? null : mode))}
            />
            {inlineMode === "edit" && canEditMeta ? (
              <ProductEditPanel item={item} busy={busy} setBusy={setBusy} onSaved={onSaved} />
            ) : null}
            {inlineMode === "content" && canEditMeta ? (
              <ContentPanel item={item} busy={busy} setBusy={setBusy} onSaved={onSaved} />
            ) : null}
          </>
        ) : null}

        {tab === "stock" ? (
          isFamily ? (
            <div className={catalogueStyles.note}>
              موجودی این محصول روی هر تنوع جداگانه ثبت می‌شود؛ برای ثبت موجودی یا قیمت، یکی از تنوع‌ها را باز کنید.
            </div>
          ) : canEditStock ? (
            <StockPanel item={item} busy={busy} setBusy={setBusy} onSaved={onSaved} apiBase={apiBase} />
          ) : (
            <ProductDetailsPanel
              item={item}
              links={links}
              linksState={linksState}
              duplicate={duplicate}
              canSeeCost={canSeeCost}
              canEditStock={false}
              canEditMeta={false}
              canManageStore={false}
              canViewIntegrations={canViewIntegrations}
              busy={busy}
              onRetryLinks={onRetryLinks}
              onOpenTab={onTabChange}
              onInline={() => {}}
            />
          )
        ) : null}

        {tab === "publish" ? (
          <>
            {canViewIntegrations ? (
              <StoreLinksPanel links={links} linksState={linksState} onRetry={onRetryLinks} />
            ) : null}
            {duplicate ? (
              <ProductDuplicatePanel
                sku={item.sku ?? ""}
                onDecision={() => {
                  onStoreStateChanged();
                }}
              />
            ) : null}
            {canManageStore && canViewIntegrations ? (
              <ProductPublicationPanel
                localId={item.id}
                links={links}
                duplicate={duplicate}
                open
                onQueued={() => {
                  onStoreStateChanged();
                }}
              />
            ) : (
              <p className={catalogueStyles.note}>
                انتشار دسته‌ای و اتصال فروشگاه تابع دسترسی کسب‌وکار هستند.
              </p>
            )}
          </>
        ) : null}
      </div>
    </CatalogueDrawer>
  );
}

function StoreLinksPanel({
  links,
  linksState,
  onRetry,
}: {
  links: ProductWooLink[];
  linksState: ProductWooLinkLoadState;
  onRetry: () => void;
}) {
  return (
    <section className={catalogueStyles.drawerStack} aria-label="فروشگاه ووکامرس">
      <h3 className="text-sm font-semibold">فروشگاه ووکامرس</h3>
      {linksState === "loading" ? (
        <p className={catalogueStyles.note}>در حال بررسی پیوندها…</p>
      ) : linksState === "unavailable" ? (
        <p className={catalogueStyles.note}>برای دیدن پیوند فروشگاه، دسترسی اتصال‌ها لازم است.</p>
      ) : linksState === "error" ? (
        <div className={catalogueStyles.note}>
          <span>وضعیت پیوندها دریافت نشد.</span>{" "}
          <button type="button" className={catalogueStyles.sortButton} onClick={onRetry}>
            تلاش دوباره
          </button>
        </div>
      ) : links.length === 0 ? (
        <div className={catalogueStyles.note}>
          <CataloguePill tone="neutral">بدون پیوند ووکامرس</CataloguePill>
          <p className="mt-2">این ردیف محلی است و به فروشگاه پیوند ندارد.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {links.map((link) => {
            const state = storeLinkState(link);
            return (
              <li key={`${link.connectionId}:${link.remoteId}`} className={catalogueStyles.note}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <CataloguePill
                    tone={
                      STORE_LINK_STATE_TONE[state] === "positive"
                        ? "ok"
                        : STORE_LINK_STATE_TONE[state] === "danger"
                          ? "bad"
                          : STORE_LINK_STATE_TONE[state] === "active"
                            ? "active"
                            : "neutral"
                    }
                  >
                    {STORE_LINK_STATE_LABEL[state]}
                  </CataloguePill>
                  <span className="font-medium text-foreground">WooCommerce · {link.storeName}</span>
                  <span className="text-muted-foreground" dir="ltr">
                    Woo ID: {link.remoteId}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>آخرین دریافت کاتالوگ: {displayLinkTime(link.lastCatalogueSyncAt)}</span>
                  {link.lastOutboundStatus ? (
                    <span>آخرین تأیید ارسال: {displayLinkTime(link.lastOutboundSentAt)}</span>
                  ) : null}
                </div>
                {link.lastOutboundError ? <p role="alert">آخرین خطای ارسال: {link.lastOutboundError}</p> : null}
                <Link
                  className="mt-1 inline-block text-[11px] text-primary underline-offset-4 hover:underline"
                  href={`/websites/wp/products?store=${encodeURIComponent(link.connectionId)}`}
                >
                  مدیریت این فروشگاه
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The drawer's default tab: the verbose catalogue facts and contextual actions. */
function ProductDetailsPanel({
  item,
  links,
  linksState,
  duplicate,
  canSeeCost,
  canEditStock,
  canEditMeta,
  canManageStore,
  canViewIntegrations,
  busy,
  onRetryLinks,
  onOpenTab,
  onInline,
}: {
  item: VariantSummary;
  links: ProductWooLink[];
  linksState: ProductWooLinkLoadState;
  duplicate: boolean;
  canSeeCost: boolean;
  canEditStock: boolean;
  canEditMeta: boolean;
  canManageStore: boolean;
  canViewIntegrations: boolean;
  busy: boolean;
  onRetryLinks: () => void;
  onOpenTab: (tab: DrawerTab) => void;
  onInline: (mode: "edit" | "content") => void;
}) {
  const money = useMoney();
  const isFamily = isVariantParent(item);
  const batches = "batches" in item && Array.isArray((item as VariantSummary & { batches?: { batchNumber: string; expiryDate: string | null; quantity: string }[] }).batches)
    ? ((item as VariantSummary & { batches?: { batchNumber: string; expiryDate: string | null; quantity: string }[] }).batches ?? [])
    : [];
  return (
    <div className={catalogueStyles.drawerStack}>
      <dl className={catalogueStyles.facts}>
        <Fact label="کد کالا" value={item.sku ?? "—"} mono />
        <Fact label="بارکد" value={item.barcode ?? "—"} mono />
        <Fact label="واحد اصلی" value={item.unit ?? "عدد"} />
        <Fact label="قیمت فروش" value={isFamily ? "—" : item.unitPrice != null ? money.format(item.unitPrice) : "تعیین نشده"} />
        {canSeeCost ? (
          <Fact label="قیمت خرید" value={isFamily ? "—" : item.unitCost != null ? money.format(item.unitCost) : "تعیین نشده"} />
        ) : null}
        <Fact label="وضعیت انتشار" value={PRODUCT_PUBLISH_STATUS_LABELS[item.publishStatus]} />
        <Fact label="آخرین تغییر" value={displayUpdatedDate(item.updatedAt)} />
        {item.parentName && !isFamily ? <Fact label="خانواده" value={item.parentName} /> : null}
      </dl>
      {item.attributes.length > 0 ? (
        <div className={catalogueStyles.note}>
          <p className="mb-1 font-semibold">ویژگی‌ها</p>
          <div className={catalogueStyles.statusStack}>
            {item.attributes.map((attribute) => (
              <CataloguePill key={attribute.name} tone="neutral">
                {attribute.name}: {attribute.value}
              </CataloguePill>
            ))}
          </div>
        </div>
      ) : null}
      {batches.length > 0 ? (
        <div className={catalogueStyles.note}>
          <p className="mb-1 font-semibold">بچ‌ها و تاریخ انقضا</p>
          <ul className="space-y-1">
            {batches.map((batch) => (
              <li key={batch.batchNumber}>
                بچ {batch.batchNumber}
                {batch.expiryDate ? ` · انقضا ${displayDateOnly(batch.expiryDate)}` : ""} · موجودی {formatQuantity(batch.quantity)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {canViewIntegrations ? (
        <StoreLinksPanel links={links} linksState={linksState} onRetry={onRetryLinks} />
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {canEditMeta ? (
          <V18Button size="sm" variant="default" onClick={() => onInline("edit")} disabled={busy}>
            ویرایش
          </V18Button>
        ) : null}
        {canEditStock && !isFamily ? (
          <V18Button size="sm" variant="default" onClick={() => onOpenTab("stock")} disabled={busy}>
            ورود کالا / قیمت
          </V18Button>
        ) : null}
        {canEditMeta ? (
          <V18Button size="sm" variant="default" onClick={() => onInline("content")} disabled={busy}>
            توضیحات و انتشار
          </V18Button>
        ) : null}
        {canManageStore && duplicate ? (
          <V18Button size="sm" variant="default" onClick={() => onOpenTab("publish")} disabled={busy}>
            بررسی محصول تکراری
          </V18Button>
        ) : null}
      </div>
    </div>
  );
}

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className={catalogueStyles.fact}>
      <dt>{label}</dt>
      <dd className={mono ? "tabular-nums" : undefined}>{value}</dd>
    </div>
  );
}

/**
 * The same receipt/price panel the old «کالاها» board carried — stock and the
 * shelf price stay one write path with the trade's own stock route.
 */
function StockPanel({
  item,
  busy,
  setBusy,
  onSaved,
  apiBase,
}: {
  item: VariantSummary;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSaved: () => void;
  apiBase: string;
}) {
  const money = useMoney();
  const [quantity, setQuantity] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [unitPrice, setUnitPrice] = useState(
    item.unitPrice != null ? String(money.toInput(item.unitPrice)) : "",
  );
  const [error, setError] = useState("");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const quantityText = quantity.trim();
    const unitCostText = unitCost.trim();
    const unitPriceText = unitPrice.trim();

    if (!quantityText && !unitPriceText && !unitCostText) {
      setError("تعداد ورودی یا قیمت فروش را وارد کنید.");
      return;
    }
    const quantityValue = quantityText ? Number(quantityText) : null;
    if (quantityValue != null && (!Number.isFinite(quantityValue) || quantityValue <= 0)) {
      setError("تعداد ورودی باید بزرگ‌تر از صفر باشد.");
      return;
    }
    if (quantityText && !unitCostText) {
      setError("بهای تمام‌شده برای ورود کالا لازم است.");
      return;
    }
    if (!quantityText && unitCostText) {
      setError("برای ثبت بهای تمام‌شده، تعداد ورودی را هم وارد کنید.");
      return;
    }
    const unitCostValue = unitCostText ? Number(unitCostText) : null;
    if (unitCostValue != null && !Number.isFinite(unitCostValue)) {
      setError("بهای تمام‌شده نامعتبر است.");
      return;
    }
    const unitPriceValue = unitPriceText ? Number(unitPriceText) : null;
    if (unitPriceValue != null && !Number.isFinite(unitPriceValue)) {
      setError("قیمت فروش نامعتبر است.");
      return;
    }

    setBusy(true);
    setError("");
    const { ok, data } = await api<{ error?: string; message?: string }>(`${apiBase}/items/${item.id}/stock`, {
      method: "POST",
      body: JSON.stringify({
        quantity: quantityText || undefined,
        unitCost: quantityText ? money.fromInput(Math.round(unitCostValue ?? 0)) : undefined,
        unitPrice: unitPriceText ? money.fromInput(Math.round(unitPriceValue ?? 0)) : undefined,
      }),
    });
    setBusy(false);
    if (!ok) {
      setError(data.message?.trim() || errorMessage(data.error));
      return;
    }
    setQuantity("");
    setUnitCost("");
    onSaved();
  }

  return (
    <form onSubmit={save} className={catalogueStyles.drawerStack}>
      <div className={catalogueStyles.facts}>
        <Fact label="موجودی فعلی" value={formatQuantity(item.quantity)} />
        <Fact label="کد کالا" value={item.sku ?? "—"} mono />
        {item.barcode ? <Fact label="بارکد" value={item.barcode} mono /> : null}
      </div>
      <div className={catalogueStyles.fields}>
        <label className={catalogueStyles.fieldLabel}>
          تعداد ورودی
          <PersianNumberInput
            className={inputClass}
            value={quantity}
            onChange={(event) => {
              setQuantity(event.target.value);
              setError("");
            }}
            inputMode="decimal"
            allowNegative={false}
            autoFocus
          />
        </label>
        <label className={catalogueStyles.fieldLabel}>
          بهای تمام‌شده هر واحد ({money.unitLabel})
          <PersianNumberInput
            className={inputClass}
            value={unitCost}
            onChange={(event) => {
              setUnitCost(event.target.value);
              setError("");
            }}
            inputMode="numeric"
            allowNegative={false}
          />
        </label>
        <label className={catalogueStyles.fieldLabel}>
          قیمت فروش هر واحد ({money.unitLabel})
          <PersianNumberInput
            className={inputClass}
            value={unitPrice}
            onChange={(event) => {
              setUnitPrice(event.target.value);
              setError("");
            }}
            inputMode="numeric"
            allowNegative={false}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <V18Button type="submit" size="sm" variant="primary" busy={busy} busyLabel="در حال ذخیره…">
          ذخیره
        </V18Button>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Publish status and the two descriptions of one product — saved through the
 * same `/api/products/items/[id]/meta` write path the add form's fields end up
 * in, so a family's text is edited on its parent row like any other item.
 */
function ContentPanel({
  item,
  busy,
  setBusy,
  onSaved,
}: {
  item: VariantSummary;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState<ProductContentValue>({
    publishStatus: item.publishStatus,
    shortDescription: item.shortDescription ?? "",
    longDescription: item.longDescription ?? "",
  });
  const [error, setError] = useState("");
  const dirty =
    value.publishStatus !== item.publishStatus ||
    value.shortDescription !== (item.shortDescription ?? "") ||
    value.longDescription !== (item.longDescription ?? "");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !dirty) return;
    setBusy(true);
    setError("");
    const { ok, data } = await api<{ error?: string; field?: string; message?: string }>(
      `/api/products/items/${item.id}/meta`,
      {
        method: "PATCH",
        body: JSON.stringify({
          publishStatus: value.publishStatus,
          shortDescription: value.shortDescription,
          longDescription: value.longDescription,
        }),
      },
    );
    setBusy(false);
    if (!ok) {
      setError(
        data.error === "text_too_long"
          ? "یکی از متن‌ها از حد مجاز بلندتر است."
          : data.message?.trim() || errorMessage(data.error),
      );
      return;
    }
    onSaved();
  }

  return (
    <form onSubmit={save} className={catalogueStyles.drawerStack}>
      <h3 className="text-sm font-semibold">توضیحات و انتشار</h3>
      <ProductContentFields
        value={value}
        onChange={(patch) => {
          setError("");
          setValue((current) => ({ ...current, ...patch }));
        }}
        facts={{
          name: item.parentName && item.kind === "variant_child" ? `${item.parentName} — ${item.name}` : item.name,
          sku: item.sku ?? undefined,
          unit: item.unit ?? undefined,
          attributes: item.attributes,
        }}
        disabled={busy}
      />
      <div className="flex flex-wrap items-center gap-3">
        <V18Button type="submit" size="sm" variant="primary" disabled={busy || !dirty} busy={busy} busyLabel="در حال ذخیره…">
          ذخیره
        </V18Button>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </form>
  );
}
