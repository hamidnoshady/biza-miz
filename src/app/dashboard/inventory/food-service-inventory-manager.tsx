"use client";

/**
 * The inventory workspace's V20 shell.
 *
 * The approved design (`docs/design/bizamiz-inventory-v20.html`) replaces the
 * page-local tab strip with one section rail, adds the two-row command header
 * and the dark inventory KPI strip, and keeps every screen on its real API.
 * The rail is the only section switcher; the header's filters are the
 * warehouse scope, the business date and the costing/unit/industry facts.
 */
import {
  ArrowLeftRightIcon,
  BarcodeIcon,
  BookOpenIcon,
  BoxesIcon,
  ClipboardCheckIcon,
  FactoryIcon,
  FilePlus2Icon,
  FileTextIcon,
  PackageIcon,
  RotateCwIcon,
  ShoppingCartIcon,
  Trash2Icon,
  TruckIcon,
  WarehouseIcon,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { LoadingSkeleton } from "@/app/dashboard/page-chrome";
import { V18Alert, V18Button } from "@/app/dashboard/v18/v18-ui";
import { useMoney } from "@/components/money/money-context";
import { formatJalali, jalaliToIsoDate, todayJalali } from "@/lib/jalali";
import { INDUSTRY_LABELS, type Industry } from "@/lib/industries";
import { PERMISSIONS } from "@/lib/permissions";
import { api, ErrorBox } from "../ui";
import {
  INVENTORY_TABS,
  INVENTORY_TAB_GROUPS,
  visibleInventoryTabs,
  type InventoryTabKey as TabKey,
} from "./inventory-nav";
import { ItemsSection } from "./items-section";
import { ProductionSection } from "./production-section";
import { RecipesSection } from "./recipes-section";
import { SuppliersSection } from "./suppliers-section";
import { PurchasesSection } from "./purchases-section";
import { WasteSection } from "./waste-section";
import { StockCountsSection } from "./stock-counts-section";
import { BarcodesSection } from "./barcodes-section";
import { TransfersSection } from "./transfers-section";
import { WarehousesSection, type Warehouse } from "./warehouses-section";
import { DocumentDrawer, DocumentFormSection } from "./document-form-section";
import { DocumentsSection } from "./documents-section";
import { StockSection } from "./stock-section";
import { InventoryLedgerSection } from "./inventory-ledger-section";
import { PeriodicClosingsSection } from "./periodic-closings-section";
import {
  InventoryCommandHeader,
  InventoryHero,
  InventorySectionRail,
  type InventoryHeroFigure,
  type InventorySectionDef,
  type InventorySectionGroup,
} from "./v20/inventory-v20-ui";
import { aggregateHero, sharePercent, type HeroLevelTotals } from "./v20/inventory-hero";

export interface InventoryItem {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  reorder_level: string | number | null;
  avg_cost: string | number;
  purchase_unit: string | null;
  purchase_unit_factor: string | number;
  is_active: boolean;
  /** Made in-house through a production formula rather than bought (Phase 29). */
  is_produced: boolean;
  /** Reference photo from «کتابخانهٔ رسانه» — what the visual counter matches against (0149). */
  image_media_id: string | null;
  stock: number;
}
export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  is_active: boolean;
  partyId?: string | null;
  partyName?: string | null;
  partyPhone?: string | null;
  partyActive?: boolean | null;
  displayName?: string | null;
  displayPhone?: string | null;
}
export interface MenuItemRef {
  id: string;
  name: string;
}
export interface ModifierRef {
  id: string;
  name: string;
  group_id: string;
  group_name: string;
}
export interface RecipeLink {
  menu_item_id: string;
  inventory_item_id: string;
  quantity: string | number;
}
export interface ModifierRecipeLink {
  modifier_id: string;
  inventory_item_id: string;
  quantity_delta: string | number;
}

interface InventoryData {
  items: InventoryItem[];
  suppliers: Supplier[];
  menuItems: MenuItemRef[];
  modifiers: ModifierRef[];
  recipes: RecipeLink[];
  modifierRecipes: ModifierRecipeLink[];
  costingMethod: "fifo" | "lifo" | "weighted_average" | null;
  inventorySystem: "perpetual" | "periodic" | null;
}

type StockLevelsTotals = HeroLevelTotals;

interface HeroExtras {
  wasteRial: string | null;
  lastDocument: string | null;
  lastCount: string | null;
  openPurchases: number | null;
}

