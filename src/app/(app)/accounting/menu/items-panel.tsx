"use client";

/**
 * Tab «آیتم‌ها» — issue #844's canonical desktop table, now in the shared
 * unified Accounting catalogue language: contained panel + toolbar, four
 * primary columns, sortable headers, and the same table rendering as two-column
 * hairline cards on narrow screens (no horizontal page scroll).
 *
 * Price edits never happen here: «تغییر قیمت» opens the dedicated audited
 * drawer, which posts to `/api/menu/items/:id/price-change`.
 *
 * «ترتیب» is the manual ordering the till sells from. Each move posts the
 * *whole* new ordering of the item's category to `/api/menu/reorder` in one
 * request: two single-row patches could succeed one at a time and leave two
 * items sharing a sort slot, and the pair is not what the POS reads.
 */
import Link from "next/link";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { ErrorBox, Field, api } from "@/app/dashboard/ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { MenuItemImage } from "@/app/dashboard/menu-item-image";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import {
  CatalogueChip,
  CatalogueChipGroup,
  CatalogueDrawer,
  CataloguePanel,
  CataloguePill,
  CatalogueSearch,
  CatalogueSortHeader,
  CatalogueState,
  CatalogueToolbar,
} from "@/app/dashboard/catalogue/catalogue-ui";
import catalogueStyles from "@/app/dashboard/catalogue/catalogue.module.css";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import type {
  RestaurantMenuData,
  RestaurantMenuItem,
} from "@/lib/restaurant-menu";
import { PRICE_SOURCE_LABELS } from "@/lib/menu-price-sources";
import type { LatestChanges, Runner } from "./menu-workspace";

type StatusFilter = "all" | "active" | "inactive";

