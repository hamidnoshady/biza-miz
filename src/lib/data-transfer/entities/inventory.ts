/**
 * Inventory adapters — stock items, current stock levels and warehouses.
 *
 * `inventory_items` is location-scoped, like the menu: an anbar belongs to a
 * branch. Stock *levels* and warehouses are export-only:
 *
 *  - A stock level is the running total of `stock_movements`, each of which
 *    carries a cost layer and a journal entry. Setting a quantity directly
 *    would desynchronise the ledger from the shelf; a physical count is what
 *    changes a level, and the count flow already exists (`stock_counts`).
 *  - A "warehouse" in this product is a branch (`locations`), created through
 *    branch management with its own settings, printers and staff — not
 *    something to bulk-create from a spreadsheet.
 */

import { query } from "../../db";
import { postgresDateToIso } from "../../jalali";
import { registerAdapter, RowRejection, type EntityAdapter } from "../adapters";
import {
  LEGACY_QUANTITY_SENTINEL,
  legacyIntegerRial,
  legacyItemIdentity,
  legacyQuantity,
} from "../legacy-item";

function isoDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return postgresDateToIso(value);
  return String(value).slice(0, 10);
}

function text(value: unknown): string | null {
  const trimmed = String(value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

function requireLocation(locationId: string | null): string {
  if (!locationId) throw new RowRejection("شعبهٔ فعالی برای این عملیات انتخاب نشده است.");
  return locationId;
}

const itemsAdapter: EntityAdapter = {
  entity: "inventory.items",
  async read(context, options) {
    const locationId = requireLocation(context.locationId);
    const where = ["i.location_id = $1"];
    const params: unknown[] = [locationId];
    if (options.ids && options.ids.length > 0) {
      params.push([...options.ids]);
      where.push(`i.id = ANY($${params.length}::uuid[])`);
    }
    if (options.filters.activeOnly === true) where.push("i.is_active");
    if (typeof options.filters.search === "string" && options.filters.search.trim()) {
      params.push(options.filters.search.trim());
      where.push(`i.name ILIKE '%' || $${params.length} || '%'`);
    }
    params.push(options.limit);
    const { rows } = await query<Record<string, unknown>>(
      `SELECT i.id, i.name, i.sku, i.unit, i.reorder_level AS "reorderLevel",
              i.purchase_unit AS "purchaseUnit",
              i.purchase_unit_factor AS "purchaseUnitFactor",
              i.avg_cost AS "avgCost", i.is_active AS "isActive",
              i.legacy_code AS "legacyCode", i.group_name AS "groupName",
              i.subgroup_name AS "subgroupName", i.sale_price_rial AS "salePrice",
              i.last_cost_rial AS "lastCost", i.discount_percent AS "discount",
              (SELECT coalesce(sum(sm.quantity), 0)
                 FROM stock_movements sm
                WHERE sm.inventory_item_id = i.id) AS "quantity",
              i.created_at AS "createdAt"
         FROM inventory_items i
        WHERE ${where.join(" AND ")}
        ORDER BY i.name
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((row) => ({
      ...row,
      reorderLevel: row.reorderLevel === null ? null : Number(row.reorderLevel),
      purchaseUnitFactor:
        row.purchaseUnitFactor === null ? null : Number(row.purchaseUnitFactor),
      // avg_cost is numeric Rial; the money field renders it in the business's
      // display unit, so it must arrive as a number, not a numeric string.
      avgCost: Math.round(Number(row.avgCost ?? 0)),
      salePrice: row.salePrice === null ? null : Number(row.salePrice),
      lastCost: row.lastCost === null ? null : Number(row.lastCost),
      discount: row.discount === null ? null : Number(row.discount),
      quantity: Number(row.quantity ?? 0),
      createdAt: isoDate(row.createdAt),
    }));
  },
  async write(context, values, options) {
    const locationId = requireLocation(context.locationId);
    const name = text(values.name);
    if (!name) throw new RowRejection("نام کالا الزامی است.");
    /*
     * A legacy file's unit column is often blank, and a blank unit is not a
     * reason to refuse 6,308 real items. The platform's default is the count
     * unit the inventory screen already shows for an item with no explicit
     * unit; a file that does state one keeps it.
     */
    const unit = text(values.unit) ?? "عدد";
    const sku = text(values.sku);
    const legacyCode = text(values.legacyCode);
    /*
     * Only a legacy-shaped row gets the derived identity. An ordinary inventory
     * import that happens to share a name with another row must keep the
     * operator's chosen duplicate rule; adding a derived key to every row would
     * silently merge two items the operator meant to keep apart.
     */
    const legacyShaped =
      legacyCode != null ||
      values.groupName != null ||
      values.subgroupName != null ||
      values.salePrice != null ||
      values.lastCost != null ||
      values.discount != null ||
      values.quantity != null;
    const identity = legacyShaped ? legacyItemIdentity(values) : null;
    const groupName = text(values.groupName);
    const subgroupName = text(values.subgroupName);
    const avgCost = legacyIntegerRial(values.avgCost);
    const salePrice = legacyIntegerRial(values.salePrice);
    const lastCost = legacyIntegerRial(values.lastCost);
    const discount = values.discount == null || values.discount === "" ? null : Number(values.discount);
    const rawQuantity = legacyQuantity(values.quantity);
    /*
     * The grand-total row of a real export writes a sentinel in the quantity
     * column (this file writes 1,000,000,000 on its «سرويس» row). A quantity
     * that large is not a count; it is the file's own total marker, so it is
     * treated as zero for stock and the item itself is still created.
     */
    const quantity =
      rawQuantity === null || rawQuantity <= 0 || rawQuantity >= LEGACY_QUANTITY_SENTINEL ? 0 : rawQuantity;
    const warnings: string[] = [];
    if (rawQuantity !== null && rawQuantity < 0) {
      warnings.push("موجودی منفی در فایل به صفر تبدیل شد.");
    }
    if (rawQuantity !== null && rawQuantity >= LEGACY_QUANTITY_SENTINEL) {
      warnings.push("موجودی این سطر نشانهٔ جمع فایل است و به صفر تبدیل شد.");
    }

    const find = async (sql: string, params: unknown[]) => {
      const { rows } = await query<{ id: string }>(sql, params);
      return rows[0] ?? null;
    };

    let existing: { id: string } | null = null;
    if (sku && options.duplicateRule !== "legacy_item" && options.duplicateRule !== "name") {
      existing = await find(
        `SELECT id FROM inventory_items
          WHERE location_id = $1 AND lower(btrim(sku)) = lower(btrim($2)) LIMIT 1`,
        [locationId, sku],
      );
    }
    if (!existing) {
      existing = await find(
        `SELECT id FROM inventory_items
          WHERE location_id = $1 AND legacy_identity = $2 LIMIT 1`,
        [locationId, identity],
      );
    }
    if (!existing && legacyCode) {
      existing = await find(
        `SELECT id FROM inventory_items
          WHERE location_id = $1 AND legacy_code = $2 LIMIT 1`,
        [locationId, legacyCode],
      );
    }
    if (!existing) {
      existing = await find(
        `SELECT id FROM inventory_items
          WHERE location_id = $1 AND lower(btrim(name)) = lower(btrim($2)) LIMIT 1`,
        [locationId, name],
      );
    }

    let itemId: string;
    let status: "created" | "updated" | "skipped";
    if (existing && options.duplicateStrategy === "skip") {
      // A duplicate row still carries stock the first row did not (the real
      // file splits one product across several rows). The item is not created
      // again, but its opening movement is still recorded below.
      itemId = existing.id;
      status = "skipped";
    } else if (existing) {
      await query(
        `UPDATE inventory_items
            SET name = $3, unit = coalesce($4, unit), sku = coalesce($5, sku),
                reorder_level = coalesce($6, reorder_level),
                purchase_unit = coalesce($7, purchase_unit),
                purchase_unit_factor = coalesce($8, purchase_unit_factor),
                is_active = coalesce($9, is_active),
                legacy_code = coalesce($10, legacy_code),
                legacy_identity = coalesce(legacy_identity, $11),
                group_name = coalesce($12, group_name),
                subgroup_name = coalesce($13, subgroup_name),
                sale_price_rial = coalesce($14, sale_price_rial),
                last_cost_rial = coalesce($15, last_cost_rial),
                discount_percent = coalesce($16, discount_percent),
                avg_cost = CASE
                  WHEN $17::numeric IS NULL THEN avg_cost
                  WHEN $18::boolean THEN $17::numeric
                  ELSE avg_cost
                END,
                updated_at = now()
          WHERE location_id = $1 AND id = $2`,
        [
          locationId,
          existing.id,
          name,
          unit,
          sku,
          values.reorderLevel ?? null,
          text(values.purchaseUnit),
          values.purchaseUnitFactor ?? null,
          values.isActive ?? null,
          legacyCode,
          identity,
          groupName,
          subgroupName,
          salePrice,
          lastCost,
          discount,
          avgCost,
          Boolean(
            legacyCode ||
              groupName ||
              subgroupName ||
              salePrice != null ||
              lastCost != null ||
              discount != null ||
              values.quantity != null,
          ),
        ],
      );
      itemId = existing.id;
      status = "updated";
    } else {
      // The explicit ::numeric casts are load-bearing: an untyped parameter
      // next to the integer literal `0` is inferred as int4 by coalesce, which
      // overflows a Rial cost above 2,147,483,647.
      const { rows } = await query<{ id: string }>(
        `INSERT INTO inventory_items
           (location_id, name, sku, unit, reorder_level, purchase_unit,
            purchase_unit_factor, is_active, legacy_code, legacy_identity,
            group_name, subgroup_name, sale_price_rial, last_cost_rial,
            discount_percent, avg_cost)
         VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::numeric, 1), coalesce($8, true),
                 $9, $10, $11, $12, $13, $14, $15, coalesce($16::numeric, 0))
         RETURNING id`,
        [
          locationId,
          name,
          sku,
          unit,
          values.reorderLevel ?? null,
          text(values.purchaseUnit),
          values.purchaseUnitFactor ?? null,
          values.isActive ?? null,
          legacyCode,
          identity,
          groupName,
          subgroupName,
          salePrice,
          lastCost,
          discount,
          avgCost,
        ],
      );
      itemId = rows[0].id;
      status = "created";
    }

    /*
     * Opening stock is a movement, not a column: `stock_movements` is the
     * append-only ledger every stock report sums, and writing `avg_cost` alone
     * would value an item the shelf says is empty. The movement is keyed by the
     * job row, so a retried job that already wrote it does not add it twice.
     */
    if (quantity > 0) {
      const idempotencyNote = legacyCode
        ? `legacy-opening:${legacyCode}`
        : `legacy-opening:${identity ?? sku ?? name}:${context.rowNumber ?? 0}`;
      const { rows: prior } = await query<{ id: string }>(
        `SELECT id::text AS id FROM stock_movements
          WHERE location_id = $1 AND inventory_item_id = $2 AND source_type = 'opening'
            AND note = $3 LIMIT 1`,
        [locationId, itemId, idempotencyNote],
      );
      if (!prior[0]) {
        await query(
          `INSERT INTO stock_movements
             (location_id, inventory_item_id, type, quantity, unit_cost,
              source_type, note, created_by)
           VALUES ($1, $2, 'adjustment', $3, $4, 'opening', $5, $6::uuid)`,
          [locationId, itemId, quantity, avgCost, idempotencyNote, context.actorUserId],
        );
      }
    }

    return status === "skipped"
      ? { status, id: itemId, reason: `کالای «${name}» از پیش ثبت شده است.`, warnings }
      : { status, id: itemId, warnings };
  },
  async resolveReference(context, lookup) {
    const locationId = requireLocation(context.locationId);
    const needle = lookup.trim();
    if (!needle) return null;
    const { rows } = await query<{ id: string; name: string }>(
      `SELECT id, name FROM inventory_items
        WHERE location_id = $1
          AND (lower(btrim(name)) = lower(btrim($2))
               OR lower(btrim(sku)) = lower(btrim($2))
               OR legacy_code = $2)
        LIMIT 1`,
      [locationId, needle],
    );
    return rows[0] ? { id: rows[0].id, label: rows[0].name } : null;
  },
};

const stockAdapter: EntityAdapter = {
  entity: "inventory.stock",
  async read(context, options) {
    const locationId = requireLocation(context.locationId);
    const where = ["i.location_id = $1"];
    const params: unknown[] = [locationId];
    if (options.filters.belowReorder === true) {
      where.push(`i.reorder_level IS NOT NULL AND coalesce(sm.quantity, 0) <= i.reorder_level`);
    }
    if (options.filters.activeOnly === true) where.push("i.is_active");
    params.push(options.limit);
    const { rows } = await query<Record<string, unknown>>(
      `WITH movement_totals AS (
         SELECT inventory_item_id, sum(quantity) AS quantity
           FROM stock_movements
          WHERE location_id = $1
          GROUP BY inventory_item_id
       )
       SELECT i.name AS "itemName", i.sku, i.unit,
              coalesce(sm.quantity, 0) AS quantity,
              i.reorder_level AS "reorderLevel",
              i.avg_cost AS "avgCost",
              round(coalesce(sm.quantity, 0) * i.avg_cost) AS "stockValue"
         FROM inventory_items i
         LEFT JOIN movement_totals sm ON sm.inventory_item_id = i.id
        WHERE ${where.join(" AND ")}
        ORDER BY i.name
        LIMIT $${params.length}`,
      params,
    );
    return rows.map((row) => ({
      ...row,
      quantity: Number(row.quantity ?? 0),
      reorderLevel: row.reorderLevel === null ? null : Number(row.reorderLevel),
      avgCost: Math.round(Number(row.avgCost ?? 0)),
      stockValue: Math.round(Number(row.stockValue ?? 0)),
    }));
  },
};

const warehousesAdapter: EntityAdapter = {
  entity: "inventory.warehouses",
  async read(context, options) {
    const { rows } = await query<Record<string, unknown>>(
      `SELECT l.id, l.name, l.address, l.phone, l.timezone, l.is_active AS "isActive",
              (SELECT count(*)::int FROM inventory_items i WHERE i.location_id = l.id)
                AS "itemCount"
         FROM locations l
        WHERE l.business_id = $1
        ORDER BY l.name
        LIMIT $2`,
      [context.businessId, options.limit],
    );
    return rows;
  },
};

export function registerInventoryAdapters(): void {
  registerAdapter(itemsAdapter);
  registerAdapter(stockAdapter);
  registerAdapter(warehousesAdapter);
}

/**
 * The one item a legacy catalogue always needs and never reliably contains: a
 * free-form «خدمات» line the POS can sell without a stock count. The reference
 * file has a «سرويس» row with the file's sentinel quantity; that row is the
 * source's own marker, not a sellable service. This ensures a real service item
 * exists once per branch, keyed by the same deterministic identity the
 * catalogue uses, so a second import does not add another.
 */
export async function ensureLegacyServiceItem(
  businessId: string,
  locationId: string,
): Promise<boolean> {
  const identity = legacyItemIdentity({
    name: "خدمات",
    subgroupName: "خدمات",
    salePrice: 0,
    avgCost: 0,
  });
  const { rows: existing } = await query<{ id: string }>(
    `SELECT i.id FROM inventory_items i
       JOIN locations l ON l.id = i.location_id
      WHERE i.location_id = $1 AND l.business_id = $2
        AND (i.legacy_identity = $3 OR lower(btrim(i.name)) = 'خدمات')
      LIMIT 1`,
    [locationId, businessId, identity],
  );
  if (existing[0]) return false;
  await query(
    `INSERT INTO inventory_items
       (location_id, name, unit, group_name, subgroup_name, sale_price_rial,
        last_cost_rial, discount_percent, avg_cost, legacy_identity, is_active)
     VALUES ($1, 'خدمات', 'عدد', 'خدمات', 'خدمات', 0, 0, 0, 0, $2, true)`,
    [locationId, identity],
  );
  return true;
}
