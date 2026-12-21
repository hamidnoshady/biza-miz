"use client";

/**
 * «اقلام انبار» — the V20 item catalogue.
 *
 * The list is the register; «قلم جدید» opens the approved left-edge drawer and
 * a row opens the same drawer in edit mode. Editing an item never changes its
 * stock — a correction is a count or a document.
 */
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useDeferredValue, useMemo, useState } from "react";
import { BarcodeIcon, PlusIcon } from "lucide-react";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { useInventorySearch } from "@/lib/inventory-search";
import { useMoney } from "@/components/money/money-context";
import { api, ErrorBox, Field } from "../ui";
import type { InventoryItem, Runner } from "./inventory-manager";
import { StatusBadge } from "../page-chrome";
import { MediaImageField, mediaFileUrl } from "../media/media-picker";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import {
  InventoryEmpty,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

export function ItemsSection({
  items,
  busy,
  run,
  canAdjust = true,
  onOpenBarcodes,
}: {
  items: InventoryItem[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
  onOpenBarcodes?: () => void;
}) {
  const [query, setQuery] = useState("");
  // Derive the edited row from the latest items prop, not a snapshot taken on
  // click: after a toggle the drawer must see the new is_active.
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = useMemo(
    () => items.find((item) => item.id === editingId) ?? null,
    [items, editingId],
  );
  const [creating, setCreating] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const visibleItems = useInventorySearch(items, deferredQuery);

  return (
    <>
      <InventoryPanel
        eyebrow="اقلام"
        title="اقلام انبار (مواد اولیه)"
        description="تعریف قلم، واحد پایه، آستانهٔ سفارش و واحد خرید. اقلام ساختنی از فرمول تولید می‌آیند."
        actions={
          <>
            {onOpenBarcodes ? (
              <V18Button size="sm" icon={BarcodeIcon} onClick={onOpenBarcodes}>
                بارکد و لیبل
              </V18Button>
            ) : null}
            <V18Button
              size="sm"
              variant="primary"
              icon={PlusIcon}
              onClick={() => setCreating(true)}
              disabled={!canAdjust}
            >
              قلم جدید
            </V18Button>
          </>
        }
        flush
      >
        <InventoryToolbar
          start={
            <InventorySearch
              value={query}
              onChange={setQuery}
              placeholder="جستجوی نام یا کد قلم…"
              label="جستجوی قلم انبار"
            />
          }
          end={<span>{toPersianDigits(String(visibleItems.length))} قلم</span>}
        />

        {items.length === 0 ? (
          <InventoryEmpty title="هنوز قلمی در انبار ثبت نشده است">
            اولین قلم را با «قلم جدید» بسازید.
          </InventoryEmpty>
        ) : visibleItems.length === 0 ? (
          <InventoryEmpty title="قلمی با این جستجو پیدا نشد">
            عبارت دیگری بنویسید.
          </InventoryEmpty>
        ) : (
          <>
            <DataTable
              caption="اقلام انبار"
              className="hidden border-0 md:block"
              tableClassName="min-w-[720px]"
            >
              <DataTableHead>
                <Th>قلم</Th>
                <Th>واحد پایه</Th>
                <Th numeric>آستانهٔ سفارش</Th>
                <Th>واحد خرید و تبدیل</Th>
                <Th>وضعیت</Th>
              </DataTableHead>
              <DataTableBody>
                {visibleItems.map((item) => (
                  <DataTableRow key={item.id} onClick={() => setEditingId(item.id)}>
                    <Td>
                      <span className="cell-title font-medium text-foreground">
                        {item.name}
                      </span>
                      <span className="cell-sub block text-xs text-muted-foreground">
                        {item.sku ? <span className="code-chip me-1">{item.sku}</span> : null}
                        {item.is_produced ? "ساختنی" : ""}
                      </span>
                    </Td>
                    <Td>{item.unit}</Td>
                    <Td numeric>
                      {item.reorder_level === null ? "—" : formatQuantity(item.reorder_level)}
                    </Td>
                    <Td>
                      {item.purchase_unit ?? "—"}
                      {Number(item.purchase_unit_factor) > 1 ? (
                        <span className="cell-sub block text-xs text-muted-foreground">
                          × {formatQuantity(item.purchase_unit_factor)}
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      {item.is_active ? (
                        <StatusBadge tone="positive">فعال</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">غیرفعال</StatusBadge>
                      )}
                    </Td>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>

            <div className="divide-y divide-border/80 md:hidden">
              {visibleItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setEditingId(item.id)}
                  className="block w-full space-y-2 p-4 text-start"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{item.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {item.unit}
                        {item.sku ? ` · ${item.sku}` : ""}
                      </p>
                    </div>
                    {item.is_active ? (
                      <StatusBadge tone="positive">فعال</StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">غیرفعال</StatusBadge>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </InventoryPanel>

      <ItemFormDrawer
        key={`${editing?.id ?? "new"}-${creating || editing !== null ? "open" : "closed"}`}
        open={creating || editing !== null}
        item={editing}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
        onClose={() => {
          setCreating(false);
          setEditingId(null);
        }}
        onOpenBarcodes={onOpenBarcodes}
      />
    </>
  );
}

function ItemFormDrawer({
  open,
  item,
  busy,
  run,
  canAdjust,
  onClose,
  onOpenBarcodes,
}: {
  open: boolean;
  item: InventoryItem | null;
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  onClose: () => void;
  onOpenBarcodes?: () => void;
}) {
  const isEdit = item !== null;
  // The drawer is remounted per item (`key` above), so initial state is the
  // item's own — no effect has to re-seed a stale form.
  const [name, setName] = useState(item?.name ?? "");
  const [sku, setSku] = useState(item?.sku ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [reorderLevel, setReorderLevel] = useState(
    item?.reorder_level === null || item?.reorder_level === undefined
      ? ""
      : String(Number(item.reorder_level)),
  );
  const [purchaseUnit, setPurchaseUnit] = useState(item?.purchase_unit ?? "");
  const [purchaseFactor, setPurchaseFactor] = useState(
    String(Number(item?.purchase_unit_factor ?? 1)),
  );
  const [imageMediaId, setImageMediaId] = useState<string | null>(item?.image_media_id ?? null);
  const [validationError, setValidationError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setValidationError("");
    if (!name.trim() || !unit.trim()) {
      setValidationError("نام قلم و واحد پایه الزامی است.");
      return;
    }
    const reorder = reorderLevel.trim() ? Number(reorderLevel) : null;
    const factor = purchaseUnit.trim() ? Number(purchaseFactor) : 1;
    if (reorder !== null && (!Number.isFinite(reorder) || reorder < 0)) {
      setValidationError("آستانه سفارش مجدد نمی‌تواند منفی باشد.");
      return;
    }
    if (!Number.isFinite(factor) || factor <= 0) {
      setValidationError("ضریب تبدیل واحد خرید باید بزرگ‌تر از صفر باشد.");
      return;
    }
    const body = JSON.stringify({
      name: name.trim(),
      sku: sku.trim() || null,
      unit: unit.trim(),
      reorderLevel: reorder,
      purchaseUnit: purchaseUnit.trim() || null,
      purchaseUnitFactor: factor,
      ...(isEdit ? { imageMediaId } : {}),
    });
    const ok = await run(
      () =>
        api(isEdit ? `/api/inventory/items/${item!.id}` : "/api/inventory/items", {
          method: isEdit ? "PATCH" : "POST",
          body,
        }),
      setValidationError,
    );
    if (ok) onClose();
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title={isEdit ? "ویرایش قلم" : "قلم جدید"}
      eyebrow="اقلام انبار"
      description={
        isEdit
          ? "ویرایش قلم موجودی را تغییر نمی‌دهد؛ اصلاح موجودی فقط از شمارش یا سند انجام می‌شود."
          : "قلم خریدنی یا ساختنی؛ واحد پایه مبنای موجودی است."
      }
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button
            type="submit"
            form="item-form"
            variant="primary"
            busy={busy}
            busyLabel="در حال ثبت…"
            disabled={!canAdjust}
          >
            {isEdit ? "ذخیره تغییرات" : "ثبت قلم"}
          </V18Button>
        </div>
      }
    >
      <form id="item-form" onSubmit={submit} className="space-y-3">
        <ErrorBox>{validationError}</ErrorBox>
        <Field label="نام قلم">
          <input className="v18-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً قهوه" required />
        </Field>
        <Field label="کد قلم (SKU)">
          <input className="v18-input" dir="ltr" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="اختیاری؛ مثلاً COF-001" maxLength={100} />
        </Field>
        <Field label="واحد پایه">
          <input className="v18-input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="g، ml، عدد…" required />
        </Field>
        <Field label="آستانهٔ سفارش">
          <PersianNumberInput className="v18-input" dir="ltr" inputMode="decimal" value={reorderLevel} onChange={(e) => setReorderLevel(e.target.value)} placeholder="اختیاری" />
        </Field>
        <Field label="واحد خرید">
          <input
            className="v18-input"
            value={purchaseUnit}
            onChange={(e) => {
              setPurchaseUnit(e.target.value);
              if (!e.target.value.trim()) setPurchaseFactor("1");
            }}
            placeholder="اختیاری؛ مثلاً کارتن"
          />
        </Field>
        <Field label="ضریب تبدیل" hint="تعداد واحد پایه در یک واحد خرید">
          <PersianNumberInput
            className="v18-input"
            dir="ltr"
            inputMode="decimal"
            value={purchaseFactor}
            onChange={(e) => setPurchaseFactor(e.target.value)}
            placeholder="مثلاً ۱۰۰۰"
            disabled={!purchaseUnit.trim()}
          />
        </Field>
        {isEdit ? (
          <>
            <MediaImageField
              label="تصویر قلم (برای شمارش تصویری)"
              value={imageMediaId}
              onChange={setImageMediaId}
              disabled={busy}
            />
            {imageMediaId ? (
              <span className="block size-20 overflow-hidden rounded-lg border border-border bg-muted">
                <img src={mediaFileUrl(imageMediaId)} alt={item?.name ?? ""} className="size-full object-cover" />
              </span>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <V18Button
                size="sm"
                type="button"
                disabled={busy || !canAdjust}
                onClick={() => {
                  setValidationError("");
                  void run(
                    () =>
                      api(`/api/inventory/items/${item!.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ isActive: !item!.is_active }),
                      }),
                    setValidationError,
                  );
                }}
              >
                {item!.is_active ? "غیرفعال کردن" : "فعال کردن"}
              </V18Button>
              {onOpenBarcodes ? (
                <V18Button size="sm" type="button" icon={BarcodeIcon} onClick={onOpenBarcodes}>
                  بارکد و لیبل
                </V18Button>
              ) : null}
              <V18Button
                size="sm"
                type="button"
                variant="danger"
                disabled={busy || !canAdjust}
                onClick={() => {
                  if (
                    !window.confirm(
                      `قلم «${item!.name}» حذف شود؟ قلمی که سابقهٔ مصرف یا خرید دارد غیرفعال می‌شود.`,
                    )
                  )
                    return;
                  setValidationError("");
                  void run(
                    () => api(`/api/inventory/items/${item!.id}`, { method: "DELETE" }),
                    setValidationError,
                  ).then((ok) => {
                    if (ok) onClose();
                  });
                }}
              >
                حذف
              </V18Button>
            </div>
          </>
        ) : null}
      </form>
    </V18SlideOver>
  );
}
