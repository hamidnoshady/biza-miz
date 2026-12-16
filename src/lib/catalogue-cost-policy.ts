/**
 * Who may see purchase-cost figures in the shared Accounting catalogue, and
 * the one redaction applied at the browser API boundary.
 *
 * `inventory.view` opens the catalogue to floor roles (a cashier sells from
 * it), so it must not imply the shop's cost basis. Cost is stock-management and
 * bookkeeping information: `inventory.adjust` (the grant that may record and
 * change cost) or `ledger.view` (the books) may read it; everyone else gets
 * the row without the cost fields at all — not just hidden in the UI.
 *
 * The operational MCP/catalogue read contract (ESH-249) has its own permission
 * model and keeps its fields; this module is for the browser routes only.
 */
import { PERMISSIONS, type Permission } from "./permissions";

export function canSeeCatalogueCost(permissions: ReadonlySet<Permission>): boolean {
  return permissions.has(PERMISSIONS.inventoryAdjust) || permissions.has(PERMISSIONS.ledgerView);
}

/** Retail variant boards (`items` + `item_stock`): unit purchase cost. */
export function redactVariantCost<T extends { unitCost?: number | null }>(
  rows: readonly T[],
  canSeeCost: boolean,
): T[] {
  if (canSeeCost) return [...rows];
  return rows.map((row) => ({ ...row, unitCost: null }));
}

/** Watch serial units (`item_serials`): per-unit purchase cost. */
export function redactSerialCost<T extends { unitCost?: number | null }>(
  units: readonly T[],
  canSeeCost: boolean,
): T[] {
  if (canSeeCost) return [...units];
  return units.map((unit) => ({ ...unit, unitCost: null }));
}

/** Jewelry weighted pieces (`item_weight_attributes` + `item_stones`): cost per gram and stone add-on. */
export function redactWeightCost<
  T extends { unitCostPerGram?: string | null; stoneCost?: number | null },
>(pieces: readonly T[], canSeeCost: boolean): T[] {
  if (canSeeCost) return [...pieces];
  return pieces.map((piece) => ({ ...piece, unitCostPerGram: null, stoneCost: 0 }));
}
