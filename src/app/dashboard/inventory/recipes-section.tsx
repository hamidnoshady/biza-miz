"use client";

import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { useMemo, useState } from "react";
import { formatQuantity } from "@/lib/digits";
import { validateDecimalText, validateQuantityText } from "@/lib/numeric-validation";
import { api, ErrorBox, Field } from "../ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import type {
  InventoryItem,
  MenuItemRef,
  ModifierRecipeLink,
  ModifierRef,
  RecipeLink,
  Runner,
} from "./inventory-manager";
import { EmptyState } from "../page-chrome";
import { InventoryPanel } from "./v20/inventory-v20-ui";

export function RecipesSection({
  items,
  menuItems,
  modifiers,
  recipes,
  modifierRecipes,
  busy,
  run,
  canAdjust = true,
}: {
  items: InventoryItem[];
  menuItems: MenuItemRef[];
  modifiers: ModifierRef[];
  recipes: RecipeLink[];
  modifierRecipes: ModifierRecipeLink[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
}) {
  const inventoryOptions = useMemo(() => {
    return [
      { value: "", label: "قلم انبار را انتخاب کنید…" },
      ...items
        .filter((i) => i.is_active)
        .map((i) => ({
          value: i.id,
          label: `${i.name} (${i.unit})${i.is_produced ? " — ساخت داخلی" : ""}`,
          searchString: [i.name, i.sku, i.unit].filter(Boolean).join(" "),
        })),
    ];
  }, [items]);

  return (
    <div className="space-y-4 sm:space-y-5">
      <MenuItemRecipeCard
        items={items}
        inventoryOptions={inventoryOptions}
        menuItems={menuItems}
        recipes={recipes}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
      />
      <ModifierRecipeCard
        items={items}
        inventoryOptions={inventoryOptions}
        modifiers={modifiers}
        modifierRecipes={modifierRecipes}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
      />
    </div>
  );
}

function MenuItemRecipeCard({
  items,
  inventoryOptions,
  menuItems,
  recipes,
  busy,
  run,
  canAdjust = true,
}: {
  items: InventoryItem[];
  inventoryOptions: { value: string; label: string; searchString?: string }[];
  menuItems: MenuItemRef[];
  recipes: RecipeLink[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
}) {
  const [menuItemId, setMenuItemId] = useState("");
  const [inventoryItemId, setInventoryItemId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState("");

  const lines = recipes.filter((r) => r.menu_item_id === menuItemId);

  const menuItemOptions = useMemo(() => {
    return [
      { value: "", label: "آیتم منو را انتخاب کنید…" },
      ...menuItems.map((m) => ({ value: m.id, label: m.name })),
    ];
  }, [menuItems]);

  function selectMenuItem(id: string) {
    setMenuItemId(id);
    // A previously selected ingredient is very easy to miss on a narrow screen.
    // Never carry it across menu items and accidentally add a line to the wrong recipe.
    setInventoryItemId("");
    setQuantity("");
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    if (!menuItemId || !inventoryItemId) {
      setError("آیتم منو و قلم انبار را انتخاب کنید.");
      return;
    }
    const qty = quantity.trim();
    const validation = validateQuantityText(qty);
    if (!validation.valid) {
      setError(validation.message ?? "مقدار مصرف معتبر نیست.");
      return;
    }
    setError("");
    const ok = await run(
      () =>
        api("/api/inventory/recipes", {
          method: "POST",
          body: JSON.stringify({ menuItemId, inventoryItemId, quantity: qty }),
        }),
      setError,
    );
    if (ok) {
      setQuantity("");
      setFormOpen(false);
    }
  }

  return (
    <InventoryPanel
      eyebrow="دستورالعمل مصرف"
      title="رسپی آیتم منو"
      description="هر آیتم منو چه موادی مصرف می‌کند و به چه مقداری."
      actions={
        menuItemId ? (
          <V18Button
            size="sm"
            variant="primary"
            disabled={busy || !canAdjust}
            onClick={() => {
              setError("");
              setFormOpen(true);
            }}
          >
            افزودن ماده
          </V18Button>
        ) : undefined
      }
    >
      <Field label="آیتم منو">
        <SearchableSelect
          value={menuItemId}
          onChange={selectMenuItem}
          options={menuItemOptions}
        />
      </Field>

      {menuItemId ? (
        <>
          {lines.length === 0 ? (
            <EmptyState>هنوز مواد اولیه‌ای برای این آیتم ثبت نشده است.</EmptyState>
          ) : (
            <ul className="divide-y divide-border/80 rounded-xl border border-border/80">
              {lines.map((l) => {
                const invItem = items.find((i) => i.id === l.inventory_item_id);
                return (
                  <li
                    key={l.inventory_item_id}
                    className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="break-words">
                      <span className="font-medium text-foreground">{invItem?.name ?? "?"}</span>
                      {" — "}
                      {formatQuantity(l.quantity)} {invItem?.unit}
                    </span>
                    <V18Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={busy || !canAdjust}
                      onClick={() => {
                        if (!canAdjust) return;
                        if (
                          !window.confirm(
                            `مادهٔ «${invItem?.name ?? ""}» از رسپی حذف شود؟`,
                          )
                        )
                          return;
                        void run(() =>
                          api(
                            `/api/inventory/recipes?menuItemId=${menuItemId}&inventoryItemId=${l.inventory_item_id}`,
                            { method: "DELETE" },
                          ),
                        );
                      }}
                    >
                      حذف
                    </V18Button>
                  </li>
                );
              })}
            </ul>
          )}

        </>
      ) : null}
      <V18SlideOver
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="افزودن ماده به رسپی"
        eyebrow="دستورالعمل مصرف"
        description={menuItems.find((m) => m.id === menuItemId)?.name ?? undefined}
        width="sm"
      >
        <form onSubmit={add} className="grid min-w-0 gap-3">
          <ErrorBox>{error}</ErrorBox>
          <Field label="قلم انبار">
            <SearchableSelect
              value={inventoryItemId}
              onChange={setInventoryItemId}
              options={inventoryOptions}
            />
          </Field>
          <Field label="مقدار مصرف برای یک واحد">
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="مثلاً ۱۸"
              required
            />
          </Field>
          <V18Button type="submit" variant="primary" disabled={busy || !canAdjust} busy={busy} busyLabel="در حال ثبت…" className="w-full">
            ثبت ماده
          </V18Button>
        </form>
      </V18SlideOver>
    </InventoryPanel>
  );
}

function ModifierRecipeCard({
  items,
  inventoryOptions,
  modifiers,
  modifierRecipes,
  busy,
  run,
  canAdjust = true,
}: {
  items: InventoryItem[];
  inventoryOptions: { value: string; label: string; searchString?: string }[];
  modifiers: ModifierRef[];
  modifierRecipes: ModifierRecipeLink[];
  busy: boolean;
  run: Runner;
  canAdjust?: boolean;
}) {
  const [modifierId, setModifierId] = useState("");
  const [inventoryItemId, setInventoryItemId] = useState("");
  const [delta, setDelta] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState("");

  const lines = modifierRecipes.filter((r) => r.modifier_id === modifierId);

  const modifierOptions = useMemo(() => {
    return [
      { value: "", label: "افزودنی را انتخاب کنید…" },
      ...modifiers.map((m) => ({
        value: m.id,
        label: `${m.group_name} — ${m.name}`,
      })),
    ];
  }, [modifiers]);

  function selectModifier(id: string) {
    setModifierId(id);
    // Do not retain an ingredient selected for another modifier.
    setInventoryItemId("");
    setDelta("");
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!canAdjust) return;
    if (!modifierId || !inventoryItemId) {
      setError("افزودنی و قلم انبار را انتخاب کنید.");
      return;
    }
    const qty = delta.trim();
    const validation = validateDecimalText(qty, {
      allowNegative: true,
      allowZero: false,
      maximumScale: 9,
    });
    if (!validation.valid) {
      setError("مقدار تغییر مصرف باید عددی غیرصفر با حداکثر ۹ رقم اعشار باشد.");
      return;
    }
    setError("");
    const ok = await run(
      () =>
        api("/api/inventory/modifier-recipes", {
          method: "POST",
          body: JSON.stringify({
            modifierId,
            inventoryItemId,
            quantityDelta: qty,
          }),
        }),
      setError,
    );
    if (ok) {
      setDelta("");
      setFormOpen(false);
    }
  }

  return (
    <InventoryPanel
      eyebrow="دستورالعمل مصرف"
      title="اثر افزودنی‌ها بر مصرف مواد"
      description="عدد مثبت یعنی مصرف اضافه (مثلاً «شات اضافه»)، عدد منفی یعنی کاهش/جایگزینی مادهٔ پایه (مثلاً «شیر بادام» جایگزین شیر معمولی)."
      actions={
        modifierId ? (
          <V18Button
            size="sm"
            variant="primary"
            disabled={busy || !canAdjust}
            onClick={() => {
              setError("");
              setFormOpen(true);
            }}
          >
            افزودن اثر
          </V18Button>
        ) : undefined
      }
    >
      <Field label="افزودنی">
        <SearchableSelect
          value={modifierId}
          onChange={selectModifier}
          options={modifierOptions}
        />
      </Field>

      {modifierId ? (
        <>
          {lines.length === 0 ? (
            <EmptyState>هنوز اثری روی مواد ثبت نشده است.</EmptyState>
          ) : (
            <ul className="divide-y divide-border/80 rounded-xl border border-border/80">
              {lines.map((l) => {
                const invItem = items.find((i) => i.id === l.inventory_item_id);
                const value = Number(l.quantity_delta);
                return (
                  <li
                    key={l.inventory_item_id}
                    className="flex min-w-0 flex-col gap-2 px-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="break-words">
                      <span className="font-medium text-foreground">{invItem?.name ?? "?"}</span>
                      {" — "}
                      <span className={value > 0 ? "text-rose-700 dark:text-rose-300" : "text-emerald-700 dark:text-emerald-300"}>
                        {value > 0 ? "+" : ""}{formatQuantity(value)}
                      </span>
                      {" "}
                      {invItem?.unit}
                    </span>
                    <V18Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={busy || !canAdjust}
                      onClick={() => {
                        if (!canAdjust) return;
                        if (
                          !window.confirm(
                            `اثر «${invItem?.name ?? ""}» از افزودنی حذف شود؟`,
                          )
                        )
                          return;
                        void run(() =>
                          api(
                            `/api/inventory/modifier-recipes?modifierId=${modifierId}&inventoryItemId=${l.inventory_item_id}`,
                            { method: "DELETE" },
                          ),
                        );
                      }}
                    >
                      حذف
                    </V18Button>
                  </li>
                );
              })}
            </ul>
          )}

        </>
      ) : null}
      <V18SlideOver
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="افزودن اثر افزودنی"
        eyebrow="دستورالعمل مصرف"
        description={modifiers.find((m) => m.id === modifierId)?.name ?? undefined}
        width="sm"
      >
        <form onSubmit={add} className="grid min-w-0 gap-3">
          <ErrorBox>{error}</ErrorBox>
          <Field label="قلم انبار">
            <SearchableSelect
              value={inventoryItemId}
              onChange={setInventoryItemId}
              options={inventoryOptions}
            />
          </Field>
          <Field label="تغییر مقدار مصرف">
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="decimal"
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
              placeholder="منفی یا مثبت"
              required
            />
          </Field>
          <V18Button type="submit" variant="primary" disabled={busy || !canAdjust} busy={busy} busyLabel="در حال ثبت…" className="w-full">
            ثبت اثر
          </V18Button>
        </form>
      </V18SlideOver>
    </InventoryPanel>
  );
}
