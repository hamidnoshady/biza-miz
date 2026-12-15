"use client";

/**
 * The `/accounting/menu` workspace shell — issue #844.
 *
 * One page, one permission-aware tab strip: «آیتم‌ها» / «دسته‌ها» /
 * «افزودنی‌ها» / «تاریخچه قیمت». It loads the canonical menu tree (the same
 * `/api/menu` the POS sells from, through `toRestaurantMenu`) plus the
 * items-tab «آخرین تغییر قیمت» column, owns the create/edit item Sheet and
 * the dedicated price-change dialog, and hands each tab its slice of the data
 * with one shared mutation runner — every panel mutates through the same
 * `run`, so busy state, error copy and the post-mutation reload are
 * identical everywhere.
 *
 * No import/export, no Settings rail: bulk file movement lives only in
 * «ورود و خروج داده» (Data Transfer).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  UtensilsIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  LoadingSkeleton,
  PageHeader,
  PageShell,
  TabBar,
  TabPanel,
  type Tab,
} from "@/app/dashboard/page-chrome";
import { ErrorBox, api } from "@/app/dashboard/ui";
import { toPersianDigits } from "@/lib/digits";
import styles from "./menu-v19.module.css";
import { menuErrorMessage } from "./menu-errors";
import {
  toRestaurantMenu,
  type MenuTreePayload,
  type RestaurantMenuData,
  type RestaurantMenuItem,
} from "@/lib/restaurant-menu";
import type { PriceChangeSource } from "@/lib/menu-price-sources";
import { ItemsPanel } from "./items-panel";
import { CategoriesPanel } from "./categories-panel";
import { ModifiersPanel } from "./modifiers-panel";
import { PriceHistoryPanel } from "./price-history-panel";
import { ItemSheet } from "./item-sheet";
import { PriceChangeDialog } from "./price-change-dialog";

type TabKey = "items" | "categories" | "modifiers" | "history";

/**
 * Row 2 of the V19 café header: the four sections, labelled as the approved
 * design labels them («دسته‌ها» / «افزودنی‌ها»). Counts are attached at render
 * time from the loaded tree — a tab never shows a number the data does not
 * have, so «تاریخچه قیمت» stays count-free until a real total is available.
 */
