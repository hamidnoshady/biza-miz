"use client";

/**
 * The retail adapter of the V20 inventory workspace.
 *
 * Retail keeps its own `items`/`item_stock` model, so every panel still reads
 * the `/api/stock/*` endpoints. Its sections live in the full-bleed V20 shell's
 * sidebar (`InventoryV20Shell` in `WorkspaceShell`) — the only section switcher
 * — and the 10 destinations are the retail design's list: stock, warehouses,
 * receipt/issue, documents, items, counts, opening stock, purchases, returns,
 * reports.
 */
import { FilePlus2Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { LoadingSkeleton } from "../page-chrome";
import { api, errorMessage, ErrorBox } from "../ui";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import { PERMISSIONS } from "@/lib/permissions";
import { INDUSTRY_LABELS, type Industry } from "@/lib/industries";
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
  RETAIL_INVENTORY_TABS,
  type RetailInventoryTabKey,
} from "./retail-nav";
import { useInventoryWorkspaceTab } from "./v20/inventory-shell-context";
import {
  InventoryCommandHeader,
  InventoryHero,
  type InventoryHeroFigure,
} from "./v20/inventory-v20-ui";
import { aggregateHero, sharePercent } from "./v20/inventory-hero";

type TabKey = RetailInventoryTabKey;

interface RetailWarehouse {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  item_count: string;
  stock_value_rial: string;
  low_stock_count: string;
  out_of_stock_count?: string;
  last_movement_at: string | null;
}

export function RetailInventoryManager({
  role,
  permissions,
  industry,
}: {
  role?: string;
  permissions?: readonly string[];
  industry?: Industry;
}) {
  const money = useMoney();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const warehouseParam = searchParams.get("warehouse");
  // Retail mutations (documents, warehouses, opening stock, reversal) all
  // require inventory.adjust on the server; keep their entry points in step.
  const canAdjust =
    role === "owner" ||
    role === "admin" ||
    Boolean(permissions?.includes(PERMISSIONS.inventoryAdjust));
  const [tab, setTab] = useInventoryWorkspaceTab<TabKey>(
    RETAIL_INVENTORY_TABS.find((item) => item.key === tabParam)?.key ?? "stock-levels",
  );
  const [warehouses, setWarehouses] = useState<RetailWarehouse[]>([]);
  const [stockLocationId, setStockLocationId] = useState(warehouseParam ?? "");
  const [countResult, setCountResult] = useState<{ locationId: string; items: CountableItem[] } | null>(null);
  const [countRevision, setCountRevision] = useState(0);
  const countItems = !stockLocationId ? [] : countResult?.locationId === stockLocationId ? countResult.items : null;
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [stockStatus, setStockStatus] = useState<"all" | "low" | "out" | "ok">("all");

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

  // Only the physical count workflow needs the complete countable catalogue.
  const loadItems = useCallback(() => setCountRevision((revision) => revision + 1), []);
  useEffect(() => {
    if (tab !== "counts") return;
    if (!stockLocationId) return;
    const controller = new AbortController();
    api<{ items: CountableItem[]; error?: string }>(
      `/api/stock/items?locationId=${encodeURIComponent(stockLocationId)}`,
      { signal: controller.signal },
    )
      .then(({ ok, data }) => {
        if (controller.signal.aborted) return;
        if (ok) setCountResult({ locationId: stockLocationId, items: data.items });
        else {
          setCountResult({ locationId: stockLocationId, items: [] });
          setError(errorMessage(data.error));
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCountResult({ locationId: stockLocationId, items: [] });
        setError("دریافت اقلام انبار ناموفق بود؛ دوباره تلاش کنید.");
      });
    return () => controller.abort();
  }, [stockLocationId, tab, countRevision]);

  // The overview must describe the same branch as the stock-levels table and
  // its filter cards. A selected warehouse scopes the whole hero (value,
  // counts and composition); only the explicit "all warehouses" choice keeps
  // the aggregate strip.
  const scopedWarehouses = stockLocationId
    ? warehouses.filter((warehouse) => warehouse.id === stockLocationId)
    : warehouses;
  const hero = aggregateHero(
    scopedWarehouses.map((warehouse) => ({
      id: warehouse.id,
      is_active: warehouse.is_active,
      item_count: warehouse.item_count,
      stock_value_rial: warehouse.stock_value_rial,
      low_stock_count: warehouse.low_stock_count,
      out_of_stock_count: warehouse.out_of_stock_count ?? null,
    })),
    null,
  );
  const figure: InventoryHeroFigure = {
    valueText: money.formatText(hero.valueRial, { withUnit: false }),
    itemCount: hero.itemCount,
    warehouseCount: hero.warehouseCount,
    lowCount: hero.lowCount,
    outCount: hero.outCount,
    wasteText: null,
    okPct: sharePercent(hero.okCount, hero.itemCount),
    lowPct: sharePercent(hero.lowCount, hero.itemCount),
    outPct: sharePercent(hero.outCount, hero.itemCount),
    asOf: businessDate ? formatJalali(businessDate) : null,
    systemLabel: "کالا",
    lastDocument: null,
    lastCount: null,
    openPurchases: null,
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
              onClick={() => {
                setTab("document-new");
              }}
              disabled={!canAdjust}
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
          }
        }}
        systemLabel="موجودی کالا"
        unitLabel={`واحد: ${money.unitLabel}`}
        industryLabel={`صنف: ${industry ? INDUSTRY_LABELS[industry] : "انبار"}`}
      />

      <InventoryHero
        figure={figure}
        unitLabel={money.unitLabel}
        onLow={() => {
          setStockStatus("low");
          setTab("stock-levels");
        }}
        onOut={() => {
          setStockStatus("out");
          setTab("stock-levels");
        }}
      />

      <ErrorBox>{error}</ErrorBox>
      {done ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{done}</p> : null}

      <div data-tour-id="inventory.workspace" className="mt-4">
        <div key={refreshNonce} className="min-w-0 space-y-4">
            {tab === "stock-levels" ? (
              <StockLevelsSection
                locationId={stockLocationId}
                onLocationChange={setStockLocationId}
                statusFilter={stockStatus}
                onStatusFilterChange={setStockStatus}
              />
            ) : null}
            {tab === "warehouses" ? (
              <WarehouseListSection
                onCreate={canAdjust ? () => setCreateOpen(true) : undefined}
                onOpenStock={(locationId) => {
                  setStockLocationId(locationId);
                  setTab("stock-levels");
                }}
              />
            ) : null}
            {tab === "document-new" ? (
              <DocumentFormSection
                canAdjust={canAdjust}
                onCreated={() => {
                  loadItems();
                  setTab("documents");
                }}
              />
            ) : null}
            {tab === "documents" ? <DocumentsSection readOnly={!canAdjust} /> : null}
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
            {tab === "opening-stock" ? <OpeningStockSection canAdjust={canAdjust} /> : null}
            {tab === "returns" ? <ReturnsSection /> : null}
            {tab === "reports" ? <ReportsSection /> : null}
        </div>
      </div>

      <V18SlideOver
        open={createOpen && canAdjust}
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