const EMPTY_EXTRAS: HeroExtras = {
  wasteRial: null,
  lastDocument: null,
  lastCount: null,
  openPurchases: null,
};

const TAB_ICONS: Record<TabKey, LucideIcon> = {
  warehouses: WarehouseIcon,
  stock: BoxesIcon,
  counts: ClipboardCheckIcon,
  "periodic-closings": ClipboardCheckIcon,
  "documents-new": FilePlus2Icon,
  documents: FileTextIcon,
  ledger: BookOpenIcon,
  items: PackageIcon,
  production: FactoryIcon,
  recipes: BookOpenIcon,
  suppliers: TruckIcon,
  purchases: ShoppingCartIcon,
  waste: Trash2Icon,
  transfers: ArrowLeftRightIcon,
  barcodes: BarcodeIcon,
};

const TABS = INVENTORY_TABS.map((tab) => ({
  ...tab,
  icon: TAB_ICONS[tab.key],
}));

function visibleTabs(system: "perpetual" | "periodic" | null) {
  const visible = new Set(visibleInventoryTabs(system).map((t) => t.key));
  return TABS.filter((t) => visible.has(t.key));
}

const GROUPS: ReadonlyArray<InventorySectionGroup<TabKey>> = INVENTORY_TAB_GROUPS.map((group) => ({
  label: group.label,
  keys: group.keys,
}));