const TABS: readonly Tab<TabKey>[] = [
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

export function MenuWorkspace({ canEdit }: { canEdit: boolean }) {
  const [data, setData] = useState<RestaurantMenuData | null>(null);
  const [latest, setLatest] = useState<LatestChanges>({});
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<TabKey>("items");

  // The item Sheet and the price dialog are workspace-level because more than
  // one surface opens them (header CTA, row menu, detail card).
  const [sheet, setSheet] = useState<
    | null
    | { mode: "create" }
    | { mode: "edit"; itemId: string; focusAddons?: boolean }
  >(null);
  const [priceItemId, setPriceItemId] = useState<string | null>(null);
  /** The single-mutation gate `run` checks; see the comment there. */
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    setLoadFailed(false);
    try {
      const [tree, latestResult] = await Promise.all([
        api<MenuTreePayload>("/api/menu"),
        api<{ latest?: LatestChanges }>("/api/menu/price-history?latest=1"),
      ]);
      if (!tree.ok) {
        setLoadFailed(true);
        return;
      }
      setData(toRestaurantMenu(tree.data));
      setLatest(latestResult.ok ? (latestResult.data.latest ?? {}) : {});
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = useCallback<Runner>(
    // The generic signature is the exported `Runner`; fn's body type flows
    // straight through to the resolved value.
    async <T extends Record<string, unknown>>(
      fn: () => Promise<{ ok: boolean; data: T }>,
    ) => {
      // One mutation at a time. `busy` disables the CTAs, but a disabled
      // button is a UI affordance, not a guarantee: a double click inside the
      // same tick, an Enter key repeat or a slow re-render can all reach here
      // twice, and the second call would create a second item (issue #911).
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

  const headerActions = (
    <>
      {canEdit ? (
        <Button onClick={() => setSheet({ mode: "create" })}>
          <PlusIcon className="size-4" data-icon="inline-start" />
          افزودن آیتم منو
        </Button>
      ) : null}
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          setError("");
          setNotice("");
          void reload();
        }}
      >
        <RefreshCwIcon className="size-4" data-icon="inline-start" />
        به‌روزرسانی
      </Button>
    </>
  );

  const tabs: readonly Tab<TabKey>[] = data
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
    <PageShell>
      <PageHeader
        title="مدیریت منو"
        description="آیتم‌ها، دسته‌ها، افزودنی‌ها و تاریخچهٔ قیمت منوی این شعبه. تغییر قیمت از مسیر اختصاصی و ثبت‌شده انجام می‌شود."
        actions={headerActions}
      />
      <ErrorBox>{error}</ErrorBox>
      {notice ? (
        <p className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
          {notice}
        </p>
      ) : null}

      <TabBar
        idPrefix="menu-workspace"
        label="بخش‌های مدیریت منو"
        tabs={tabs}
        active={tab}
        onChange={setTab}
        className="mb-4 overflow-x-auto"
      />

      {loadFailed ? (
        <div className="space-y-4">
          <ErrorBox>بارگذاری منو ممکن نشد. اتصال را بررسی و دوباره تلاش کنید.</ErrorBox>
          <Button variant="outline" onClick={() => void reload()}>
            تلاش دوباره
          </Button>
        </div>
      ) : !data ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <>
          <MenuMetricStrip data={data} onOpenTab={setTab} />
          <TabPanel idPrefix="menu-workspace" active={tab}>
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
            {tab === "modifiers" ? <ModifiersPanel
                data={data}
                canEdit={canEdit}
                run={run}
                onNotice={setNotice}
              /> : null}
            {tab === "history" ? <PriceHistoryPanel data={data} /> : null}
          </TabPanel>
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
    </PageShell>
  );
}

/**
 * The approved café metric strip — four tiles over the real menu tree.
 *
 * Tiles 3 and 4 are the section switches, exactly as the design specifies, so
 * the counts double as navigation. Every number is computed from `data`; none
 * is a fixture.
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

  return (
    <div className={styles.metricBar}>
      <span className={styles.crosshairTl} aria-hidden="true">+</span>
      <span className={styles.crosshairTr} aria-hidden="true">+</span>
      <span className={styles.crosshairBl} aria-hidden="true">+</span>
      <span className={styles.crosshairBr} aria-hidden="true">+</span>
      <div className={styles.metricGrid}>
        <div className={styles.metric}>
          <div className={styles.metricLabel}>
            <span>کل آیتم‌های منو</span>
            <UtensilsIcon size={14} aria-hidden="true" />
          </div>
          <div className={styles.metricValue}>{toPersianDigits(String(totalItems))} آیتم</div>
          <div className={styles.metricSub}>
            در {toPersianDigits(String(data.categories.length))} دسته‌بندی
          </div>
        </div>

        <div className={`${styles.metric} ${styles.metricIsClear}`}>
          <div className={styles.metricLabel}>
            <span>فعال در صندوق</span>
            <CheckIcon size={14} aria-hidden="true" />
          </div>
          <div className={styles.metricValue}>{toPersianDigits(String(activeItems))} آیتم</div>
          <div className={styles.metricSub}>
            {toPersianDigits(String(totalItems - activeItems))} آیتم موقتاً ناموجود
          </div>
        </div>

        <button type="button" className={styles.metric} onClick={() => onOpenTab("categories")}>
          <div className={styles.metricLabel}>
            <span>تعداد دسته‌ها</span>
            <LayersIcon size={14} aria-hidden="true" />
          </div>
          <div className={styles.metricValue}>
            {toPersianDigits(String(data.categories.length))} دسته
          </div>
          <div className={styles.metricSub}>
            {toPersianDigits(String(activeCategories))} دسته فعال در منو
          </div>
        </button>

        <button type="button" className={styles.metric} onClick={() => onOpenTab("modifiers")}>
          <div className={styles.metricLabel}>
            <span>گروه‌های افزودنی</span>
            <SlidersHorizontalIcon size={14} aria-hidden="true" />
          </div>
          <div className={styles.metricValue}>
            {toPersianDigits(String(data.modifierGroups.length))} گروه
          </div>
          <div className={styles.metricSub}>
            {toPersianDigits(String(data.modifiers.length))} گزینهٔ قابل انتخاب
          </div>
        </button>
      </div>
    </div>
  );
}
