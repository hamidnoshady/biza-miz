"use client";

/**
 * Tab «آیتم‌ها» — issue #844's canonical desktop table with a purpose-built
 * mobile list.
 *
 * Desktop: one `DataTable` — آیتم (thumb + name + SKU) / دسته / قیمت فروش /
 * افزودنی‌ها / وضعیت / آخرین تغییر قیمت / `…`. The whole row opens the edit
 * Sheet; secondary actions live only inside `…`, so the row is never a wall
 * of buttons. Mobile: compact cards (48–56px thumb, name + category, price,
 * status, one `…`) that open the same Sheet — the card opens detail, the `…`
 * owns the actions, and nothing scrolls horizontally.
 *
 * Price edits never happen here: «تغییر قیمت» opens the dedicated audited
 * dialog, which posts to `/api/menu/items/:id/price-change`.
 *
 * «ترتیب» is the manual ordering the till sells from. Each move posts the
 * *whole* new ordering of the item's category to `/api/menu/reorder` in one
 * request: two single-row patches could succeed one at a time and leave two
 * items sharing a sort slot, and the pair is not what the POS reads.
 */
import { useDeferredValue, useMemo, useState } from "react";
import {
  ArrowDownIcon,
  ArrowDownUpIcon,
  ArrowUpIcon,
  MoreHorizontalIcon,
  MoveIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { EmptyState, StatusBadge } from "@/app/dashboard/page-chrome";
import { FilterChip, FilterChipRow, SearchField } from "@/app/dashboard/filters";
import { ErrorBox, Field, api } from "@/app/dashboard/ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { MenuItemImage } from "@/app/dashboard/menu-item-image";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import type {
  RestaurantMenuData,
  RestaurantMenuItem,
} from "@/lib/restaurant-menu";
import { PRICE_SOURCE_LABELS } from "@/lib/menu-price-sources";
import type { LatestChanges, Runner } from "./menu-workspace";
import styles from "./menu-v19.module.css";

type StatusFilter = "all" | "active" | "inactive";

/**
 * The three sortable columns of the approved café table. «ترتیب منو» (the
 * stored sale order) is the default and is what the manual arrows change;
 * pressing a header sorts the view without touching that stored order.
 */
type SortKey = "menu" | "name" | "category" | "price";

