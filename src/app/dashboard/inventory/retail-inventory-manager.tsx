"use client";

/**
 * The retail adapter of the V20 inventory workspace.
 *
 * Retail keeps its own `items`/`item_stock` model, so every panel still reads
 * the `/api/stock/*` endpoints. The shell is the approved V20 one — two-row
 * command header, dark KPI strip, one section rail — and the 10 destinations
 * are the retail design's list: stock, warehouses, receipt/issue, documents,
 * items, counts, opening stock, purchases, returns, reports.
 */
import {
  BoxesIcon,
  ClipboardCheckIcon,
  FilePlus2Icon,
  FileTextIcon,
  LineChartIcon,
  PackageIcon,
  PackageOpenIcon,
  ShoppingCartIcon,
  Undo2Icon,
  WarehouseIcon,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { LoadingSkeleton } from "../page-chrome";
import { api, errorMessage, ErrorBox } from "../ui";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import {
  StockCountSection,
  type CountableItem,
} from "../stock/stock-count-section";
import {
  AddWarehouseSection,
  WarehouseListSection,
} from "../stock/warehouses-section";
import { DocumentFormSection } from "../stock/document-form-section";
import { DocumentsSection } from "../stock/documents-section";
import { StockLevelsSection } from "../stock/stock-levels-section";
import { PurchasesSection } from "../stock/purchases-section";
import { ReturnsSection } from "../stock/returns-section";
import { ReportsSection } from "../stock/reports-section";
import { OpeningStockSection } from "../stock/opening-stock-section";
import { RetailItemsSection } from "./retail-items-section";
import {
  InventoryCommandHeader,
  InventoryHero,
  InventorySectionRail,
  type InventoryHeroFigure,
  type InventorySectionDef,
  type InventorySectionGroup,
} from "./v20/inventory-v20-ui";
import { aggregateHero, sharePercent } from "./v20/inventory-hero";

const TABS = [
  { key: "stock-levels", label: "موجودی انبار", icon: BoxesIcon, group: "انبار" },
  { key: "warehouses", label: "لیست انبارها", icon: WarehouseIcon, group: "انبار" },
  { key: "document-new", label: "ثبت رسید / حواله", icon: FilePlus2Icon, group: "سند انبار" },
  { key: "documents", label: "رسید و حواله‌ها", icon: FileTextIcon, group: "سند انبار" },
  { key: "items", label: "اقلام انبار", icon: PackageIcon, group: "اقلام" },
  { key: "counts", label: "انبارگردانی", icon: ClipboardCheckIcon, group: "انبار" },
  { key: "opening-stock", label: "موجودی اول دوره", icon: PackageOpenIcon, group: "انبار" },
  { key: "purchases", label: "خرید", icon: ShoppingCartIcon, group: "اقلام" },
  { key: "returns", label: "برگشت کالا", icon: Undo2Icon, group: "اقلام" },
  { key: "reports", label: "گزارش‌ها", icon: LineChartIcon, group: "اقلام" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const GROUPS: ReadonlyArray<InventorySectionGroup<TabKey>> = ["انبار", "سند انبار", "اقلام"].map(
  (label) => ({
    label,
    keys: TABS.filter((tab) => tab.group === label).map((tab) => tab.key),
  }),
);

interface RetailWarehouse {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  item_count: string;
  stock_value_rial: string;
  low_stock_count: string;
  last_movement_at: string | null;
}

export function RetailInventoryManager({
  role,
  permissions,
}: {
  role?: string;
  permissions?: readonly string[];
}) {
  const money = useMoney();
  const tabParam = useSearchParams().get("tab");
  const [tab, setTab] = useState<TabKey>(
    () => TABS.find((item) => item.key === tabParam)?.key ?? "stock-levels",
  );
  const [sectionOpen, setSectionOpen] = useState(false);
  const [warehouses, setWarehouses] = useState<RetailWarehouse[]>([]);
  const [stockLocationId, setStockLocationId] = useState("");
  const [countItems, setCountItems] = useState<CountableItem[] | null>(null);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    setError("");
    setDone("");
  }, [tab]);

  const loadWarehouses = useCallback(() => {
    api<{ warehouses: RetailWarehouse[] }>("/api/stock/warehouses")
      .then(({ ok, data }) => {
        if (!ok) return;
        setWarehouses(data.warehouses ?? []);
        setStockLocationId((current) => current || data.warehouses?.find((w) => w.is_active)?.id || "");
        setSyncedAt(new Date());
      })
      .catch(() => undefined);
  }, []);
  useEffect(loadWarehouses, [loadWarehouses]);

  useEffect(() => {
    api<{ businessDay?: { businessDate?: string } }>("/api/business-day")
      .then(({ ok, data }) => {
        if (ok && data.businessDay?.businessDate) setBusinessDate(data.businessDay.businessDate);
      })
      .catch(() => undefined);
  }, []);

  const loadItems = useCallback(() => {
    if (!stockLocationId) {
      setCountItems([]);
      return;
    }
    api<{ items: CountableItem[]; error?: string }>(
      `/api/stock/items?locationId=${encodeURIComponent(stockLocationId)}`,
    )
      .then(({ ok, data }) => {
        if (ok) setCountItems(data.items);
        else {
          setCountItems([]);
          setError(errorMessage(data.error));
        }
      })
      .catch(() => {
        setCountItems([]);
        setError("دریافت اقلام انبار ناموفق بود؛ دوباره تلاش کنید.");
      });
  }, [stockLocationId]);
  useEffect(loadItems, [loadItems]);

  const hero = aggregateHero(
    warehouses.map((warehouse) => ({
      id: warehouse.id,
      is_active: warehouse.is_active,
      item_count: warehouse.item_count,
      stock_value_rial: warehouse.stock_value_rial,
      low_stock_count: warehouse.low_stock_count,
    })),
    null,
  );
  const figure: InventoryHeroFigure = {
    valueText: money.formatText(hero.valueRial, { withUnit: false }),
    itemCount: hero.itemCount,
    warehouseCount: hero.warehouseCount,
    lowCount: hero.lowCount,
    outCount: null,
    wasteText: null,
    okPct: sharePercent(hero.okCount, hero.itemCount),
    lowPct: sharePercent(hero.lowCount, hero.itemCount),
    outPct: null,
    asOf: businessDate ? formatJalali(businessDate) : null,
    systemLabel: "کالا",
    lastDocument: null,
    lastCount: null,
    openPurchases: null,
  };

  const railSections: ReadonlyArray<InventorySectionDef<TabKey>> = TABS.map((item) => ({
    key: item.key,
    label: item.label,
    icon: item.icon as LucideIcon,
    badge: item.key === "warehouses" ? warehouses.length || null : null,
  }));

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
              onClick={() => {
                setTab("document-new");
                setSectionOpen(true);
              }}
            >
              ثبت رسید / حواله
            </V18Button>
            <V18Button
              onClick={() => {
                loadWarehouses();
                loadItems();
                setRefreshNonce((nonce) => nonce + 1);
              }}
            >
              به‌روزرسانی
            </V18Button>
          </>
        }
        businessDate={businessDate ? formatJalali(businessDate) : null}
        warehouses={warehouses}
        warehouseId={stockLocationId}
        onWarehouseChange={(value) => {
          setStockLocationId(value);
          if (value) {
            setTab("stock-levels");
            setSectionOpen(true);
          }
        }}
        systemLabel="موجودی کالا"
        unitLabel={`واحد: ${money.unitLabel}`}
        industryLabel="صنف: فروشگاه"
      />

      <InventoryHero
        figure={figure}
        unitLabel={money.unitLabel}
        onLow={() => {
          setTab("stock-levels");
          setSectionOpen(true);
        }}
      />

      <ErrorBox>{error}</ErrorBox>
      {done ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{done}</p> : null}

      <div data-tour-id="inventory.workspace" className="mt-4">
        <InventorySectionRail
          idPrefix="stock"
          title="بخش‌های خرید و انبار"
          description="موجودی، اسناد، کالاها و عملیات خرید و برگشت."
          sections={railSections}
          groups={GROUPS}
          active={tab}
          onChange={setTab}
          open={sectionOpen}
          onOpenChange={setSectionOpen}
        >
          <div key={refreshNonce}>
            {tab === "stock-levels" ? (
              <StockLevelsSection locationId={stockLocationId} />
            ) : null}
            {tab === "warehouses" ? (
              <div className="space-y-4">
                <div className="flex justify-end">
                  <V18Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                    افزودن انبار
                  </V18Button>
                </div>
                <WarehouseListSection
                  onOpenStock={(locationId) => {
                    setStockLocationId(locationId);
                    setTab("stock-levels");
                    setSectionOpen(true);
                  }}
                />
              </div>
            ) : null}
            {tab === "document-new" ? (
              <DocumentFormSection
                onCreated={() => {
                  loadItems();
                  setTab("documents");
                }}
              />
            ) : null}
            {tab === "documents" ? <DocumentsSection /> : null}
            {tab === "items" ? <RetailItemsSection locationId={stockLocationId} /> : null}
            {tab === "counts" ? (
              countItems === null ? (
                <LoadingSkeleton rows={4} label="در حال بارگذاری اقلام برای انبارگردانی" />
              ) : (
                <StockCountSection
                  items={countItems}
                  onDone={setDone}
                  onError={setError}
                  reload={loadItems}
                  permissions={permissions}
                  warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
                  selectedWarehouseId={stockLocationId}
                  onWarehouseChange={(id) => setStockLocationId(id ?? "")}
                />
              )
            ) : null}
            {tab === "purchases" ? <PurchasesSection role={role} permissions={permissions} /> : null}
            {tab === "opening-stock" ? <OpeningStockSection /> : null}
            {tab === "returns" ? <ReturnsSection /> : null}
            {tab === "reports" ? <ReportsSection /> : null}
          </div>
        </InventorySectionRail>
      </div>

      <V18SlideOver
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="افزودن انبار"
        eyebrow="انبارها"
        description="هر انبار یک شعبهٔ مستقل است؛ نام باید یکتا باشد."
        width="sm"
      >
        {createOpen ? (
          <AddWarehouseSection
            onCreated={() => {
              setCreateOpen(false);
              loadWarehouses();
              setRefreshNonce((nonce) => nonce + 1);
            }}
          />
        ) : null}
      </V18SlideOver>
    </div>
  );
}
