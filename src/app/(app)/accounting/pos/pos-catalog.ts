/**
 * POS V19 catalogue adapter.
 *
 * The selling screen is one component for every trade; only this file knows
 * which real API a trade's sellable rows come from. It returns the same
 * `PosProduct` shape to the card grid and the invoice form, so neither can
 * grow an industry-specific branch of its own:
 *
 *  - café/restaurant → `/api/menu` (the canonical menu tree)
 *  - gold & jewellery → `/api/jewelry/items` + `/api/jewelry/prices`
 *  - watches → `/api/watch/units` (one physical serial per card)
 *  - cosmetics → `/api/cosmetics/items` (batch board, expiry included)
 *  - variant trades → `/api/{accessories,wholesale,tools-fittings,
 *    haberdashery,fashion}/items`
 *  - automotive → `/api/automotive/vehicles` (one unit per card)
 *  - service trades → no catalogue; the invoice form writes service lines.
 */
import { api } from "@/app/dashboard/ui";
import { industryProfile } from "@/lib/industry-profile";
import type { Industry } from "@/lib/industries";
import {
  toRestaurantMenu,
  type MenuTreePayload,
  type RestaurantModifierGroup,
} from "@/lib/restaurant-menu";

export type PosProductKind =
  | "menu"
  | "gold"
  | "watch"
  | "vehicle"
  | "accessory"
  | "cosmetic"
  | "stocked"
  | "service";

export interface PosOption {
  id: string;
  name: string;
  /** Rial; may be negative. */
  priceDelta: number;
}

export interface PosOptionGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: PosOption[];
}

export interface PosBatch {
  id: string;
  batchNumber: string;
  /** ISO date, rendered Jalali. */
  expiryDate: string | null;
  quantity: string;
}

export interface PosProduct {
  /** Stable card key — the row id in the trade's own table. */
  key: string;
  /** The id the invoice line sends (menuItemId, itemId, serialId). */
  id: string;
  name: string;
  sku: string | null;
  /** Integer Rial. 0 when the trade prices the unit at the counter. */
  price: number;
  category: string;
  barcode: string | null;
  imageMediaId: string | null;
  imageUrl: string | null;
  kind: PosProductKind;
  /** Whether clicking the card must open the option drawer first. */
  hasOptions: boolean;
  /** Decimal stock text for variant trades; null when not stock-tracked. */
  quantity: string | null;
  unit: string | null;
  subUnit: string | null;
  conversionFactor: number | null;
  attributes: { name: string; value: string }[];
  batches: PosBatch[];
  /** Menu add-on groups resolved for this item. */
  modifierGroups: PosOptionGroup[];
  /** Weight attributes for the gold calculator. */
  weight: { netWeight: string; purity: string } | null;
  /** Search-only catalogue codes (for example a serialized model's SKU). */
  searchCodes?: string[];
  /** One serial's warranty, for a watch card. */
  warrantyMonths: number | null;
  /** A vehicle's VIN/stock number, shown as the card code. */
  stockNumber: string | null;
  /** Cosmetics sellable quantity (non-expired batches). */
  sellableQuantity: string | null;
  /** A fashion variant selling consigned (امانی) units for their owner. */
  consigned: boolean;
  /** This line's VAT rate; menu items inherit their category's, retail uses the business rate. */
  vatPercent: number;
}

export interface PosUnavailableProduct {
  name: string;
  sku: string | null;
  reason: "out_of_stock" | "no_serial_unit";
}

export interface PosCatalog {
  products: PosProduct[];
  categories: string[];
  goldPricePerGram: number | null;
  /** Known catalogue rows that cannot be sold right now, for clear empty states. */
  unavailableProducts?: PosUnavailableProduct[];
}

const IMAGE_URL = (mediaId: string) => `/api/media/${mediaId}/file`;