export function ItemsPanel({
  data,
  latest,
  canEdit,
  busy,
  run,
  onOpenItem,
  onChangePrice,
  onNotice,
}: {
  data: RestaurantMenuData;
  latest: LatestChanges;
  canEdit: boolean;
  busy: boolean;
  run: Runner;
  onOpenItem: (item: RestaurantMenuItem | null, focusAddons?: boolean) => void;
  onChangePrice: (item: RestaurantMenuItem) => void;
  onNotice: (message: string) => void;
}) {
  const money = useMoney();
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "menu", dir: 1 });
  const [moveTarget, setMoveTarget] = useState<RestaurantMenuItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RestaurantMenuItem | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [reorderError, setReorderError] = useState("");

  function sortBy(key: SortKey) {
    setSort((current) =>
      current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: 1 },
    );
  }

  /**
   * Each item's position inside its own category, in the stored order — the
   * order the POS grid and the waiter screen sell from.
   *
   * Reordering reassigns this whole list, not the two rows the operator
   * swapped: the filtered/sorted view on screen is only how they found the
   * row, and writing the view back would silently reorder everything the
   * filter hid.
   */
  const menuOrder = useMemo(() => {
    const byCategory = new Map<string, RestaurantMenuItem[]>();
    for (const row of data.items) {
      const key = row.categoryId ?? "";
      const list = byCategory.get(key);
      if (list) list.push(row);
      else byCategory.set(key, [row]);
    }
    const positions = new Map<string, { ids: string[]; index: number }>();
    for (const list of byCategory.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "fa"));
      const ids = list.map((row) => row.id);
      list.forEach((row, index) => positions.set(row.id, { ids, index }));
    }
    return positions;
  }, [data.items]);

  const canMoveItem = (item: RestaurantMenuItem, direction: -1 | 1) => {
    const position = menuOrder.get(item.id);
    if (!position) return false;
    const target = position.index + direction;
    return target >= 0 && target < position.ids.length;
  };

  async function moveItem(item: RestaurantMenuItem, direction: -1 | 1) {
    const position = menuOrder.get(item.id);
    if (!position) return;
    const target = position.index + direction;
    if (target < 0 || target >= position.ids.length) return;
    setReorderError("");
    const ids = [...position.ids];
    ids[position.index] = ids[target];
    ids[target] = item.id;
    const result = await run(() =>
      api("/api/menu/reorder", {
        method: "POST",
        body: JSON.stringify({ entity: "items", ids }),
      }),
    );
    if (result.ok) {
      onNotice(
        `ترتیب «${item.name}» ذخیره شد؛ همین ترتیب در صندوق و صفحهٔ سفارش‌گیر هم اعمال می‌شود.`,
      );
    } else {
      setReorderError(result.error ?? "");
    }
  }

  const categoriesById = useMemo(
    () => new Map(data.categories.map((c) => [c.id, c])),
    [data.categories],
  );
  const { itemModifierGroups } = data;
  const linksByItem = useMemo(() => {
    const map = new Map<string, typeof itemModifierGroups>();
    for (const link of itemModifierGroups) {
      const list = map.get(link.menuItemId);
      if (list) list.push(link);
      else map.set(link.menuItemId, [link]);
    }
    return map;
  }, [itemModifierGroups]);

  const statusCounts = useMemo(() => {
    let active = 0;
    for (const item of data.items) if (item.isActive) active += 1;
    return { all: data.items.length, active, inactive: data.items.length - active };
  }, [data.items]);

  /** Category id → item count, for the category chips' counts. */
  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of data.items) {
      const key = item.categoryId ?? "";
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [data.items]);

  const filtersActive =
    search.trim() !== "" || categoryId !== "" || status !== "all" || sort.key !== "menu";

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const categoryOrder = new Map(data.categories.map((c) => [c.id, c.sortOrder]));
    let rows = data.items.filter((item) => {
      if (categoryId && item.categoryId !== categoryId) return false;
      if (status === "active" && !item.isActive) return false;
      if (status === "inactive" && item.isActive) return false;
      if (q) {
        const haystack = `${item.name} ${item.sku ?? ""} ${item.description ?? ""}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    const dir = sort.dir;
    if (sort.key === "name") {
      rows = [...rows].sort((a, b) => a.name.localeCompare(b.name, "fa") * dir);
    } else if (sort.key === "price") {
      rows = [...rows].sort((a, b) => (a.price - b.price) * dir);
    } else if (sort.key === "category") {
      rows = [...rows].sort((a, b) => {
        const ca = categoryOrder.get(a.categoryId ?? "") ?? Number.MAX_SAFE_INTEGER;
        const cb = categoryOrder.get(b.categoryId ?? "") ?? Number.MAX_SAFE_INTEGER;
        return (ca - cb || a.sortOrder - b.sortOrder) * dir;
      });
    } else {
      // «ترتیب منو» — the order the till sells from: category order, then the
      // item's own stored position inside it.
      rows = [...rows].sort((a, b) => {
        const ca = categoryOrder.get(a.categoryId ?? "") ?? Number.MAX_SAFE_INTEGER;
        const cb = categoryOrder.get(b.categoryId ?? "") ?? Number.MAX_SAFE_INTEGER;
        return ca - cb || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "fa");
      });
    }
    return rows;
  }, [data.items, data.categories, deferredSearch, categoryId, status, sort]);

  const clearFilters = () => {
    setSearch("");
    setCategoryId("");
    setStatus("all");
    setSort({ key: "menu", dir: 1 });
  };

  async function toggleActive(item: RestaurantMenuItem) {
    await run(() =>
      api(`/api/menu/items/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !item.isActive }),
      }),
    );
  }

  function SortTh({ sortKey, label, numeric }: { sortKey: SortKey; label: string; numeric?: boolean }) {
    const active = sort.key === sortKey;
    return (
      <Th numeric={numeric}>
        <button
          type="button"
          onClick={() => sortBy(sortKey)}
          aria-label={`مرتب‌سازی بر اساس ${label}`}
          className="inline-flex items-center gap-1 text-inherit"
        >
          {label}
          <span aria-hidden="true" className="text-xs opacity-70">
            {active ? (sort.dir === 1 ? "▲" : "▼") : "↕"}
          </span>
        </button>
      </Th>
    );
  }

  const categoryChips = data.categories.slice().sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <div className="space-y-3">
      <div className={styles.panelHead}>
        <div>
          <h2 className={styles.panelTitle}>آیتم‌های منوی کافه و رستوران</h2>
          <p className={styles.panelDesc}>
            کنترل لحظه‌ای موجودی در صندوق، تغییر قیمت با ثبت خودکار در تاریخچه و اتصال به
            افزودنی‌ها.
          </p>
        </div>
        <span className={styles.countPill}>{toPersianDigits(String(filtered.length))} آیتم</span>
      </div>

      {/* Toolbar — search, then the approved category chips carrying real
          counts; the availability filter sits at the end so search and the
          category stay the primary way to find an item. */}
      <div className="space-y-2.5">
        <SearchField
          value={search}
          onChange={setSearch}
          label="جستجوی آیتم بر اساس نام یا کد کالا"
          placeholder="جستجوی نام آیتم یا توضیحات…"
          className="w-full sm:max-w-sm"
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <FilterChipRow
            label="فیلتر دسته‌بندی منو"
            className="flex-nowrap overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0"
          >
            <FilterChip selected={categoryId === ""} onClick={() => setCategoryId("")}>
              همه
              <span className="ms-1 tabular-nums opacity-70">
                {toPersianDigits(String(statusCounts.all))}
              </span>
            </FilterChip>
            {categoryChips.map((category) => (
              <FilterChip
                key={category.id}
                selected={categoryId === category.id}
                onClick={() => setCategoryId(category.id)}
              >
                {category.name}
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(String(categoryCounts.get(category.id) ?? 0))}
                </span>
              </FilterChip>
            ))}
          </FilterChipRow>
          <div className="flex flex-wrap items-center gap-2">
            <FilterChipRow
              label="فیلتر وضعیت آیتم"
              className="flex-nowrap overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0"
            >
              <FilterChip selected={status === "all"} onClick={() => setStatus("all")}>
                همه
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(String(statusCounts.all))}
                </span>
              </FilterChip>
              <FilterChip selected={status === "active"} onClick={() => setStatus("active")}>
                موجود
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(String(statusCounts.active))}
                </span>
              </FilterChip>
              <FilterChip selected={status === "inactive"} onClick={() => setStatus("inactive")}>
                ناموجود
                <span className="ms-1 tabular-nums opacity-70">
                  {toPersianDigits(String(statusCounts.inactive))}
                </span>
              </FilterChip>
            </FilterChipRow>
            {filtersActive ? (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                پاک‌کردن فیلترها
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <ErrorBox>{reorderError}</ErrorBox>

      {filtered.length === 0 ? (
        filtersActive ? (
          <EmptyState title="آیتمی با این فیلترها پیدا نشد" action={
            <Button variant="outline" onClick={clearFilters}>
              پاک‌کردن فیلترها
            </Button>
          }>
            جستجو یا فیلتر وضعیت را تغییر دهید.
          </EmptyState>
        ) : (
          <EmptyState
            title="هنوز آیتمی در منو نیست"
            action={
              canEdit ? (
                <Button onClick={() => onOpenItem(null)}>
                  <PlusIcon className="size-4" data-icon="inline-start" />
                  افزودن آیتم منو
                </Button>
              ) : undefined
            }
          >
            اولین آیتم را با نام، دسته و قیمت فروش بسازید.
          </EmptyState>
        )
      ) : (
        <>
          {/* Desktop — the approved four columns */}
          <div className="hidden md:block">
            <DataTable caption="فهرست آیتم‌های منو">
              <DataTableHead>
                <SortTh sortKey="name" label="آیتم منو" />
                <SortTh sortKey="category" label="دسته‌بندی" />
                <SortTh sortKey="price" label="قیمت و آخرین تغییر" numeric />
                <Th>
                  <span>وضعیت و عملیات</span>
                </Th>
              </DataTableHead>
              <DataTableBody>
                {filtered.map((item) => {
                  const linkCount = (linksByItem.get(item.id) ?? []).length;
                  const lastChange = latest[item.id];
                  const delta = lastChange
                    ? lastChange.newPriceRial - lastChange.oldPriceRial
                    : 0;
                  return (
                    <DataTableRow key={item.id}>
                      <Td>
                        <span className={styles.itemCell}>
                          <MenuItemImage
                            mediaId={item.imageMediaId}
                            url={item.imageUrl}
                            className={styles.itemThumb}
                            iconClassName="size-4"
                          />
                          <span className={styles.itemBlock}>
                            <span className={styles.itemNameLine}>
                              <button
                                type="button"
                                onClick={() => onOpenItem(item)}
                                className={styles.itemName}
                                aria-label={`ویرایش ${item.name}`}
                              >
                                {item.name}
                              </button>
                              {linkCount > 0 ? (
                                <span className={styles.optionChip}>
                                  {toPersianDigits(String(linkCount))} گروه افزودنی
                                </span>
                              ) : null}
                            </span>
                            <span className={styles.metaLine}>
                              {item.description?.trim() ||
                                item.sku ||
                                (item.isActive ? "آماده سفارش در صندوق" : "موقتاً ناموجود")}
                            </span>
                          </span>
                        </span>
                      </Td>
                      <Td>
                        <span className={styles.optionChip}>
                          {item.categoryId
                            ? (categoriesById.get(item.categoryId)?.name ?? "بدون دسته")
                            : "بدون دسته"}
                        </span>
                      </Td>
                      <Td numeric>
                        <span className={styles.priceStrong}>{money.format(item.price)}</span>
                        <span className={styles.metaLine}>
                          {lastChange ? (
                            <>
                              <span className="tabular-nums">
                                {formatJalali(lastChange.changedAt, { withTime: true })}
                              </span>
                              {delta !== 0 ? (
                                <>
                                  {" · "}
                                  <bdi dir="ltr" className="tabular-nums">
                                    {delta > 0 ? "+" : "−"}
                                    {money.format(Math.abs(delta))}
                                  </bdi>
                                </>
                              ) : null}
                              {` · ${PRICE_SOURCE_LABELS[lastChange.source]}`}
                            </>
                          ) : (
                            "بدون تغییر ثبت‌شده"
                          )}
                        </span>
                      </Td>
                      <Td>
                        <span className={styles.rowActions}>
                          {canEdit ? (
                            <>
                              <ItemOrderButtons
                                item={item}
                                busy={busy}
                                canMoveUp={canMoveItem(item, -1)}
                                canMoveDown={canMoveItem(item, 1)}
                                onMove={(direction) => void moveItem(item, direction)}
                              />
                              <button
                                type="button"
                                role="switch"
                                aria-checked={item.isActive}
                                aria-label={`وضعیت موجودی ${item.name}`}
                                className={styles.switchBtn}
                                disabled={busy}
                                onClick={() => void toggleActive(item)}
                              >
                                <span className={styles.switchTrack} aria-hidden="true">
                                  <span className={styles.switchThumb} />
                                </span>
                                <span>{item.isActive ? "موجود" : "ناموجود"}</span>
                              </button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => onChangePrice(item)}
                                disabled={busy}
                              >
                                تغییر قیمت
                              </Button>
                              <Button size="sm" onClick={() => onOpenItem(item)}>
                                ویرایش
                              </Button>
                            </>
                          ) : (
                            <StatusBadge tone={item.isActive ? "positive" : "neutral"}>
                              {item.isActive ? "موجود" : "ناموجود"}
                            </StatusBadge>
                          )}
                          {canEdit ? (
                            <ItemActionsMenu
                              item={item}
                              onEdit={() => onOpenItem(item)}
                              onAddons={() => onOpenItem(item, true)}
                              onPrice={() => onChangePrice(item)}
                              onToggle={() => void toggleActive(item)}
                              onMove={() => {
                                setDialogError("");
                                setMoveTarget(item);
                              }}
                              onDelete={() => {
                                setDialogError("");
                                setDeleteTarget(item);
                              }}
                            />
                          ) : null}
                        </span>
                      </Td>
                    </DataTableRow>
                  );
                })}
              </DataTableBody>
            </DataTable>
          </div>

          {/* Mobile — purpose-built cards, not a squeezed table */}
          <ul className="space-y-2.5 md:hidden">
            {filtered.map((item) => {
              const linkCount = (linksByItem.get(item.id) ?? []).length;
              return (
                <li key={item.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={(event) => {
                      const control = (event.target as Element).closest?.(
                        "button, [role='menuitem'], [role='menu'], [role='switch']",
                      );
                      if (control) return;
                      onOpenItem(item);
                    }}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpenItem(item);
                      }
                    }}
                    className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border/80 bg-card p-3 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/45"
                  >
                    <MenuItemImage
                      mediaId={item.imageMediaId}
                      url={item.imageUrl}
                      className="size-13 shrink-0 rounded-lg"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{item.name}</span>
                        <StatusBadge tone={item.isActive ? "positive" : "neutral"}>
                          {item.isActive ? "موجود" : "ناموجود"}
                        </StatusBadge>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {item.categoryId
                          ? (categoriesById.get(item.categoryId)?.name ?? "بدون دسته")
                          : "بدون دسته"}
                        {linkCount > 0 ? ` · ${toPersianDigits(String(linkCount))} افزودنی` : ""}
                      </span>
                      <span className="mt-0.5 block text-sm font-medium tabular-nums">
                        {money.format(item.price)}
                      </span>
                    </span>
                    {canEdit ? (
                      <ItemOrderButtons
                        item={item}
                        busy={busy}
                        canMoveUp={canMoveItem(item, -1)}
                        canMoveDown={canMoveItem(item, 1)}
                        onMove={(direction) => void moveItem(item, direction)}
                      />
                    ) : null}
                    {canEdit ? (
                      <ItemActionsMenu
                        item={item}
                        onEdit={() => onOpenItem(item)}
                        onAddons={() => onOpenItem(item, true)}
                        onPrice={() => onChangePrice(item)}
                        onToggle={() => void toggleActive(item)}
                        onMove={() => {
                          setDialogError("");
                          setMoveTarget(item);
                        }}
                        onDelete={() => {
                          setDialogError("");
                          setDeleteTarget(item);
                        }}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <MoveCategoryDialog
        item={moveTarget}
        data={data}
        busy={busy}
        error={dialogError}
        onClose={() => setMoveTarget(null)}
        onConfirm={async (toCategoryId) => {
          if (!moveTarget) return;
          const result = await run(() =>
            api(`/api/menu/items/${moveTarget.id}`, {
              method: "PATCH",
              body: JSON.stringify({ categoryId: toCategoryId }),
            }),
          );
          if (result.ok) setMoveTarget(null);
          else setDialogError(result.error ?? "");
        }}
      />

      <DeleteItemDialog
        item={deleteTarget}
        busy={busy}
        error={dialogError}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          const result = await run(() =>
            api(`/api/menu/items/${deleteTarget.id}`, { method: "DELETE" }),
          );
          if (result.ok) {
            setDeleteTarget(null);
            if (result.data.deactivated === true) {
              onNotice(
                "این آیتم سفارش یا تاریخچهٔ قیمت دارد؛ به‌جای حذف غیرفعال شد تا سوابق حفظ شود.",
              );
            }
          } else setDialogError(result.error ?? "");
        }}
      />
    </div>
  );
}

/**
 * The manual ordering controls for one row.
 *
 * Each press sends the whole category ordering to the atomic reorder
 * endpoint, so the POS, the waiter screen and this list can never disagree
 * about where the item sits. The row itself opens the edit Sheet, so these
 * buttons stop the click from bubbling into it.
 */
function ItemOrderButtons({
  item,
  busy,
  canMoveUp,
  canMoveDown,
  onMove,
}: {
  item: RestaurantMenuItem;
  busy: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (direction: -1 | 1) => void;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`بالا بردن ${item.name} در منو`}
        disabled={busy || !canMoveUp}
        onClick={(event) => {
          event.stopPropagation();
          onMove(-1);
        }}
      >
        <ArrowUpIcon className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`پایین بردن ${item.name} در منو`}
        disabled={busy || !canMoveDown}
        onClick={(event) => {
          event.stopPropagation();
          onMove(1);
        }}
      >
        <ArrowDownIcon className="size-4" />
      </Button>
    </span>
  );
}

function ItemActionsMenu({
  item,
  onEdit,
  onAddons,
  onPrice,
  onToggle,
  onMove,
  onDelete,
}: {
  item: RestaurantMenuItem;
  onEdit: () => void;
  onAddons: () => void;
  onPrice: () => void;
  onToggle: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`عملیات ${item.name}`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontalIcon className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={onEdit}>
          <PencilIcon className="size-4" />
          ویرایش اطلاعات
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onAddons}>
          <PlusIcon className="size-4" />
          افزودنی‌ها
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onPrice}>
          <ArrowDownUpIcon className="size-4" />
          تغییر قیمت
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onToggle}>
          <PowerIcon className="size-4" />
          {item.isActive ? "ناموجود کردن" : "موجود کردن"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onMove}>
          <MoveIcon className="size-4" />
          انتقال به دسته
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2Icon className="size-4" />
          حذف
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoveCategoryDialog({
  item,
  data,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  item: RestaurantMenuItem | null;
  data: RestaurantMenuData;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: (categoryId: string) => void | Promise<void>;
}) {
  const [target, setTarget] = useState("");
  const open = item !== null;
  const options = useMemo(
    () =>
      data.categories
        .filter((category) => category.isActive || category.id === item?.categoryId)
        .map((category) => ({ value: category.id, label: category.name })),
    [data.categories, item],
  );

  /**
   * The destination belongs to one opening of this dialog, not to the
   * component.
   *
   * «انصراف» and a successful move both close it without passing through
   * `onOpenChange`, so the destination used to survive the close and reappear
   * pre-selected for the *next* item — one careless confirmation away from
   * moving an item to a category nobody chose (issue #911). Every close path
   * clears it, and so does opening the dialog for a different item.
   */
  const closeAndReset = () => {
    setTarget("");
    onClose();
  };
  const [seenItem, setSeenItem] = useState(item?.id ?? null);
  if (seenItem !== (item?.id ?? null)) {
    setSeenItem(item?.id ?? null);
    setTarget("");
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeAndReset();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>انتقال «{item?.name}» به دسته</DialogTitle>
          <DialogDescription>
            آیتم به انتهای دستهٔ مقصد اضافه و ترتیب آن دسته بازچینش می‌شود؛ ترتیب بقیهٔ دسته‌ها
            دست‌نخورده می‌ماند.
          </DialogDescription>
        </DialogHeader>
        <ErrorBox>{error}</ErrorBox>
        <Field label="دستهٔ مقصد">
          <SearchableSelect
            value={target}
            onChange={setTarget}
            options={options}
            placeholder="انتخاب دسته…"
            ariaLabel="دستهٔ مقصد"
          />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={closeAndReset}>
            انصراف
          </Button>
          <Button
            disabled={!target || busy}
            onClick={() => void onConfirm(target)}
          >
            انتقال
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteItemDialog({
  item,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  item: RestaurantMenuItem | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>حذف آیتم «{item?.name}»</DialogTitle>
          <DialogDescription>
            آیتم از منو و فروش حذف می‌شود. سفارش‌های ثبت‌شدهٔ قبلی دست‌نخورده می‌مانند، چون قیمت در
            خط سفارش هنگام فروش ذخیره شده است. اگر برای آیتم تاریخچهٔ قیمت ثبت شده باشد، حذف به
            غیرفعال‌کردن تبدیل می‌شود تا تاریخچه از بین نرود. اگر فقط می‌خواهید فروش آن را متوقف
            کنید، «غیرفعال کردن» بهتر است.
          </DialogDescription>
        </DialogHeader>
        <ErrorBox>{error}</ErrorBox>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            انصراف
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void onConfirm()}>
            حذف آیتم
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
