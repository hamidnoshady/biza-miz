/**
 * Authoritative eligibility for selling fungible stock by quantity.
 *
 * The POS catalogue (`pos-catalog.ts`) uses the same rule shape to decide what
 * to list, but this module is what the server settlement path enforces before
 * locking stock or writing an invoice / journal entry. Anything that is not a
 * plain, active, sellable, untracked item (`tracking: none`) fails closed:
 * serialized watches and weight pieces have their own unit-level sale paths,
 * and batch stock has its own FEFO allocation path.
 */
export type QuantitySaleRejection =
  | "not_found"
  | "inactive"
  | "not_sellable"
  | "variant_parent"
  | "ineligible_tracking";

export interface QuantitySaleItem {
  id: string;
  locationId: string;
  kind: string;
  tracking: string;
  isActive: boolean;
  isSellable: boolean;
}

export function quantitySaleRejection(
  item: QuantitySaleItem | null | undefined,
  locationId: string,
): QuantitySaleRejection | null {
  if (!item || item.locationId !== locationId) return "not_found";
  if (!item.isActive) return "inactive";
  if (!item.isSellable) return "not_sellable";
  if (item.kind === "variant_parent") return "variant_parent";
  if (item.kind !== "simple" && item.kind !== "variant_child") return "not_sellable";
  if (item.tracking !== "none") return "ineligible_tracking";
  return null;
}

export function quantitySaleErrorMessage(reason: QuantitySaleRejection): string {
  switch (reason) {
    case "not_found":
      return "کالا یافت نشد.";
    case "inactive":
      return "این کالا غیرفعال است و قابل فروش نیست.";
    case "not_sellable":
      return "این کالا فعلاً قابل فروش نیست.";
    case "variant_parent":
      return "خانوادهٔ کالا فروختنی نیست؛ یکی از تنوع‌ها را انتخاب کنید.";
    case "ineligible_tracking":
      return "فروش تعدادی این کالا مجاز نیست؛ کالاهای سریال‌دار، وزنی یا دسته‌ای مسیر فروش جداگانه دارند.";
  }
}