function numberFrom(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function productBase(): Pick<
  PosProduct,
  | "sku"
  | "barcode"
  | "imageMediaId"
  | "imageUrl"
  | "quantity"
  | "unit"
  | "subUnit"
  | "conversionFactor"
  | "attributes"
  | "batches"
  | "modifierGroups"
  | "searchCodes"
  | "weight"
  | "warrantyMonths"
  | "stockNumber"
  | "sellableQuantity"
  | "consigned"
  | "vatPercent"
> {
  return {
    sku: null,
    barcode: null,
    imageMediaId: null,
    imageUrl: null,
    quantity: null,
    unit: null,
    subUnit: null,
    conversionFactor: null,
    attributes: [],
    batches: [],
    modifierGroups: [],
    searchCodes: [],
    weight: null,
    warrantyMonths: null,
    stockNumber: null,
    sellableQuantity: null,
    consigned: false,
    vatPercent: 0,
  };
}

function variantsApiFor(industry: Industry): string | null {
  switch (industry) {
    case "accessories":
      return "/api/accessories";
    case "cosmetics":
      return "/api/cosmetics";
    case "wholesale":
      return "/api/wholesale";
    case "tools_fittings":
      return "/api/tools-fittings";
    case "haberdashery":
      return "/api/haberdashery";
    case "fashion_apparel":
      return "/api/fashion";
    default:
      return null;
  }
}

interface VariantRow {
  id: string;
  parentName?: string | null;
  name: string;
  sku?: string | null;
  kind?: string;
  tracking?: string;
  isActive?: boolean;
  quantity?: string | null;
  sellableQuantity?: string | null;
  unitPrice?: number | null;
  unitCost?: number | null;
  attributes?: { name: string; value: string }[];
  batches?: { id: string; batchNumber?: string; batch_number?: string; expiryDate?: string | null; expiry_date?: string | null; quantity: string }[];
  barcode?: string | null;
  unit?: string | null;
  subUnit?: string | null;
  conversionFactor?: number | null;
  isSellable?: boolean;
  imageMediaId?: string | null;
  consigned?: true;
}

interface WeightItem {
  id: string;
  name: string;
  sku: string | null;
  purity: string;
  netWeight: string;
  status: string;
}

interface GoldPriceRow {
  purity: string;
  pricePerGram: number;
}

interface SerialUnit {
  id: string;
  itemId: string;
  itemName: string;
  serialNumber: string;
  status: string;
  warrantyMonths: number;
  salePrice?: number | null;
  sale_price?: number | null;
}

interface WatchModelRow {
  id: string;
  name: string;
  sku: string | null;
  salePrice?: number | null;
  salePriceRial?: number | null;
  isActive?: boolean;
  isSellable?: boolean;
}

interface WatchStockRow {
  id: string;
  name: string;
  sku: string | null;
  tracking: string;
  quantity: string;
  unitPrice: number | null;
  barcode?: string | null;
  isActive?: boolean;
  isSellable?: boolean;
}

interface VehicleRow {
  serialId: string;
  itemId: string;
  stockNumber: string;
  make: string;
  model: string;
  trim?: string | null;
  displayName?: string;
  state: string;
  askingPriceRial: number;
  vin?: string | null;
}

const GOLD_KARAT: Record<string, number> = { "18": 18, "21": 21, "24": 24 };

/** The same arithmetic the invoice service applies when it posts a gold line. */
export function goldQuote(input: {
  netWeight: number;
  purity: string;
  pricePerGram: number;
  makingChargeType: "percent" | "fixed";
  makingChargeValue: number;
  profitPercent: number;
  vatPercent: number;
}): { metal: number; wage: number; profit: number; tax: number; total: number } {
  const karat = GOLD_KARAT[input.purity] ?? 18;
  const gramRate = Math.round(input.pricePerGram * (karat / 18));
  const metal = input.netWeight * gramRate;
  const wage =
    input.makingChargeType === "percent"
      ? metal * (input.makingChargeValue / 100)
      : input.netWeight * input.makingChargeValue;
  const profit = (metal + wage) * (input.profitPercent / 100);
  const tax = (wage + profit) * (input.vatPercent / 100);
  return {
    metal: Math.round(metal),
    wage: Math.round(wage),
    profit: Math.round(profit),
    tax: Math.round(tax),
    total: Math.round(metal + wage + profit + tax),
  };
}

function defaultGoldQuote(item: WeightItem, pricePerGram: number, defaults: { wage: number; profit: number }, vatPercent: number) {
  return goldQuote({
    netWeight: numberFrom(item.netWeight),
    purity: item.purity,
    pricePerGram,
    makingChargeType: "percent",
    makingChargeValue: defaults.wage,
    profitPercent: defaults.profit,
    vatPercent,
  });
}

export async function loadPosCatalog(
  industry: Industry,
  options: { vatPercent: number },
): Promise<PosCatalog> {
  if (industry === "food_service") return loadMenuCatalog(vatPercentSafe(options.vatPercent));
  if (industry === "jewelry") return loadJewelryCatalog(options.vatPercent);
  if (industry === "watch") return loadWatchCatalog(options.vatPercent);
  if (industry === "automotive") return loadVehicleCatalog(options.vatPercent);

  const variantApi = variantsApiFor(industry);
  if (variantApi) return loadVariantCatalog(industry, variantApi, options.vatPercent);

  return { products: [], categories: [], goldPricePerGram: null };
}

function vatPercentSafe(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function loadMenuCatalog(vatPercent: number): Promise<PosCatalog> {
  const { ok, data } = await api<MenuTreePayload>("/api/menu");
  if (!ok) return { products: [], categories: [], goldPricePerGram: null };
  const menu = toRestaurantMenu(data);

  const groupsById = new Map<string, RestaurantModifierGroup>(
    menu.modifierGroups.map((group) => [group.id, group]),
  );
  const modifiersByGroup = new Map<string, PosOption[]>();
  for (const modifier of menu.modifiers) {
    if (!modifier.isActive) continue;
    const list = modifiersByGroup.get(modifier.groupId) ?? [];
    list.push({ id: modifier.id, name: modifier.name, priceDelta: modifier.priceDelta });
    modifiersByGroup.set(modifier.groupId, list);
  }
  const groupsByItem = new Map<string, PosOptionGroup[]>();
  for (const attachment of menu.itemModifierGroups) {
    if (!attachment.isActive) continue;
    const group = groupsById.get(attachment.modifierGroupId);
    if (!group?.isActive) continue;
    const options = modifiersByGroup.get(group.id) ?? [];
    if (options.length === 0) continue;
    const list = groupsByItem.get(attachment.menuItemId) ?? [];
    list.push({
      id: group.id,
      name: group.name,
      minSelect: attachment.minSelectOverride ?? group.minSelect,
      maxSelect: attachment.maxSelectOverride ?? group.maxSelect,
      options,
    });
    groupsByItem.set(attachment.menuItemId, list);
  }

  const categoryName = new Map(menu.categories.map((category) => [category.id, category.name]));
  const categoryTax = new Map(menu.categories.map((category) => [category.id, category.taxRate]));
  const sellable = menu.items.filter((item) => item.isActive && item.categoryId !== null);
  const products: PosProduct[] = sellable.map((item) => {
    const modifierGroups = groupsByItem.get(item.id) ?? [];
    return {
      ...productBase(),
      key: item.id,
      id: item.id,
      name: item.name,
      sku: item.sku,
      price: item.price,
      category: categoryName.get(item.categoryId ?? "") ?? "منو",
      imageMediaId: item.imageMediaId,
      imageUrl: item.imageUrl,
      kind: "menu",
      hasOptions: modifierGroups.length > 0,
      modifierGroups,
      vatPercent: vatPercentSafe(categoryTax.get(item.categoryId ?? "") ?? vatPercent),
    };
  });

  return {
    products,
    categories: Array.from(
      new Set(
        menu.categories
          .filter((category) => category.isActive)
          .map((category) => category.name),
      ),
    ),
    goldPricePerGram: null,
  };
}

async function loadJewelryCatalog(vatPercent: number): Promise<PosCatalog> {
  const [itemsRes, pricesRes] = await Promise.all([
    api<{ items?: WeightItem[] }>("/api/jewelry/items"),
    api<{ prices?: GoldPriceRow[] }>("/api/jewelry/prices"),
  ]);
  const items = itemsRes.ok ? itemsRes.data.items ?? [] : [];
  const prices = pricesRes.ok ? pricesRes.data.prices ?? [] : [];
  const price18 = prices.find((row) => row.purity === "18")?.pricePerGram ?? prices[0]?.pricePerGram ?? 0;
  const profile = industryProfile("jewelry");
  const defaults = {
    wage: profile.retailDefaults?.goldMakingChargePercent ?? 7,
    profit: profile.retailDefaults?.goldProfitPercent ?? 7,
  };

  return {
    products: items
      .filter((item) => item.status === "in_stock" || item.status === "available")
      .map((item) => {
        const quote = defaultGoldQuote(item, price18, defaults, vatPercentSafe(vatPercent));
        return {
          ...productBase(),
          key: item.id,
          id: item.id,
          name: item.name,
          sku: item.sku,
          price: quote.total,
          category: item.purity ? `${item.purity} عیار` : "طلا و جواهر",
          kind: "gold",
          hasOptions: true,
          weight: { netWeight: item.netWeight, purity: item.purity },
          vatPercent: vatPercentSafe(vatPercent),
        };
      }),
    categories: Array.from(new Set(items.map((item) => `${item.purity} عیار`))),
    goldPricePerGram: price18,
  };
}

async function loadWatchCatalog(vatPercent: number): Promise<PosCatalog> {
  const [unitsResult, modelsResult, stockResult] = await Promise.all([
    api<{ units?: SerialUnit[] }>("/api/watch/units"),
    api<{ items?: WatchModelRow[] }>("/api/watch/items"),
    api<{ items?: WatchStockRow[] }>("/api/stock/items?forCounts=false"),
  ]);
  const units = unitsResult.ok ? unitsResult.data.units ?? [] : [];
  const models = modelsResult.ok ? modelsResult.data.items ?? [] : [];
  const stockRows = stockResult.ok ? stockResult.data.items ?? [] : [];
  const modelById = new Map(models.map((model) => [model.id, model]));
  const stockSkuById = new Map(
    stockRows
      .map((row) => [row.id, row.sku?.trim()] as const)
      .filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
  const modelPrice = (itemId: string, fallback?: number | null): number => {
    const model = modelById.get(itemId);
    const price = Number(fallback ?? model?.salePrice ?? model?.salePriceRial ?? 0);
    return Number.isFinite(price) && price > 0 ? Math.round(price) : 0;
  };

  const inStockUnits = units.filter((unit) => unit.status === "in_stock");
  const inStockByModel = new Map<string, number>();
  for (const unit of inStockUnits) {
    inStockByModel.set(unit.itemId, (inStockByModel.get(unit.itemId) ?? 0) + 1);
  }
  const serialProducts: PosProduct[] = inStockUnits
    .filter((unit) => {
      const model = modelById.get(unit.itemId);
      return !model || (model.isActive !== false && model.isSellable !== false);
    })
    .map((unit) => {
      const model = modelById.get(unit.itemId);
      const searchCodes = Array.from(
        new Set(
          [model?.sku, stockSkuById.get(unit.itemId)]
            .map((code) => code?.trim())
            .filter((code): code is string => Boolean(code)),
        ),
      );
      return {
        ...productBase(),
        key: unit.id,
        id: unit.id,
        name: unit.itemName,
        sku: unit.serialNumber,
        searchCodes,
        price: modelPrice(unit.itemId, unit.salePrice ?? unit.sale_price),
        category: "ساعت",
        kind: "watch",
        hasOptions: true,
        quantity: "1",
        warrantyMonths: unit.warrantyMonths,
        vatPercent: vatPercentSafe(vatPercent),
      };
    });

  const ordinaryProducts: PosProduct[] = [];
  const stockSellableIds = new Set<string>();
  const unavailableProducts: PosUnavailableProduct[] = [];
  if (stockResult.ok) {
    for (const row of stockRows) {
      // Only plain untracked finished goods can be sold by quantity here.
      // Serialized watches use their unit/warranty path, weight pieces the
      // gold workflow, and batch stock its lot allocation path; inactive or
      // not-for-sale items never sell. The same rule is enforced server-side
      // in assertQuantitySaleEligible before settlement.
      if (row.tracking !== "none") continue;
      if (row.isActive === false || row.isSellable === false) continue;
      const quantity = Number(row.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        unavailableProducts.push({ name: row.name, sku: row.sku, reason: "out_of_stock" });
        continue;
      }
      const price = modelPrice(row.id, row.unitPrice);
      stockSellableIds.add(row.id);
      ordinaryProducts.push({
        ...productBase(),
        key: row.id,
        id: row.id,
        name: row.name,
        sku: row.sku,
        barcode: row.barcode ?? null,
        price,
        category: "ساعت",
        kind: "accessory",
        hasOptions: price <= 0,
        quantity: String(row.quantity),
        vatPercent: vatPercentSafe(vatPercent),
      });
    }
  }
  if (modelsResult.ok && unitsResult.ok) {
    for (const model of models) {
      if ((inStockByModel.get(model.id) ?? 0) > 0 || stockSellableIds.has(model.id)) continue;
      unavailableProducts.push({ name: model.name, sku: model.sku, reason: "no_serial_unit" });
    }
  }

  return {
    products: [...serialProducts, ...ordinaryProducts],
    categories: ["ساعت"],
    goldPricePerGram: null,
    unavailableProducts,
  };
}

async function loadVariantCatalog(industry: Industry, variantApi: string, vatPercent: number): Promise<PosCatalog> {
  const { ok, data } = await api<{ items?: VariantRow[] }>(`${variantApi}/items`);
  const rows = ok ? data.items ?? [] : [];
  const kind: PosProductKind = industry === "cosmetics" ? "cosmetic" : industry === "wholesale" || industry === "tools_fittings" || industry === "haberdashery" || industry === "fashion_apparel" ? "stocked" : "accessory";

  const products = rows
    .filter((row) => row.isActive !== false && row.isSellable !== false && row.kind !== "variant_parent")
    .map((row) => {
      const quantity = industry === "cosmetics" ? row.sellableQuantity ?? row.quantity ?? "0" : row.quantity ?? "0";
      const batches = (row.batches ?? []).map((batch) => ({
        id: batch.id,
        batchNumber: batch.batchNumber ?? batch.batch_number ?? "",
        expiryDate: batch.expiryDate ?? batch.expiry_date ?? null,
        quantity: batch.quantity,
      }));
      const attributes = row.attributes ?? [];
      const conversionFactor = row.conversionFactor == null ? null : Number(row.conversionFactor);
      return {
        ...productBase(),
        key: row.id,
        id: row.id,
        name: row.parentName && row.parentName !== row.name ? `${row.parentName} · ${row.name}` : row.name,
        sku: row.sku ?? null,
        price: row.unitPrice ?? 0,
        category: row.parentName ?? "کالاها",
        barcode: row.barcode ?? null,
        imageMediaId: row.imageMediaId ?? null,
        imageUrl: row.imageMediaId ? IMAGE_URL(row.imageMediaId) : null,
        kind,
        hasOptions:
          attributes.length > 0 ||
          batches.length > 0 ||
          (conversionFactor !== null && conversionFactor > 1) ||
          row.unitPrice == null,
        quantity,
        sellableQuantity: row.sellableQuantity ?? null,
        consigned: row.consigned === true,
        unit: row.unit ?? null,
        subUnit: row.subUnit ?? null,
        conversionFactor,
        attributes,
        batches,
        vatPercent: vatPercentSafe(vatPercent),
      };
    });

  return {
    products,
    categories: Array.from(new Set(products.map((product) => product.category))),
    goldPricePerGram: null,
  };
}

async function loadVehicleCatalog(vatPercent: number): Promise<PosCatalog> {
  const { ok, data } = await api<{ vehicles?: VehicleRow[] }>(
    "/api/automotive/vehicles?states=in_stock&limit=200",
  );
  const vehicles = ok ? data.vehicles ?? [] : [];
  return {
    products: vehicles.map((vehicle) => ({
      ...productBase(),
      key: vehicle.serialId,
      id: vehicle.serialId,
      name: vehicle.displayName ?? `${vehicle.make} ${vehicle.model}${vehicle.trim ? ` ${vehicle.trim}` : ""}`,
      sku: vehicle.vin ?? null,
      price: vehicle.askingPriceRial ?? 0,
      category: vehicle.make || "خودروها",
      kind: "vehicle",
      hasOptions: true,
      stockNumber: vehicle.stockNumber,
      vatPercent: vatPercentSafe(vatPercent),
    })),
    categories: Array.from(new Set(vehicles.map((vehicle) => vehicle.make).filter(Boolean))),
    goldPricePerGram: null,
  };
}


/** Find a known catalogue row matching the query that has no sellable stock/unit. */
export function unavailableProductForQuery(
  catalog: PosCatalog | null | undefined,
  query: string,
): PosUnavailableProduct | null {
  const q = normalize(query);
  if (!q || !catalog?.unavailableProducts?.length) return null;
  return (
    catalog.unavailableProducts.find((product) =>
      normalize(`${product.name} ${product.sku ?? ""}`).includes(q),
    ) ?? null
  );
}

/** Filter used by the easy grid and the normal form's picker. */
export function filterProducts(
  products: readonly PosProduct[],
  input: { category: string; query: string },
): PosProduct[] {
  const q = normalize(input.query);
  return products.filter((product) => {
    if (input.category && input.category !== "همه" && product.category !== input.category) return false;
    if (!q) return true;
    return normalize(
      `${product.name} ${product.sku ?? ""} ${(product.searchCodes ?? []).join(" ")} ${product.category} ${product.barcode ?? ""} ${product.stockNumber ?? ""}`,
    ).includes(q);
  });
}

function normalize(value: string): string {
  return value
    .toLocaleLowerCase("fa")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/\s+/g, " ")
    .trim();
}