export function FoodServiceInventoryManager({
  role,
  permissions,
  industry,
  helpAction,
}: {
  role: string;
  permissions?: readonly string[];
  /** The business's trade — the header's industry pill is a real label, not «کافه». */
  industry?: Industry;
  /** The page's help control (a server-rendered button), in the header's action row. */
  helpAction?: ReactNode;
}) {
  const money = useMoney();
  const tabParam = useSearchParams().get("tab");
  const [tab, setTab] = useState<TabKey>(
    () => TABS.find((item) => item.key === tabParam)?.key ?? "warehouses",
  );
  const [sectionOpen, setSectionOpen] = useState(false);
  const [data, setData] = useState<InventoryData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [warehouses, setWarehouses] = useState<Warehouse[] | null>(null);
  const [warehouseId, setWarehouseId] = useState("");
  const [stockStatus, setStockStatus] = useState<"all" | "low" | "out" | "ok">("all");
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  const [activeLocationName, setActiveLocationName] = useState<string | null>(null);
  const [hero, setHero] = useState<ReturnType<typeof aggregateHero> | null>(null);
  const [extras, setExtras] = useState<HeroExtras>(EMPTY_EXTRAS);
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [documentDrawerOpen, setDocumentDrawerOpen] = useState(false);

  const canAdjust =
    role === "owner" ||
    role === "admin" ||
    Boolean(permissions?.includes(PERMISSIONS.inventoryAdjust));

  useEffect(() => setError(""), [tab]);

  useEffect(() => {
    if (data && !visibleTabs(data.inventorySystem).some((item) => item.key === tab)) {
      setTab("warehouses");
    }
  }, [data, tab]);

  const load = useCallback(() => {
    api<InventoryData & { error?: string }>("/api/inventory")
      .then(({ ok, data }) => {
        if (ok) {
          setData(data);
          setSyncedAt(new Date());
        } else setError(errorMessage(data.error));
      })
      .catch(() => setError("دریافت اطلاعات انبار ناموفق بود؛ دوباره تلاش کنید."));
  }, []);
  useEffect(load, [load]);

  const loadSupport = useCallback(async () => {
    const [warehouseResult, businessDayResult] = await Promise.all([
      api<{ warehouses: Warehouse[] }>("/api/inventory/warehouses"),
      api<{ businessDay?: { businessDate?: string }; locationName?: string }>(
        "/api/business-day",
      ),
    ]);
    const list = warehouseResult.ok ? warehouseResult.data.warehouses : [];
    if (warehouseResult.ok) {
      setWarehouses(list);
      setWarehouseId((current) => current || list.find((w) => w.is_active)?.id || "");
    }
    if (businessDayResult.ok && businessDayResult.data.businessDay?.businessDate) {
      setBusinessDate(businessDayResult.data.businessDay.businessDate);
    }
    if (businessDayResult.ok) {
      setActiveLocationName(businessDayResult.data.locationName ?? null);
    }

    // The status split is only meaningful over the same set as the totals, so
    // it is read from every active warehouse and dropped to «unknown» if any
    // read fails — never shown as zero.
    const active = list.filter((warehouse) => warehouse.is_active);
    let levels: StockLevelsTotals[] | null = null;
    if (active.length > 0) {
      const results = await Promise.all(
        active.map((warehouse) =>
          api<{ totals: StockLevelsTotals }>(
            `/api/inventory/stock-levels?locationId=${encodeURIComponent(warehouse.id)}`,
          ),
        ),
      );
      if (results.every((result) => result.ok && result.data.totals)) {
        levels = results.map((result) => result.data.totals);
      }
    }
    if (warehouseResult.ok) setHero(aggregateHero(list, levels));

    const today = todayJalali();
    const from = jalaliToIsoDate(today.jy, today.jm, 1);
    const to = jalaliToIsoDate(today.jy, today.jm, today.jd);
    const [waste, documents, counts, purchases] = await Promise.all([
      api<{ totalCost?: number }>(
        `/api/inventory/waste/analytics?from=${from}&to=${to}`,
      ),
      api<{
        documents?: Array<{
          kind: "receipt" | "issue";
          voucher_number: string | null;
          business_date: string;
        }>;
      }>("/api/inventory/warehouse-documents?limit=1"),
      api<{
        counts?: Array<{
          counted_at: string;
          shortage_value: string;
          surplus_value: string;
        }>;
      }>("/api/inventory/stock-counts"),
      api<{ pagination?: { total?: number } }>(
        "/api/inventory/purchases?status=ordered",
      ),
    ]);

    const latestDocument = documents.ok ? documents.data.documents?.[0] : undefined;
    const latestCount = counts.ok ? counts.data.counts?.[0] : undefined;
    const shortage = Number(latestCount?.shortage_value ?? 0);
    const surplus = Number(latestCount?.surplus_value ?? 0);
    setExtras({
      wasteRial:
        waste.ok && typeof waste.data.totalCost === "number"
          ? String(Math.round(waste.data.totalCost))
          : null,
      lastDocument: latestDocument
        ? `${latestDocument.kind === "receipt" ? "رسید" : "حواله"} ${
            latestDocument.voucher_number ?? ""
          } — ${formatJalali(latestDocument.business_date)}`.trim()
        : null,
      lastCount: latestCount
        ? `${formatJalali(latestCount.counted_at)} — ${
            shortage > 0
              ? `کسری ${money.formatText(latestCount.shortage_value)}`
              : surplus > 0
                ? `اضافه ${money.formatText(latestCount.surplus_value)}`
                : "بدون مغایرت"
          }`
        : null,
      openPurchases: purchases.ok
        ? (purchases.data.pagination?.total ?? null)
        : null,
    });
  }, [money]);

  useEffect(() => {
    void loadSupport();
  }, [loadSupport]);

  async function run(
    fn: () => Promise<{ ok: boolean; data: { error?: string } }>,
    onError?: (message: string) => void,
  ) {
    setBusy(true);
    setError("");
    const { ok, data } = await fn();
    setBusy(false);
    if (!ok) {
      const message = errorMessage(data.error);
      setError(message);
      onError?.(message);
      return false;
    }
    load();
    void loadSupport();
    return true;
  }

  function refresh() {
    load();
    void loadSupport();
    setRefreshNonce((nonce) => nonce + 1);
  }

  const tabs = data ? visibleTabs(data.inventorySystem) : TABS;
  const railSections = useMemo<ReadonlyArray<InventorySectionDef<TabKey>>>(
    () =>
      tabs.map((item) => ({
        key: item.key,
        label: item.label,
        icon: item.icon,
        // Only a figure this screen actually knows: the warehouse count. No
        // invented badge on a section whose number is not read.
        badge: item.key === "warehouses" && warehouses ? warehouses.length : null,
      })),
    [tabs, warehouses],
  );

  if (!data) {
    return (
      <div>
        {error ? (
          <div className="space-y-3">
            <ErrorBox>{error}</ErrorBox>
            <V18Button onClick={load}>تلاش دوباره</V18Button>
          </div>
        ) : (
          <LoadingSkeleton rows={3} />
        )}
      </div>
    );
  }

  const systemLabel =
    data.inventorySystem === "periodic" ? "سیستم ادواری" : "سیستم دائمی · بهای دقیق";
  const unitLabel = `واحد: ${money.unitLabel}`;
  const industryLabel = `صنف: ${industry ? INDUSTRY_LABELS[industry] : "انبار"}`;
  const figure: InventoryHeroFigure = {
    valueText: hero ? money.formatText(hero.valueRial, { withUnit: false }) : null,
    itemCount: hero?.itemCount ?? null,
    warehouseCount: hero?.warehouseCount ?? null,
    lowCount: hero?.lowCount ?? null,
    outCount: hero?.outCount ?? null,
    wasteText:
      extras.wasteRial !== null
        ? money.formatText(extras.wasteRial, { withUnit: false })
        : null,
    okPct: hero ? sharePercent(hero.okCount, hero.itemCount) : null,
    lowPct: hero ? sharePercent(hero.lowCount, hero.itemCount) : null,
    outPct: hero ? sharePercent(hero.outCount, hero.itemCount) : null,
    asOf: businessDate ? formatJalali(businessDate) : null,
    systemLabel: data.inventorySystem === "periodic" ? "ادواری" : "دائمی",
    lastDocument: extras.lastDocument,
    lastCount: extras.lastCount,
    openPurchases: extras.openPurchases,
  };

  return (
    <div className="v18-surface-root min-w-0">
      <InventoryCommandHeader
        title="انبار"
        syncLabel={
          syncedAt ? `آخرین به‌روزرسانی: ${formatJalali(syncedAt, { withTime: true })}` : null
        }
        actions={
          <>
            <V18Button
              variant="primary"
              icon={FilePlus2Icon}
              onClick={() => setDocumentDrawerOpen(true)}
              disabled={!canAdjust || data.inventorySystem === "periodic"}
            >
              ثبت رسید / حواله
            </V18Button>
            <V18Button icon={RotateCwIcon} onClick={refresh} busy={busy} busyLabel="در حال به‌روزرسانی…">
              به‌روزرسانی
            </V18Button>
            {helpAction}
          </>
        }
        businessDate={businessDate ? formatJalali(businessDate) : null}
        warehouses={warehouses ?? []}
        warehouseId={warehouseId}
        onWarehouseChange={(value) => {
          setWarehouseId(value);
          if (value) {
            setTab("stock");
            setSectionOpen(true);
          }
        }}
        systemLabel={systemLabel}
        unitLabel={unitLabel}
        industryLabel={industryLabel}
      />

      <InventoryHero
        figure={figure}
        unitLabel={money.unitLabel}
        onLow={() => {
          setStockStatus("low");
          setTab("stock");
          setSectionOpen(true);
        }}
        onOut={() => {
          setStockStatus("out");
          setTab("stock");
          setSectionOpen(true);
        }}
      />

      <ErrorBox>{error}</ErrorBox>

      {!canAdjust ? (
        <V18Alert tone="warn" title="حالت فقط مشاهده">
          دکمه‌های ثبت و اصلاح غیرفعال‌اند و سمت سرور هم همان مجوز را الزام می‌کند.
        </V18Alert>
      ) : null}
      {data.inventorySystem === "periodic" && tab !== "warehouses" && tab !== "stock" ? (
        <V18Alert tone="info" title="سیستم ادواری">
          انبارگردانی، ثبت رسید/حواله، تولید، ضایعات و انتقال پنهان می‌شوند و «بستن دوره»
          جای آن‌ها را می‌گیرد. فهرست رسید و حواله‌های گذشته فقط خواندنی می‌ماند.
        </V18Alert>
      ) : null}

      <div data-tour-id="inventory.workspace" className="mt-4">
        <InventorySectionRail
          idPrefix="inventory"
          title="بخش‌های انبار"
          description="انبارها، اسناد، اقلام و عملیات — همه در یک مسیر."
          sections={railSections}
          groups={GROUPS}
          active={tab}
          onChange={setTab}
          open={sectionOpen}
          onOpenChange={setSectionOpen}
        >
          <div key={refreshNonce}>
            {tab === "warehouses" ? (
              <WarehousesSection
                onOpenStock={(locationId) => {
                  setWarehouseId(locationId);
                  setStockStatus("all");
                  setTab("stock");
                  setSectionOpen(true);
                }}
                onChanged={loadSupport}
                canAdjust={canAdjust}
              />
            ) : null}
            {tab === "stock" ? (
              <StockSection
                locationId={warehouseId}
                onLocationChange={setWarehouseId}
                warehouses={warehouses}
                initialStatus={stockStatus}
                onStatusChange={setStockStatus}
              />
            ) : null}
            {tab === "counts" ? (
              <StockCountsSection
                items={data.items}
                busy={busy}
                run={run}
                canAdjust={canAdjust}
                locationName={activeLocationName}
              />
            ) : null}
            {tab === "periodic-closings" ? (
              <PeriodicClosingsSection items={data.items} busy={busy} run={run} />
            ) : null}
            {tab === "documents-new" ? (
              <DocumentFormSection
                canAdjust={canAdjust}
                onCreated={() => {
                  load();
                  void loadSupport();
                  setTab("documents");
                }}
              />
            ) : null}
            {tab === "documents" ? (
              <DocumentsSection
                readOnly={data.inventorySystem === "periodic"}
                onNewDocument={
                  data.inventorySystem === "periodic"
                    ? undefined
                    : () => {
                        setTab("documents-new");
                        setSectionOpen(true);
                      }
                }
              />
            ) : null}
            {tab === "ledger" ? <InventoryLedgerSection locationId={warehouseId} /> : null}
            {tab === "items" ? (
              <ItemsSection
                items={data.items}
                busy={busy}
                run={run}
                canAdjust={canAdjust}
                onOpenBarcodes={() => {
                  setTab("barcodes");
                  setSectionOpen(true);
                }}
              />
            ) : null}
            {tab === "production" ? (
              <ProductionSection items={data.items} busy={busy} run={run} />
            ) : null}
            {tab === "recipes" ? (
              <RecipesSection
                items={data.items}
                menuItems={data.menuItems}
                modifiers={data.modifiers}
                recipes={data.recipes}
                modifierRecipes={data.modifierRecipes}
                busy={busy}
                run={run}
              />
            ) : null}
            {tab === "suppliers" ? (
              <SuppliersSection
                suppliers={data.suppliers}
                busy={busy}
                run={run}
                locationName={activeLocationName}
                canAdjust={canAdjust}
              />
            ) : null}
            {tab === "purchases" ? (
              <PurchasesSection
                items={data.items}
                suppliers={data.suppliers}
                busy={busy}
                run={run}
                inventorySystem={data.inventorySystem}
                role={role}
                permissions={permissions}
              />
            ) : null}
            {tab === "waste" ? (
              <WasteSection items={data.items} busy={busy} run={run} />
            ) : null}
            {tab === "transfers" ? (
              <TransfersSection busy={busy} run={run} />
            ) : null}
            {tab === "barcodes" ? (
              <BarcodesSection items={data.items} busy={busy} />
            ) : null}
          </div>
        </InventorySectionRail>
      </div>

      <DocumentDrawer
        open={documentDrawerOpen}
        onClose={() => setDocumentDrawerOpen(false)}
        onCreated={() => {
          load();
          void loadSupport();
          setTab("documents");
          setSectionOpen(true);
        }}
      />
    </div>
  );
}

