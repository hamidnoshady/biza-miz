/**
 * Which invoice line kinds each industry may sell through the retail till.
 *
 * Kept framework-free so the service guard and its unit tests share one
 * answer. A serialised watch sells as `watch`; ordinary untracked stock in a
 * watch shop (`tracking: none`, creating an `item_stock` row) sells as an
 * accessory-shaped finished-good line posted to the watch chart.
 */
import type { Industry } from "./industries";

export type RetailLineKind =
  | "gold"
  | "watch"
  | "vehicle"
  | "accessory"
  | "cosmetic"
  | "stocked"
  | "service";

export const RETAIL_LINE_KINDS_BY_INDUSTRY: Record<Industry, readonly RetailLineKind[]> = {
  // The service trades invoice described services (service-invoice.ts) — the
  // one line kind with no catalogue row and no stock.
  service_saas: ["service"],
  food_service: [],
  // Issue #799 — an AEC business writes statements for professional work, not
  // invoices for stock lines: its only line kind is a described service. Project
  // progress certificates (Wave 8) stay the workspace's commercial register;
  // this is the ordinary صورتحساب the ledger bills a client with.
  architecture_construction: ["service"],
  // Issue #1128 — an agency writes صورتحساب for work: a campaign retainer, a
  // creative package, a milestone on a video production, a media recharge. All
  // four are described services, so the trade gets the same single line kind
  // the other two service trades get, and the revenue account is picked from
  // the agency's own four (`service-invoice.ts`): 4640 campaign management,
  // 4650 creative and content, 4660 media, 4670 PR and events. Nothing here is
  // a stocked line — which is also why the trade gets no `items` rows, and why
  // a creative package can never be sold as anonymous stock.
  advertising_agency: ["service"],
  // Issue #839 — a dealership sells cars, but *not* through the generic
  // stocked-line path: §3's identity ("one serialized unit = one car, one VIN")
  // and §8 ("the line identifies the exact vehicle; no double sale; COGS frozen
  // at the effective cost; the reservation closes with the sale") are
  // invariants this line kind would have to carry, and the `stocked` kind
  // decrements a quantity instead of naming a serial. Until the vehicle line
  // kind lands with the sale path (§8, Wave 4 of the issue), the empty list is
  // the honest fail-closed answer: the counter refuses a vehicle invoice
  // («این نوع کالا در این کسب‌وکار قابل فروش نیست.») rather than selling a car
  // as anonymous stock. Wave 4 replaces this with ["vehicle"] and that is the
  // only edit this entry should ever need.
  automotive: ["vehicle"],
  jewelry: ["gold"],
  watch: ["watch", "accessory"],
  accessories: ["accessory"],
  cosmetics: ["cosmetic"],
  wholesale: ["stocked"],
  tools_fittings: ["stocked"],
  haberdashery: ["stocked"],
  // Issue #1567 — a fashion shop sells its stocked variants (one style's
  // size/colour children) through the ordinary retail line, exactly like the
  // other trade-goods trades: the line names the variant, decrements its
  // `item_stock` quantity and posts through the trade's own registered
  // `fashion_apparel.sale_revenue`/`sale_cogs` rules. No bespoke line kind —
  // a garment has no serial number and no weight dimension.
  fashion_apparel: ["stocked"],
};

export function isRetailLineKindAllowed(industry: Industry, kind: string): boolean {
  return (RETAIL_LINE_KINDS_BY_INDUSTRY[industry] as readonly string[]).includes(kind);
}