/**
 * The four sortable columns of the café table. «ترتیب منو» (the stored sale
 * order) is the default and is what the manual arrows change; pressing a
 * header sorts the view without touching that stored order.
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

  const categoryChips = data.categories.slice().sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <CataloguePanel
      title="آیتم‌های منوی کافه و رستوران"
      titleId="menu-items-title"
      description="کنترل لحظه‌ای موجودی در صندوق، تغییر قیمت با ثبت خودکار در تاریخچه و اتصال به افزودنی‌ها."
      count={`${toPersianDigits(filtered.length)} آیتم`}
      toolbarTourId="page.filters"
      tableTourId="page.table"
      toolbar={
        <CatalogueToolbar
          start={
            <>
              <CatalogueSearch
                value={search}
                onChange={setSearch}
                label="جستجوی آیتم بر اساس نام یا کد کالا"
                placeholder="جستجوی نام آیتم یا توضیحات…"
              />
              <CatalogueChipGroup label="فیلتر دسته‌بندی منو">
                <CatalogueChip
                  selected={categoryId === ""}
                  onClick={() => setCategoryId("")}
                  count={statusCounts.all}
                >
                  همه
                </CatalogueChip>
                {categoryChips.map((category) => (
                  <CatalogueChip
                    key={category.id}
                    selected={categoryId === category.id}
                    onClick={() => setCategoryId(category.id)}
                    count={categoryCounts.get(category.id) ?? 0}
                  >
                    {category.name}
                  </CatalogueChip>
                ))}
              </CatalogueChipGroup>
            </>
          }
          end={
            <>
              <CatalogueChipGroup label="فیلتر وضعیت آیتم">
                <CatalogueChip
                  selected={status === "all"}
                  onClick={() => setStatus("all")}
                  count={statusCounts.all}
                >
                  همه
                </CatalogueChip>
                <CatalogueChip
                  selected={status === "active"}
                  onClick={() => setStatus("active")}
                  count={statusCounts.active}
                >
                  موجود
                </CatalogueChip>
                <CatalogueChip
                  selected={status === "inactive"}
                  onClick={() => setStatus("inactive")}
                  count={statusCounts.inactive}
                >
                  ناموجود
                </CatalogueChip>
              </CatalogueChipGroup>
              {filtersActive ? (
                <V18Button size="sm" onClick={clearFilters}>
                  پاک‌کردن فیلترها
                </V18Button>
              ) : null}
            </>
          }
        />
      }
    >
      <ErrorBox>{reorderError}</ErrorBox>

      {filtered.length === 0 ? (
        filtersActive ? (
          <CatalogueState
            title="آیتمی با این فیلترها پیدا نشد"
            action={
              <V18Button size="sm" onClick={clearFilters}>
                پاک‌کردن فیلترها
              </V18Button>
            }
          >
            جستجو یا فیلتر وضعیت را تغییر دهید.
          </CatalogueState>
        ) : (
          <CatalogueState
            title="هنوز آیتمی در منو نیست"
            action={
              canEdit ? (
                <V18Button variant="primary" size="sm" icon={PlusIcon} onClick={() => onOpenItem(null)}>
                  افزودن آیتم منو
                </V18Button>
              ) : undefined
            }
          >
            اولین آیتم را با نام، دسته و قیمت فروش بسازید.
          </CatalogueState>
        )
      ) : (
        <DataTable
          caption="فهرست آیتم‌های منو"
          frame={false}
          className={catalogueStyles.tableWrap}
          tableClassName={catalogueStyles.table}
        >
          <DataTableHead>
            <CatalogueSortHeader
              label="آیتم منو"
              active={sort.key === "name"}
              direction={sort.dir === 1 ? "asc" : "desc"}
              onSort={() => sortBy("name")}
            />
            <CatalogueSortHeader
              label="دسته‌بندی"
              active={sort.key === "category"}
              direction={sort.dir === 1 ? "asc" : "desc"}
              onSort={() => sortBy("category")}
            />
            <CatalogueSortHeader
              label="قیمت و آخرین تغییر"
              numeric
              active={sort.key === "price"}
              direction={sort.dir === 1 ? "asc" : "desc"}
              onSort={() => sortBy("price")}
            />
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
                    <span className={catalogueStyles.identity}>
                      <span className={catalogueStyles.itemIcon}>
                        <MenuItemImage
                          mediaId={item.imageMediaId}
                          url={item.imageUrl}
                          className="size-full"
                          iconClassName="size-4"
                        />
                      </span>
                      <span className={catalogueStyles.identityCopy}>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenItem(item)}
                            className={catalogueStyles.rowTitle}
                            aria-label={`ویرایش ${item.name}`}
                          >
                            {item.name}
                          </button>
                          {linkCount > 0 ? (
                            <CataloguePill>{toPersianDigits(String(linkCount))} گروه افزودنی</CataloguePill>
                          ) : null}
                        </span>
                        <span className={catalogueStyles.subline}>
                          {item.sku ? (
                            <span className={catalogueStyles.monocode} dir="ltr">
                              {item.sku}
                            </span>
                          ) : null}
                          {item.description?.trim() ||
                            (item.isActive ? "آماده سفارش در صندوق" : "موقتاً ناموجود")}
                        </span>
                      </span>
                    </span>
                  </Td>
                  <Td>
                    <CataloguePill>
                      {item.categoryId
                        ? (categoriesById.get(item.categoryId)?.name ?? "بدون دسته")
                        : "بدون دسته"}
                    </CataloguePill>
                  </Td>
                  <Td numeric>
                    <span className={catalogueStyles.dataMain}>{money.format(item.price)}</span>
                    <span className={catalogueStyles.dataSub}>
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
                    <span className={catalogueStyles.rowActions}>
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
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground"
                            disabled={busy}
                            onClick={() => void toggleActive(item)}
                          >
                            <CataloguePill tone={item.isActive ? "ok" : "neutral"} icon={item.isActive ? "check" : undefined}>
                              {item.isActive ? "موجود" : "ناموجود"}
                            </CataloguePill>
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
                        <CataloguePill tone={item.isActive ? "ok" : "neutral"}>
                          {item.isActive ? "موجود" : "ناموجود"}
                        </CataloguePill>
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
    </CataloguePanel>
  );
}

/**
 * The manual ordering controls for one row.
 *
 * Each press sends the whole category ordering to the atomic reorder
 * endpoint, so the POS, the waiter screen and this list can never disagree
 * about where the item sits.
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
        <DropdownMenuItem asChild>
          <Link href={`/accounting/products/${encodeURIComponent(item.id)}`}>
            جزئیات محصول
          </Link>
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
   * The destination belongs to one opening of this drawer, not to the
   * component (issue #911). Every close path clears it, and so does opening it
   * for a different item.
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
    <CatalogueDrawer
      open={open}
      onClose={closeAndReset}
      title={`انتقال «${item?.name ?? ""}» به دسته`}
      subtitle="آیتم به انتهای دستهٔ مقصد اضافه و ترتیب آن دسته بازچینش می‌شود؛ ترتیب بقیهٔ دسته‌ها دست‌نخورده می‌ماند."
      footer={
        <div className={catalogueStyles.drawerFooterGroup}>
          <V18Button onClick={closeAndReset}>انصراف</V18Button>
          <V18Button
            variant="primary"
            disabled={!target || busy}
            onClick={() => void onConfirm(target)}
          >
            انتقال
          </V18Button>
        </div>
      }
    >
      <div className={catalogueStyles.drawerStack}>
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
      </div>
    </CatalogueDrawer>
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
    <CatalogueDrawer
      open={item !== null}
      onClose={onClose}
      title={`حذف آیتم «${item?.name ?? ""}»`}
      subtitle="آیتم از منو و فروش حذف می‌شود. سفارش‌های ثبت‌شدهٔ قبلی دست‌نخورده می‌مانند، چون قیمت در خط سفارش هنگام فروش ذخیره شده است. اگر برای آیتم تاریخچهٔ قیمت ثبت شده باشد، حذف به غیرفعال‌کردن تبدیل می‌شود تا تاریخچه از بین نرود. اگر فقط می‌خواهید فروش آن را متوقف کنید، «غیرفعال کردن» بهتر است."
      footer={
        <div className={catalogueStyles.drawerFooterGroup}>
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button variant="danger" disabled={busy} onClick={() => void onConfirm()}>
            حذف آیتم
          </V18Button>
        </div>
      }
    >
      <ErrorBox>{error}</ErrorBox>
    </CatalogueDrawer>
  );
}