export type Runner = (
  fn: () => Promise<{ ok: boolean; data: { error?: string } }>,
  onError?: (message: string) => void,
) => Promise<boolean>;

function errorMessage(code: string | undefined): string {
  const map: Record<string, string> = {
    missing_fields: "فیلدهای الزامی را پر کنید.",
    invalid_reorder_level: "آستانه سفارش مجدد معتبر نیست.",
    invalid_purchase_unit_factor:
      "ضریب تبدیل واحد خرید باید بزرگ‌تر از صفر باشد.",
    not_found: "پیدا نشد.",
    item_not_found: "قلم انبار پیدا نشد.",
    supplier_not_found: "تأمین‌کننده پیدا نشد.",
    supplier_required: "برای دریافت نسیه، انتخاب تأمین‌کننده الزامی است.",
    no_items: "حداقل یک قلم لازم است.",
    invalid_item: "یکی از اقلام معتبر نیست.",
    invalid_quantity: "مقدار باید عددی بزرگ‌تر از صفر و حداکثر دارای ۹ رقم اعشار باشد.",
    invalid_waste_reason: "دلیل ضایعات را انتخاب کنید.",
    invalid_purchase_date: "تاریخ خرید معتبر نیست.",
    invalid_transition: "این تغییر وضعیت خرید مجاز نیست.",
    purchase_received_cannot_delete:
      "خرید دریافت‌شده برای حفظ موجودی و اسناد حسابداری قابل حذف نیست.",
    purchase_received_cannot_edit:
      "خرید دریافت‌شده قابل ویرایش نیست؛ برای اصلاح از «برگشت به تأمین‌کننده» استفاده کنید.",
    invalid_supplier_return: "اطلاعات برگشت به تأمین‌کننده کامل نیست.",
    fiscal_period_locked: "دورهٔ مالی این تاریخ قفل شده و ثبت سند در آن ممکن نیست.",
    fiscal_period_soft_closed:
      "دورهٔ مالی این تاریخ بستهٔ موقت است؛ برای ثبت در آن، مجوز «بستن دورهٔ مالی» لازم است.",
    fiscal_period_not_defined:
      "این تاریخ در هیچ دورهٔ مالیِ تعریف‌شده‌ای قرار نمی‌گیرد. در حسابداری، بخش «سال‌ها و دوره‌های مالی»، سال شمسیِ مربوط را تعریف کنید؛ تا آن زمان ثبت سند پذیرفته نمی‌شود.",
    received_purchase_not_found: "خرید دریافت‌شده پیدا نشد.",
    supplier_return_purchase_item_not_found:
      "قلم انتخاب‌شده متعلق به این خرید نیست.",
    supplier_return_lot_required: "برای این قلم، لایهٔ موجودی معتبر پیدا نشد.",
    supplier_return_lot_not_found: "موجودی قابل برگشت برای این قلم پیدا نشد.",
    supplier_return_lot_mismatch: "لایهٔ انتخاب‌شده متعلق به این ردیفِ خرید نیست.",
    quantity_underflow: "مقدار برگشت از موجودی باقی‌مانده بیشتر است.",
    purchase_cancelled_cannot_edit: "خرید لغوشده قابل ویرایش نیست.",
    output_item_not_found: "قلم انبارِ محصول پیدا نشد.",
    formula_name_taken: "فرمولی با این نام قبلاً ثبت شده است.",
    formula_not_found: "فرمول تولید پیدا نشد.",
    formula_inactive: "این فرمول غیرفعال است و امکان ثبت تولید با آن نیست.",
    formula_has_no_inputs: "برای این فرمول هنوز ماده‌ای ثبت نشده است.",
    formula_cycle:
      "این ماده خودش (به‌طور مستقیم یا غیرمستقیم) از همین محصول ساخته می‌شود و حلقه ایجاد می‌کند.",
    invalid_yield: "مقدار تولید معتبر نیست.",
    invalid_batches: "تعداد بار پخت معتبر نیست.",
    invalid_conversion_cost: "هزینهٔ تبدیل معتبر نیست.",
    run_not_found: "سند تولید پیدا نشد.",
    run_not_reversible: "این سند تولید قابل برگشت نیست.",
    already_reversed: "این سند تولید قبلاً برگشت خورده است.",
    production_output_consumed:
      "بخشی از محصول این تولید فروخته یا مصرف شده است؛ برای اصلاح از ضایعات یا شمارش انبار استفاده کنید.",
    consumption_layer_settled:
      "کسری یکی از مواد این تولید با خرید بعدی تسویه شده است و برگشت آن ممکن نیست.",
    production_reversal_inconsistent:
      "برگشت این تولید با ارقام ثبت‌شده هم‌خوان نیست.",
    quantity_precision_exceeded: "مقدار بیش از ۹ رقم اعشار دارد؛ عدد را گرد کنید.",
    invalid_rial: "مبلغ واردشده معتبر نیست.",
    periodic_system_unsupported:
      "این عملیات در سیستم ادواری در دسترس نیست؛ بهای تمام‌شده در «بستن دوره» محاسبه می‌شود.",
    invalid_line:
      "یکی از سندها کامل نیست؛ قلم را انتخاب کنید و مقدار معتبر وارد کنید.",
    location_not_found: "انبار انتخاب‌شده پیدا نشد.",
    location_inactive: "این انبار غیرفعال است؛ انبار دیگری را انتخاب کنید.",
    receipt_value_required:
      "رسید بدون ارزش ثبت نمی‌شود؛ برای هر قلم قیمت واحد بزرگ‌تر از صفر وارد کنید.",
    rial_out_of_range: "مبلغ واردشده بسیار بزرگ است؛ عدد را بررسی کنید.",
    inventory_exact_cutover_required:
      "موجودی این قلم هنوز به سیستم بهای دقیق منتقل نشده است؛ ابتدا عملیات انتقال (cutover) را اجرا کنید.",
    no_location: "شعبه‌ای ثبت نشده است.",
    unauthorized: "وارد نشده‌اید.",
    forbidden: "دسترسی مجاز نیست.",
    bad_request: "درخواست نامعتبر بود.",
    ledger_account_missing:
      "یکی از حساب‌های مورد نیاز سیستم در سرفصل حساب‌ها یافت نشد. سرفصل حساب‌ها را بررسی کنید.",
  };
  return map[code ?? ""] ?? "خطای غیرمنتظره. دوباره تلاش کنید.";
}
