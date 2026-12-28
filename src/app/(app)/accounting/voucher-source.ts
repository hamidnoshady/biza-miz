import { ACCOUNTING_WORKSPACE_HREFS } from "@/lib/app-routes";
import { isUuid } from "@/lib/uuid";
import { accountingSectionHref } from "./accounting-routes";

/** A journal source links only when its ID identifies the owning document. */
export function voucherSourceHref(sourceType: string | null, sourceId: string | null): string | null {
  if (!isUuid(sourceId)) return null;

  const inventory = ACCOUNTING_WORKSPACE_HREFS.inventory;
  switch (sourceType) {
    case "expense":
      return `${accountingSectionHref("expenses")}?expense=${sourceId}`;
    case "financial_transfer":
      return `${accountingSectionHref("transfers")}?transfer=${sourceId}`;
    case "warehouse_receipt":
    case "warehouse_issue":
    case "retail_warehouse_document":
      return `${inventory}?tab=documents&doc=${sourceId}`;
    case "supplier_return":
      return `${inventory}?tab=purchases&return=${sourceId}`;
    case "purchase":
    case "item_purchase":
      return `${inventory}?tab=purchases&purchase=${sourceId}`;
    case "item_supplier_return":
      return `${inventory}?tab=returns&return=${sourceId}`;
    default:
      return null;
  }
}
