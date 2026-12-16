"use client";

/**
 * The `/accounting/menu` workspace shell — issue #844, in the unified
 * Accounting catalogue dialect.
 *
 * One page, one permission-aware tab strip: «آیتم‌ها» / «دسته‌ها» /
 * «افزودنی‌ها» / «تاریخچه قیمت». It loads the canonical menu tree (the same
 * `/api/menu` the POS sells from, through `toRestaurantMenu`) plus the
 * items-tab «آخرین تغییر» column, owns the create/edit item drawer and the
 * dedicated price-change drawer, and hands each tab its slice of the data
 * with one shared mutation runner.
 *
 * A branch switch stays mounted (the shell calls `router.refresh`, not a
 * navigation), so the read re-runs on the shared resource-identity generation
 * with its previous request aborted, and any open item/price drawer for the
 * old branch is closed instead of showing stale details.
 *
 * No import/export, no Settings rail: bulk file movement lives only in
 * «ورود و خروج داده» (Data Transfer).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CheckIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  UtensilsIcon,
} from "lucide-react";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import { api } from "@/app/dashboard/ui";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { menuErrorMessage } from "./menu-errors";
import {
  toRestaurantMenu,
  type MenuTreePayload,
  type RestaurantMenuData,
  type RestaurantMenuItem,
} from "@/lib/restaurant-menu";
import type { PriceChangeSource } from "@/lib/menu-price-sources";
import { useResourceIdentityGeneration } from "@/app/dashboard/resource-identity";
import {
  CatalogueHeader,
  CatalogueKpiStrip,
  CatalogueKpiStripSkeleton,
  CataloguePanel,
  CatalogueSkeletonList,
  CatalogueState,
  CatalogueTabs,
  type CatalogueMetricTile,
  type CatalogueTab,
} from "@/app/dashboard/catalogue/catalogue-ui";
import { TriangleAlertIcon } from "lucide-react";
import { ItemsPanel } from "./items-panel";
import { CategoriesPanel } from "./categories-panel";
import { ModifiersPanel } from "./modifiers-panel";
import { PriceHistoryPanel } from "./price-history-panel";
import { ItemSheet } from "./item-sheet";
import { PriceChangeDialog } from "./price-change-dialog";
import catalogueStyles from "@/app/dashboard/catalogue/catalogue.module.css";

type TabKey = "items" | "categories" | "modifiers" | "history";

const TABS: readonly CatalogueTab<TabKey>[] = [
  { key: "items", label: "آیتم‌ها" },
  { key: "categories", label: "دسته‌ها" },
  { key: "modifiers", label: "افزودنی‌ها" },
  { key: "history", label: "تاریخچه قیمت" },
];

/** What `GET /api/menu/price-history?latest=1` answers for the items column. */
export type LatestChange = {
  changedAt: string;
  oldPriceRial: number;
  newPriceRial: number;
  source: PriceChangeSource;
};
export type LatestChanges = Record<string, LatestChange>;

/**
 * One mutation: busy → call → surface the Persian error (both on the page and
 * back to the caller, so a dialog can keep itself open with the reason) →
 * reload on success. The response body is passed through so callers can read
 * server facts (a created id, a `deactivated` flag).
 */
export type Runner = <T extends Record<string, unknown>>(
  fn: () => Promise<{ ok: boolean; data: T }>,
) => Promise<{ ok: boolean; error?: string; data: T }>;

/** Shown when a second mutation is started while the first is still open. */
const CONCURRENT_MUTATION_MESSAGE = "درخواست قبلی هنوز در حال انجام است؛ کمی صبر کنید.";

