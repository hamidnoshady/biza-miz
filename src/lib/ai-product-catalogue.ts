import type { CatalogueListQuery, CatalogueReadContext } from "./operational-catalogue-read-service";
import { paginate } from "./operational-read-adapters";
import { formatMoneyText } from "./money";
import { isServiceTemplateId, SERVICE_TEMPLATE_KIND_LABELS, type ServiceTemplate } from "./product-service-template-input";
import { getServiceTemplate, listServiceTemplates } from "./product-service-templates";
import { readProductItemForEdit } from "./product-item-edit-service";
import { PRODUCT_PUBLISH_STATUS_LABELS } from "./product-content";
import { formatJalali } from "./jalali";
import type { Industry } from "./industries";
import { isProductWorkspaceIndustry } from "./product-workspace";

export async function readCatalogueEditFields(ctx: CatalogueReadContext & { industry: Industry }, id: string) {
  const snapshot = await readProductItemForEdit(ctx, id);
  if (!snapshot) return {};
  const { item, galleryMediaIds } = snapshot;
  const workspace = isProductWorkspaceIndustry(ctx.industry);
  return {
    coverMediaId: item.imageMediaId ?? null,
    galleryMediaIds,
    shortDescription: item.shortDescription,
    longDescription: item.longDescription,
    isSellable: item.isSellable,
    publishStatus: item.publishStatus,
    publishStatusLabel: PRODUCT_PUBLISH_STATUS_LABELS[item.publishStatus],
    taxSalePercent: item.taxSalePercent,
    taxPurchasePercent: item.taxPurchasePercent,
    ...(workspace ? {
      unit: item.unit,
      subUnit: item.subUnit,
      conversionFactor: item.conversionFactor,
      minOrderQty: item.minOrderQty,
      reorderReminderQty: item.reorderReminderQty,
      leadTimeDays: item.leadTimeDays,
      storageLocation: item.storageLocation,
      arrivalDateLabel: item.arrivalDate ? formatJalali(item.arrivalDate) : null,
      editableVariants: snapshot.variants.map((row) => ({
        id: row.id, sku: row.sku, barcode: row.barcode, imageMediaId: row.imageMediaId,
        isActive: row.isActive, statusLabel: row.isActive ? "فعال" : "غیرفعال",
      })),
    } : {}),
  };
}

const adapter = "service-templates";
const definitions = {
  record: "one service, package or retainer template available in the branch catalogue",
  quantity: "no warehouse stock is tracked for service templates",
  value: "the optional template price is a suggestion for invoicing, not stock value",
};
const unsupportedMetrics = ["stock quantity", "stock valuation"];

function present({ priceRial, ...template }: ServiceTemplate) {
  return {
    ...template,
    priceRial,
    recordType: "service_template",
    kindLabel: SERVICE_TEMPLATE_KIND_LABELS[template.kind],
    statusLabel: template.isActive ? "فعال" : "غیرفعال",
    price: priceRial === null ? null : {
      rial: priceRial,
      rialText: formatMoneyText(priceRial, "rial"),
      tomanText: formatMoneyText(priceRial, "toman"),
    },
  };
}

export async function runServiceCatalogueRead(
  ctx: CatalogueReadContext,
  query?: CatalogueListQuery,
  id?: string,
) {
  const scope = { businessId: ctx.businessId, locationId: ctx.locationId };
  if (id !== undefined) {
    if (!isServiceTemplateId(id)) return { ok: false, data: { error: "invalid_product_id" } };
    const template = await getServiceTemplate(scope, id);
    return template
      ? { ok: true, data: { adapter, definitions, product: present(template) } }
      : { ok: false, data: { error: "product_not_found" } };
  }
  const rows = await listServiceTemplates(scope);
  const counts = {
    records: rows.length,
    activeRecords: rows.filter((row) => row.isActive).length,
    inactiveRecords: rows.filter((row) => !row.isActive).length,
  };
  const base = {
    supported: true,
    adapter,
    definitions,
    unsupportedMetrics,
    scope: { locationId: ctx.locationId, branchScoped: true },
    counts,
  };
  if (!query) return { ok: true, data: base };
  const { limit, offset, ...filters } = query;
  const needle = filters.search.toLocaleLowerCase("fa-IR");
  const matching = rows.filter((row) => (
    (filters.status === "all" || row.isActive === (filters.status === "active")) &&
    (!needle || row.name.toLocaleLowerCase("fa-IR").includes(needle))
  ));
  return {
    ok: true,
    data: {
      ...base,
      filters,
      unsupportedFilters: ["type", "category"],
      page: paginate(matching.map(present), limit, offset),
    },
  };
}