export function MenuWorkspace({
  canEdit,
  helpSlot,
}: {
  canEdit: boolean;
  helpSlot?: ReactNode;
}) {
  const [data, setData] = useState<RestaurantMenuData | null>(null);
  const [latest, setLatest] = useState<LatestChanges>({});
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<TabKey>("items");

  const [sheet, setSheet] = useState<
    | null
    | { mode: "create" }
    | { mode: "edit"; itemId: string; focusAddons?: boolean }
  >(null);
  const [priceItemId, setPriceItemId] = useState<string | null>(null);
  const inFlight = useRef(false);
  const requestSeq = useRef(0);
  const identityGeneration = useResourceIdentityGeneration();
  const lastIdentityRef = useRef<number | null>(null);

  const fetchData = useCallback(async (signal?: AbortSignal) => {
    const seq = ++requestSeq.current;
    setLoadFailed(false);
    try {
      const [tree, latestResult] = await Promise.all([
        api<MenuTreePayload>("/api/menu", { signal }),
        api<{ latest?: LatestChanges }>("/api/menu/price-history?latest=1", { signal }),
      ]);
      if (signal?.aborted || seq !== requestSeq.current || tree.aborted) return;
      if (!tree.ok) {
        setLoadFailed(true);
        setLoading(false);
        return;
      }
      setData(toRestaurantMenu(tree.data));
      setLatest(latestResult.ok ? (latestResult.data.latest ?? {}) : {});
      setLoadedAt(Date.now());
      setLoading(false);
    } catch {
      if (!signal?.aborted && seq === requestSeq.current) {
        setLoadFailed(true);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (lastIdentityRef.current !== identityGeneration) {
      lastIdentityRef.current = identityGeneration;
      // Never carry an old branch's drawer/selection into the new branch.
      setData(null);
      setLatest({});
      setSheet(null);
      setPriceItemId(null);
      setNotice("");
      setError("");
      setLoading(true);
    }
    void fetchData(controller.signal);
    return () => controller.abort();
  }, [identityGeneration, fetchData]);

  const reload = useCallback(async () => {
    await fetchData();
  }, [fetchData]);

  const run = useCallback<Runner>(
    async <T extends Record<string, unknown>>(
      fn: () => Promise<{ ok: boolean; data: T }>,
    ) => {
      if (inFlight.current) {
        return { ok: false as const, error: CONCURRENT_MUTATION_MESSAGE, data: {} as T };
      }
      inFlight.current = true;
      setBusy(true);
      setError("");
      setNotice("");
      let result: { ok: boolean; data: T };
      try {
        result = await fn();
      } catch {
        setBusy(false);
        inFlight.current = false;
        const message = "ارتباط با سرور برقرار نشد. دوباره تلاش کنید.";
        setError(message);
        return { ok: false as const, error: message, data: {} as T };
      }
      setBusy(false);
      if (!result.ok) {
        const code =
          typeof result.data.error === "string" ? (result.data.error as string) : undefined;
        const message = menuErrorMessage(code);
        setError(message);
        inFlight.current = false;
        return { ok: false as const, error: message, data: result.data };
      }
      try {
        await reload();
      } finally {
        inFlight.current = false;
      }
      return { ok: true as const, data: result.data };
    },
    [reload],
  );

  const itemsById = useMemo(
    () => new Map((data?.items ?? []).map((item) => [item.id, item])),
    [data],
  );
  const priceItem = priceItemId ? (itemsById.get(priceItemId) ?? null) : null;
  const sheetItemId = sheet?.mode === "edit" ? sheet.itemId : null;
  const sheetItem = sheetItemId ? (itemsById.get(sheetItemId) ?? null) : null;

  const sync: { tone: "ready" | "loading" | "error"; label: string } = loadFailed
    ? { tone: "error", label: "ارتباط برقرار نشد" }
    : loading || !data
      ? { tone: "loading", label: "در حال دریافت" }
      : {
          tone: "ready",
          label: `همگام${loadedAt ? ` · ${formatJalali(new Date(loadedAt), { withTime: true, timeZone: "Asia/Tehran" })}` : ""}`,
        };

  const tabs: readonly CatalogueTab<TabKey>[] = data
    ? TABS.map((entry) =>
        entry.key === "items"
          ? { ...entry, count: data.items.length }
          : entry.key === "categories"
            ? { ...entry, count: data.categories.length }
            : entry.key === "modifiers"
              ? { ...entry, count: data.modifierGroups.length }
              : entry,
      )
    : TABS;

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${catalogueStyles.page}`}>
        <CatalogueHeader
          title="مدیریت منو"
          description="مدیریت آیتم‌ها، دسته‌ها، افزودنی‌ها و تاریخچهٔ قیمت."
          sync={sync}
          scope={
            <>
              <LayersIcon size={12} aria-hidden="true" />
              منوی صندوق و سایت
            </>
          }
          tabs={
            <CatalogueTabs
              label="بخش‌های مدیریت منو"
              tabs={tabs}
              active={tab}
              onChange={setTab}
              idPrefix="menu-workspace"
              panelId="menu-workspace-panel"
            />
          }
          actions={
            <>
              {canEdit ? (
                <V18Button
                  variant="primary"
                  size="sm"
                  icon={PlusIcon}
                  onClick={() => setSheet({ mode: "create" })}
                >
                  افزودن آیتم
                </V18Button>
              ) : null}
              <V18Button
                size="sm"
                icon={RefreshCwIcon}
                disabled={busy}
                onClick={() => {
                  setError("");
                  setNotice("");
                  void reload();
                }}
              >
                به‌روزرسانی
              </V18Button>
              {helpSlot}
            </>
          }
        />

        {error ? (
          <div role="alert" className="mb-4">
            <p className={catalogueStyles.note}>{error}</p>
          </div>
        ) : null}
        {notice ? (
          <p role="status" className={`${catalogueStyles.note} mb-4`}>
            {notice}
          </p>
        ) : null}

        {loadFailed ? (
          <CataloguePanel title="آیتم‌های منوی کافه و رستوران" titleId="menu-items-title">
            <CatalogueState
              tone="error"
              role="alert"
              icon={TriangleAlertIcon}
              title="بارگذاری منو ممکن نشد. اتصال را بررسی و دوباره تلاش کنید."
              action={
                <V18Button size="sm" icon={RefreshCwIcon} onClick={() => void reload()}>
                  تلاش دوباره
                </V18Button>
              }
            />
          </CataloguePanel>
        ) : !data ? (
          <>
            <CatalogueKpiStripSkeleton label="در حال خواندن شاخص‌های منو" />
            <CataloguePanel title="آیتم‌های منوی کافه و رستوران" titleId="menu-items-title">
              <CatalogueSkeletonList rows={6} label="در حال خواندن منو" />
            </CataloguePanel>
          </>
        ) : (
          <>
            <MenuMetricStrip data={data} onOpenTab={setTab} />
            <div id="menu-workspace-panel" role="tabpanel" aria-label="بخش‌های مدیریت منو">
              {tab === "items" ? (
                <ItemsPanel
                  data={data}
                  latest={latest}
                  canEdit={canEdit}
                  busy={busy}
                  run={run}
                  onOpenItem={(item, focusAddons) =>
                    setSheet(
                      item === null
                        ? { mode: "create" }
                        : { mode: "edit", itemId: item.id, focusAddons },
                    )
                  }
                  onChangePrice={(item) => setPriceItemId(item.id)}
                  onNotice={setNotice}
                />
              ) : null}
              {tab === "categories" ? (
                <CategoriesPanel
                  data={data}
                  canEdit={canEdit}
                  busy={busy}
                  run={run}
                  onNotice={setNotice}
                />
              ) : null}
              {tab === "modifiers" ? (
                <ModifiersPanel data={data} canEdit={canEdit} run={run} onNotice={setNotice} />
              ) : null}
              {tab === "history" ? <PriceHistoryPanel data={data} /> : null}
            </div>
          </>
        )}

        {sheet && (sheet.mode === "create" || sheetItem) ? (
          <ItemSheet
            mode={sheet.mode}
            item={sheet.mode === "edit" ? sheetItem : null}
            initialFocusAddons={sheet.mode === "edit" ? (sheet.focusAddons ?? false) : false}
            data={
              data ?? { categories: [], items: [], modifierGroups: [], modifiers: [], itemModifierGroups: [] }
            }
            canEdit={canEdit}
            busy={busy}
            run={run}
            onClose={() => setSheet(null)}
            onCreated={(id) => {
              setNotice("");
              setSheet({ mode: "edit", itemId: id });
            }}
            onChangePrice={(item) => setPriceItemId(item.id)}
          />
        ) : null}

        {priceItem ? (
          <PriceChangeDialog
            item={priceItem}
            busy={busy}
            run={run}
            onClose={() => setPriceItemId(null)}
            onNotice={setNotice}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * The café metric strip over the real menu tree, using the shared dark KPI
 * bar. Tiles 3 and 4 are the section switches, so the counts double as
 * navigation. Every number is computed from `data`; none is a fixture.
 */
function MenuMetricStrip({
  data,
  onOpenTab,
}: {
  data: RestaurantMenuData;
  onOpenTab: (tab: TabKey) => void;
}) {
  const totalItems = data.items.length;
  const activeItems = data.items.filter((item) => item.isActive).length;
  const activeCategories = data.categories.filter((category) => category.isActive).length;
  const tiles: CatalogueMetricTile[] = [
    {
      key: "total",
      label: "کل آیتم‌های منو",
      value: `${toPersianDigits(totalItems)} آیتم`,
      hint: `در ${toPersianDigits(data.categories.length)} دسته‌بندی`,
      icon: UtensilsIcon,
    },
    {
      key: "active",
      label: "فعال در صندوق",
      value: `${toPersianDigits(activeItems)} آیتم`,
      hint: `${toPersianDigits(totalItems - activeItems)} آیتم موقتاً ناموجود`,
      icon: CheckIcon,
      tone: "ok",
    },
    {
      key: "categories",
      label: "تعداد دسته‌ها",
      value: `${toPersianDigits(data.categories.length)} دسته`,
      hint: `${toPersianDigits(activeCategories)} دسته فعال در منو`,
      icon: LayersIcon,
      onClick: () => onOpenTab("categories"),
    },
    {
      key: "modifiers",
      label: "گروه‌های افزودنی",
      value: `${toPersianDigits(data.modifierGroups.length)} گروه`,
      hint: `${toPersianDigits(data.modifiers.length)} گزینهٔ قابل انتخاب`,
      icon: SlidersHorizontalIcon,
      onClick: () => onOpenTab("modifiers"),
    },
  ];
  return <CatalogueKpiStrip ariaLabel="شاخص‌های منو" tiles={tiles} />;
}
