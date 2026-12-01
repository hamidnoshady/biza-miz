/**
 * Domain-aware server apply runner for the #1118 reconciliation engine.
 * Kept separate from `service.ts` so `service.ts` stays decoupled from
 * domain writers like `createParty` and product creation services.
 */

import Decimal from "decimal.js";
import type { PoolClient } from "pg";
import { withTenantTransaction } from "../db";
import { getBusinessIndustry } from "../industry-guard";
import { partyWriteAudienceForActor } from "../member-access";
import { isRetailCatalogueIndustry } from "../industries";
import { createItem, createVariantChild } from "../items-service";
import { createParty } from "../parties-service";
import { getSetting, SETTING_KEYS } from "../settings";
import { HOLOO_IMPORT_SOURCE_TYPE, postReconciledHolooVoucherOnClient } from "../integrations/holoo/journal-import-service";
import type { HolooVoucherLine } from "../integrations/holoo/journal-plan";
import { finalizeReconciledImportJob } from "../data-transfer/import-service";
import { appendImportedOpeningStock } from "../item-opening-stock-service";
import { findActiveRunForConnection, hasNewSourceEventsForRun } from "./entry-guards";
import {
  applyRun,
  createFinancialDocumentApplyHandler,
  createInventoryApplyHandler,
  createPartyApplyHandler,
  createProductApplyHandler,
  crossCheckRun,
  financialDocumentCanonicalToken,
  getRunSummary,
  inventoryCanonicalToken,
  markRunStale,
  partyCanonicalToken,
  productCanonicalToken,
  ReconciliationError,
  type ApplyHandler,
  type ReconciliationRun,
} from "./service";

async function currentTokenForRun(run: ReconciliationRun): Promise<string> {
  return withTenantTransaction(run.businessId, async (client) => {
    switch (run.domain) {
      case "product":
        return productCanonicalToken(client, run);
      case "party":
        return partyCanonicalToken(client, run);
      case "financial_document":
        return financialDocumentCanonicalToken(client, run);
      case "inventory":
        return inventoryCanonicalToken(client, run);
    }
  });
}

/**
 * A source's events are buffered while any run owns its scope. Once the last
 * active run is applied, they can be replayed against the committed mappings.
 * Draining is deliberately skipped while another run is still open.
 */
export async function releaseDeferredInboxIfClear(businessId: string, connectionId: string | null): Promise<void> {
  if (!connectionId) return;
  try {
    if (await findActiveRunForConnection(businessId, connectionId)) return;
    const [{ getConnection }, { reprocessDeferredIngestEvents }] = await Promise.all([
      import("../integrations/connections-service"),
      import("../integrations/webhook-ingest-service"),
    ]);
    const connection = await getConnection(businessId, connectionId);
    if (connection) await reprocessDeferredIngestEvents(connection);
  } catch {
    // The reconcile has already committed. A failed drain must not turn a
    // successful apply into an error; the rows stay deferred for the next pass.
  }
}

/** The canonical id already committed for a source product (identity or mapping). */
async function resolveCanonicalProductForExternalId(
  ctx: { client: PoolClient; run: ReconciliationRun },
  externalId: string,
): Promise<string | null> {
  const { rows } = await ctx.client.query<{ canonical_id: string }>(
    `SELECT canonical_id::text AS canonical_id FROM source_identities
      WHERE business_id = $1 AND source_key = $2 AND domain = 'product'
        AND external_id = $3 AND retired_at IS NULL AND verified
      LIMIT 1`,
    [ctx.run.businessId, ctx.run.sourceKey, externalId],
  );
  if (rows[0]) return rows[0].canonical_id;
  if (!ctx.run.connectionId) return null;
  const { rows: mapped } = await ctx.client.query<{ local_id: string }>(
    `SELECT local_id::text AS local_id FROM integration_mappings
      WHERE business_id = $1 AND connection_id = $2::uuid
        AND entity_type IN ('product', 'holoo_goods') AND remote_id = $3
      LIMIT 1`,
    [ctx.run.businessId, ctx.run.connectionId, externalId],
  );
  return mapped[0]?.local_id ?? null;
}

/**
 * A product created from an external catalogue gets its shelf price and an
 * empty stock row. The source's stock figure is an opening balance, so it is
 * proposed on the branch's draft opening-stock document (with no cost — the
 * reviewer must enter one before it can post) instead of being written to the
 * shelf with no journal entry (GH #1567 F2).
 */
async function seedImportedItemStock(
  ctx: { client: PoolClient; run: ReconciliationRun; actor: { userId?: string | null } },
  locationId: string,
  itemId: string,
  price: string | null,
  stockQuantity: string | null | undefined,
): Promise<void> {
  await ctx.client.query(
    `INSERT INTO item_stock (item_id, quantity, unit_price)
     VALUES ($1, 0, $2)
     ON CONFLICT (item_id) DO NOTHING`,
    [itemId, price],
  );
  const qty = stockQuantity && /^\d+(?:\.\d+)?$/.test(stockQuantity) ? stockQuantity : null;
  if (qty && new Decimal(qty).gt(0)) {
    await appendImportedOpeningStock(ctx.client, {
      businessId: ctx.run.businessId,
      locationId,
      sourceKey: ctx.run.sourceKey,
      itemId,
      quantity: new Decimal(qty).toFixed(),
      unitCost: "0",
      createdBy: ctx.actor.userId ?? null,
    });
  }
}

function parseOptionalBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

export async function applyReconciliationRunWithDomainHandlers(input: {
  businessId: string;
  runId: string;
  locationId: string | null;
  actor: { userId: string | null; name: string };
}) {
  const { run } = await getRunSummary(input.businessId, input.runId);
  const industry = await getBusinessIndustry(input.businessId);
  const locationId = run.locationId ?? input.locationId;

  let handler: ApplyHandler;
  if (run.domain === "product") {
    const isRetail = isRetailCatalogueIndustry(industry);
    const isInventoryItemsScope =
      run.scope?.canonicalTable === "inventory_items" ||
      (industry === "food_service" && run.scope?.entityKey === "inventory.items");
    handler = createProductApplyHandler({
      async create(ctx) {
        const snap = ctx.item.snapshot as {
          name?: string;
          sku?: string | null;
          priceRial?: string;
          unit?: string;
          stockQuantity?: string;
          kind?: "simple" | "variant_parent" | "variant_child";
          parentExternalId?: string | null;
          variantOptions?: Record<string, string>;
          fields?: {
            unit?: string | null;
            reorderLevel?: number | string | null;
            purchaseUnit?: string | null;
            purchaseUnitFactor?: number | string | null;
            isActive?: boolean | null;
            legacyCode?: string | null;
            groupName?: string | null;
            subgroupName?: string | null;
            salePrice?: number | string | null;
            lastCost?: number | string | null;
            avgCost?: number | string | null;
            discount?: number | string | null;
            quantity?: number | string | null;
          };
        };
        if (!locationId) throw new Error("location_required");
        const name = (snap.name ?? "").trim() || `کالا ${ctx.item.externalKey}`;
        if (isInventoryItemsScope) {
          const unit = (snap.unit ?? snap.fields?.unit ?? "").trim() || "عدد";
          const reorderRaw = snap.fields?.reorderLevel;
          const reorder =
            reorderRaw != null && reorderRaw !== "" && Number.isFinite(Number(reorderRaw))
              ? Number(reorderRaw)
              : null;
          const factorRaw = snap.fields?.purchaseUnitFactor;
          const factor =
            factorRaw != null && factorRaw !== "" && Number.isFinite(Number(factorRaw))
              ? Number(factorRaw)
              : 1;
          const purchaseUnit =
            typeof snap.fields?.purchaseUnit === "string" && snap.fields.purchaseUnit.trim()
              ? snap.fields.purchaseUnit.trim()
              : null;
          const isActive = typeof snap.fields?.isActive === "boolean" ? snap.fields.isActive : true;
          const legacyCode =
            typeof snap.fields?.legacyCode === "string" && snap.fields.legacyCode.trim()
              ? snap.fields.legacyCode.trim()
              : null;
          const groupName =
            typeof snap.fields?.groupName === "string" && snap.fields.groupName.trim()
              ? snap.fields.groupName.trim()
              : null;
          const subgroupName =
            typeof snap.fields?.subgroupName === "string" && snap.fields.subgroupName.trim()
              ? snap.fields.subgroupName.trim()
              : null;
          const money = (value: unknown): number | null => {
            if (value == null || value === "") return null;
            const parsed = Number(value);
            return Number.isFinite(parsed) ? Math.round(parsed) : null;
          };
          const salePrice = money(snap.fields?.salePrice);
          const lastCost = money(snap.fields?.lastCost);
          const avgCost = money(snap.fields?.avgCost);
          const discount = money(snap.fields?.discount);
          const { legacyItemIdentity, openingStockQuantity } = await import(
            "../data-transfer/legacy-item"
          );
          const legacyIdentity =
            legacyCode ||
            groupName ||
            subgroupName ||
            salePrice != null ||
            lastCost != null ||
            discount != null ||
            snap.fields?.quantity != null
              ? legacyItemIdentity({ name, subgroupName, salePrice, avgCost })
              : null;
          let rows: Array<{ id: string }> = [];
          try {
            ({ rows } = await ctx.client.query<{ id: string }>(
              `INSERT INTO inventory_items
                 (location_id, name, sku, unit, reorder_level, purchase_unit, purchase_unit_factor, is_active,
                  legacy_code, legacy_identity, group_name, subgroup_name, sale_price_rial, last_cost_rial,
                  discount_percent, avg_cost)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, coalesce($16, 0))
               RETURNING id::text AS id`,
              [
                locationId,
                name,
                snap.sku ?? null,
                unit,
                reorder,
                purchaseUnit,
                factor,
                isActive,
                legacyCode,
                legacyIdentity,
                groupName,
                subgroupName,
                salePrice,
                lastCost,
                discount,
                avgCost,
              ],
            ));
          } catch (error) {
            // A legacy catalogue repeats a product on several rows. The first
            // row created the item; the second is the same catalogue entry and
            // must add its quantity, not fail on the deterministic-key index.
            if (
              legacyIdentity &&
              (error as { code?: string } | null)?.code === "23505"
            ) {
              const existing = await ctx.client.query<{ id: string }>(
                `SELECT id::text AS id FROM inventory_items
                  WHERE location_id = $1 AND legacy_identity = $2 LIMIT 1`,
                [locationId, legacyIdentity],
              );
              if (!existing.rows[0]) throw error;
              rows = existing.rows;
            } else {
              throw error;
            }
          }
          const openingQuantity = openingStockQuantity(snap.fields?.quantity ?? snap.stockQuantity);
          if (openingQuantity > 0) {
            const note = `legacy-opening:${legacyCode ?? ctx.item.externalKey}`;
            const { rows: prior } = await ctx.client.query<{ id: string }>(
              `SELECT id::text AS id FROM stock_movements
                WHERE location_id = $1 AND inventory_item_id = $2 AND source_type = 'opening'
                  AND note = $3 LIMIT 1`,
              [locationId, rows[0].id, note],
            );
            if (!prior[0]) {
              await ctx.client.query(
                `INSERT INTO stock_movements
                   (location_id, inventory_item_id, type, quantity, unit_cost, source_type, note, created_by)
                 VALUES ($1, $2, 'adjustment', $3, $4, 'opening', $5, $6::uuid)`,
                [locationId, rows[0].id, openingQuantity, avgCost, note, ctx.actor.userId],
              );
            }
          }
          return { canonicalId: rows[0].id };
        }
        if (isRetail) {
          const kind =
            snap.kind === "variant_parent" || snap.kind === "variant_child" ? snap.kind : "simple";
          if (kind === "variant_parent") {
            // A variable product is a non-sellable container: no stock row and
            // no price of its own. Its children carry those.
            const item = await createItem(
              {
                locationId,
                name,
                sku: snap.sku ?? null,
                kind: "variant_parent",
                tracking: "none",
              },
              ctx.client,
            );
            return { canonicalId: item.id };
          }
          if (kind === "variant_child") {
            const parentExternalId = (snap.parentExternalId ?? "").trim();
            if (!parentExternalId) throw new Error("variant_parent_missing");
            const parentItemId = await resolveCanonicalProductForExternalId(ctx, parentExternalId);
            if (!parentItemId) throw new Error("variant_parent_unresolved");
            const attributes = Object.entries(snap.variantOptions ?? {})
              .filter(([attribute, value]) => attribute.trim() && value.trim())
              .map(([attribute, value]) => ({ name: attribute, value }));
            if (attributes.length === 0) throw new Error("variant_options_missing");
            const item = await createVariantChild(
              parentItemId,
              locationId,
              name,
              snap.sku ?? null,
              attributes,
              ctx.client,
            );
            const price = snap.priceRial && /^\d+$/.test(snap.priceRial) && BigInt(snap.priceRial) > 0n ? snap.priceRial : null;
            await seedImportedItemStock(ctx, locationId, item.id, price, snap.stockQuantity);
            return { canonicalId: item.id };
          }
          const item = await createItem(
            {
              locationId,
              name,
              sku: snap.sku ?? null,
              kind: "simple",
              tracking: "none",
            },
            ctx.client,
          );
          const price = snap.priceRial && /^\d+$/.test(snap.priceRial) && BigInt(snap.priceRial) > 0n ? snap.priceRial : null;
          await seedImportedItemStock(ctx, locationId, item.id, price, snap.stockQuantity);
          return { canonicalId: item.id };
        }
        // Food-service fallback: insert into menu_items
        const { rows } = await ctx.client.query<{ id: string }>(
          `INSERT INTO menu_items (location_id, name, sku, price)
           VALUES ($1, $2, $3, $4)
           RETURNING id::text AS id`,
          [
            locationId,
            name,
            snap.sku ?? null,
            snap.priceRial && /^\d+$/.test(snap.priceRial) ? snap.priceRial : "0",
          ],
        );
        return { canonicalId: rows[0].id };
      },
    });
  } else if (run.domain === "party") {
    const partyAudience = await partyWriteAudienceForActor(input.businessId, input.actor.userId);
    handler = createPartyApplyHandler({
      async create(ctx) {
        const snap = ctx.item.snapshot as {
          name?: string;
          phone?: string | null;
          email?: string | null;
          role?: string;
          fields?: Record<string, unknown>;
        };
        const displayName = (snap.name ?? "").trim() || `شخص ${ctx.item.externalKey}`;
        const role = snap.role === "supplier" ? "Supplier" : "Customer";
        const fields = snap.fields ?? {};
        const text = (value: unknown): string | null => {
          const trimmed = String(value ?? "").trim();
          return trimmed === "" ? null : trimmed;
        };
        const money = (value: unknown): string | undefined => {
          if (value === null || value === undefined || value === "") return undefined;
          const parsed = Number(value);
          return Number.isFinite(parsed) ? String(Math.round(parsed)) : undefined;
        };
        const legacyCode = text(fields.legacyCode);
        const job = text(fields.job);
        const broker = text(fields.broker);
        const postalCode = text(fields.postalCode);
        const nationalId = text(fields.nationalId);
        const economicCode = text(fields.economicCode);
        const openingBalance = money(fields.openingBalance);
        const creditLimit = money(fields.creditLimit);
        const lastPaymentAmount = money(fields.lastPaymentAmount);
        const lastPaymentDate = text(fields.lastPaymentDate);
        const lastReceiptAmount = money(fields.lastReceiptAmount);
        const lastReceiptDate = text(fields.lastReceiptDate);
        const legacyCodeInUse = legacyCode
          ? (
              await ctx.client.query<{ id: string }>(
                `SELECT id::text AS id FROM parties
                  WHERE business_id = $1 AND legacy_code = $2 LIMIT 1`,
                [input.businessId, legacyCode],
              )
            ).rows[0] ?? null
          : null;
        const manualAccountingCode =
          text(fields.accountingCode) ??
          (legacyCode && !legacyCodeInUse && legacyCode.length <= 20 ? `1-${legacyCode}` : null);
        const party = await createParty(
          input.businessId,
          {
            displayName,
            role,
            roles: [role],
            phone: snap.phone ?? null,
            email: snap.email ?? null,
            legacyCode,
            accountingCode: manualAccountingCode,
            accountingCodeMode: manualAccountingCode ? "Manual" : "Automatic",
            generalInfo: {
              ...(partyAudience?.personnel !== false && nationalId ? { nationalId } : {}),
              ...(partyAudience?.personnel !== false && economicCode ? { economicCode } : {}),
              ...(job ? { job } : {}),
              ...(broker ? { broker } : {}),
            },
            addressInfo:
              partyAudience?.personnel !== false && postalCode ? { zipCode: postalCode } : undefined,
            financialInfo: partyAudience?.financial !== false
              ? {
                  ...(openingBalance !== undefined ? { openingBalanceRial: openingBalance } : {}),
                  ...(creditLimit !== undefined ? { creditLimitRial: creditLimit } : {}),
                  ...(lastPaymentAmount !== undefined ? { lastPaymentRial: lastPaymentAmount } : {}),
                  ...(lastPaymentDate ? { lastPaymentDate } : {}),
                  ...(lastReceiptAmount !== undefined ? { lastReceiptRial: lastReceiptAmount } : {}),
                  ...(lastReceiptDate ? { lastReceiptDate } : {}),
                }
              : undefined,
          },
          { locationId: locationId ?? undefined, actorId: input.actor.userId ?? null },
        );
        return { canonicalId: party.id };
      },
    });
  } else if (run.domain === "financial_document") {
    handler = createFinancialDocumentApplyHandler({
      canonicalType: "journal_entries",
      mappingEntityType: run.provider === "holoo" ? "holoo_journal" : undefined,
      async create(ctx) {
        const snap = ctx.item.snapshot as {
          kind?: string;
          date?: string | null;
          fields?: {
            memo?: string | null;
            lines?: Array<{
              accountCode?: string;
              debitRial?: unknown;
              creditRial?: unknown;
              costCenterCode?: string | null;
              profitCenterCode?: string | null;
              departmentCode?: string | null;
              detailCode?: string | null;
            }>;
          };
        };
        if (snap.kind !== "journal" || !Array.isArray(snap.fields?.lines) || snap.fields.lines.length === 0) {
          throw new Error("create_not_supported");
        }
        let resolvedLocationId = locationId;
        if (!resolvedLocationId) {
          const { rows: locRows } = await ctx.client.query<{ id: string }>(
            `SELECT id::text AS id FROM locations WHERE business_id = $1 AND is_active ORDER BY created_at LIMIT 1`,
            [ctx.run.businessId],
          );
          resolvedLocationId = locRows[0]?.id ?? null;
        }
        const lines: HolooVoucherLine[] = snap.fields.lines.map((line) => ({
          accountCode: String(line.accountCode ?? "").trim(),
          debitRial: parseOptionalBigInt(line.debitRial),
          creditRial: parseOptionalBigInt(line.creditRial),
          costCenterCode: line.costCenterCode ?? null,
          profitCenterCode: line.profitCenterCode ?? null,
          departmentCode: line.departmentCode ?? null,
          detailCode: line.detailCode ?? null,
        }));
        const { entryId } = await postReconciledHolooVoucherOnClient(ctx.client, {
          businessId: ctx.run.businessId,
          connectionId: ctx.run.connectionId,
          locationId: resolvedLocationId,
          voucher: {
            remoteId: ctx.item.externalKey,
            entryDate: (snap.date ?? "").trim() || new Date().toISOString().slice(0, 10),
            memo: snap.fields?.memo ?? null,
            lines,
          },
          createdBy: ctx.actor.userId ?? null,
          sourceType: ctx.run.provider === "holoo" ? HOLOO_IMPORT_SOURCE_TYPE : "reconciliation_import",
        });
        return { canonicalId: entryId };
      },
    });
  } else {
    const isRetail = isRetailCatalogueIndustry(industry);
    const costing = await getSetting<{
      method?: "fifo" | "lifo" | "weighted_average";
      system?: "perpetual" | "periodic";
    }>(input.businessId, SETTING_KEYS.costing);
    handler = createInventoryApplyHandler({
      canonicalType: isRetail ? "items" : "inventory_items",
      async create(ctx) {
        const snap = ctx.item.snapshot as {
          kind?: "snapshot" | "movement";
          cause?: string;
          productExternalId?: string | null;
          quantity?: string | null;
          fields?: {
            name?: string | null;
            unit?: string | null;
            unitCostRial?: string | null;
          };
        };
        if (!locationId) throw new Error("location_required");
        const qtyStr = typeof snap.quantity === "string" ? snap.quantity.trim() : "";
        const qty = new Decimal(qtyStr || "NaN");
        if (!qty.isFinite()) throw new Error("invalid_quantity");
        const unitCostRaw = snap.fields?.unitCostRial;
        const unitCostStr =
          typeof unitCostRaw === "string" && /^\d+$/.test(unitCostRaw.trim()) ? unitCostRaw.trim() : "0";
        const unitCostBig = BigInt(unitCostStr);

        if (isRetail) {
          let targetItemId = ctx.canonicalId;
          if (targetItemId) {
            const { rows } = await ctx.client.query<{ id: string }>(
              `SELECT id::text AS id FROM items WHERE id::text = $1 AND location_id = $2 LIMIT 1`,
              [targetItemId, locationId],
            );
            if (!rows[0]) targetItemId = null;
          }
          if (!targetItemId && snap.productExternalId) {
            const relatedKeys = ctx.run.connectionId
              ? [ctx.run.sourceKey, `holoo:${ctx.run.connectionId}:goods`, ctx.run.connectionId]
              : [ctx.run.sourceKey];
            const { rows: idRows } = await ctx.client.query<{ canonical_id: string }>(
              `SELECT canonical_id FROM source_identities
                WHERE business_id = $1 AND source_key = ANY($2::text[]) AND domain = 'product'
                  AND retired_at IS NULL AND verified AND external_id = $3
                LIMIT 1`,
              [ctx.run.businessId, relatedKeys, snap.productExternalId],
            );
            targetItemId = idRows[0]?.canonical_id ?? null;
          }
          if (!targetItemId && snap.productExternalId && ctx.run.connectionId) {
            const { rows: mapRows } = await ctx.client.query<{ local_id: string }>(
              `SELECT local_id::text AS local_id FROM integration_mappings
                WHERE business_id = $1 AND connection_id = $2
                  AND entity_type IN ('product', 'holoo_goods') AND remote_id = $3
                LIMIT 1`,
              [ctx.run.businessId, ctx.run.connectionId, snap.productExternalId],
            );
            targetItemId = mapRows[0]?.local_id ?? null;
          }
          if (!targetItemId) {
            const itemName = (snap.fields?.name ?? "").trim() || `کالا ${ctx.item.externalKey}`;
            const created = await createItem(
              { locationId, name: itemName, sku: null, kind: "simple", tracking: "none" },
              ctx.client,
            );
            targetItemId = created.id;
          }

          // GH #1567 F2 — imported retail stock never lands on the shelf
          // without its ledger effect. An opening snapshot becomes a line on
          // the branch's draft opening-stock document (reviewed and posted as
          // Dr inventory / Cr opening equity, exactly once). A bare movement
          // has no document behind it (no supplier, customer or count), so
          // there is nothing to post it against: it is refused for review
          // instead of silently changing quantity.
          if (snap.kind === "movement") throw new Error("retail_stock_movement_requires_document");
          if (qty.lt(0)) throw new Error("invalid_quantity");
          await appendImportedOpeningStock(ctx.client, {
            businessId: ctx.run.businessId,
            locationId,
            sourceKey: ctx.run.sourceKey,
            itemId: targetItemId,
            quantity: qty.toFixed(),
            unitCost: unitCostStr,
            createdBy: ctx.actor.userId ?? null,
          });
          return { canonicalId: targetItemId };
        }

        if (costing?.system === "periodic") throw new Error("periodic_system_unsupported");
        const method = costing?.method ?? "fifo";
        let inventoryItemId = ctx.canonicalId;
        if (inventoryItemId) {
          const { rows } = await ctx.client.query<{ id: string }>(
            `SELECT id::text AS id FROM inventory_items WHERE id::text = $1 AND location_id = $2 LIMIT 1`,
            [inventoryItemId, locationId],
          );
          if (!rows[0]) inventoryItemId = null;
        }
        const itemName = (snap.fields?.name ?? "").trim() || `کالای انبار ${ctx.item.externalKey}`;
        if (!inventoryItemId) {
          const { rows: existing } = await ctx.client.query<{ id: string }>(
            `SELECT id::text AS id FROM inventory_items
              WHERE location_id = $1 AND lower(btrim(name)) = lower(btrim($2))
              ORDER BY created_at LIMIT 1 FOR UPDATE`,
            [locationId, itemName],
          );
          inventoryItemId = existing[0]?.id ?? null;
        }
        if (!inventoryItemId) {
          const unit = (snap.fields?.unit ?? "").trim() || "unit";
          const { rows: inserted } = await ctx.client.query<{ id: string }>(
            `INSERT INTO inventory_items (location_id, name, sku, unit, avg_cost)
             VALUES ($1, $2, NULL, $3, $4)
             RETURNING id::text AS id`,
            [locationId, itemName, unit, unitCostStr],
          );
          inventoryItemId = inserted[0].id;
        }

        const { rows: existingEvent } = await ctx.client.query<{ id: string }>(
          `SELECT id::text AS id FROM inventory_events
            WHERE business_id = $1 AND source_type = 'reconciliation_import' AND source_id = $2::uuid
            LIMIT 1`,
          [ctx.run.businessId, ctx.run.id],
        );
        let eventId = existingEvent[0]?.id;
        if (!eventId) {
          const { rows: openingRows } = await ctx.client.query<{ id: string }>(
            `SELECT id::text AS id FROM inventory_events
              WHERE business_id = $1 AND event_type = 'opening'
              LIMIT 1`,
            [ctx.run.businessId],
          );
          const eventType =
            snap.cause === "opening" && openingRows.length === 0 ? "opening" : "stock_count_adjustment";
          const { rows: insertedEvent } = await ctx.client.query<{ id: string }>(
            `INSERT INTO inventory_events
               (business_id, location_id, event_type, source_type, source_id, created_by, posting_status, metadata)
             VALUES ($1, $2, $3, 'reconciliation_import', $4::uuid, $5, 'posted', $6::jsonb)
             RETURNING id::text AS id`,
            [
              ctx.run.businessId,
              locationId,
              eventType,
              ctx.run.id,
              ctx.actor.userId ?? null,
              JSON.stringify({ runId: ctx.run.id }),
            ],
          );
          eventId = insertedEvent[0].id;
        }

        let delta = qty;
        if (snap.kind !== "movement") {
          const { rows: stockRows } = await ctx.client.query<{ current_qty: string }>(
            `SELECT COALESCE(SUM(quantity), 0)::text AS current_qty
               FROM stock_movements
              WHERE location_id = $1 AND inventory_item_id = $2::uuid`,
            [locationId, inventoryItemId],
          );
          delta = qty.minus(new Decimal(stockRows[0]?.current_qty ?? "0"));
        }

        if (!delta.isZero()) {
          const costValue = Decimal.abs(delta).times(unitCostStr).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0);
          await ctx.client.query(
            `INSERT INTO stock_movements
               (location_id, inventory_item_id, type, quantity, unit_cost, cost_value_rial,
                source_type, source_id, note, created_by, inventory_event_id)
             VALUES ($1, $2::uuid, 'adjustment', $3, $4, $5, 'reconciliation_import', $6::uuid,
                     'ثبت از تطبیق پیش از ورود', $7, $6::uuid)`,
            [locationId, inventoryItemId, delta.toString(), unitCostStr, costValue, eventId, ctx.actor.userId ?? null],
          );
          if (delta.gt(0) && method !== "weighted_average") {
            await ctx.client.query(
              `INSERT INTO inventory_lots
                 (location_id, inventory_item_id, remaining_qty, unit_cost, source_type, source_id,
                  inventory_event_id, original_quantity, original_value_rial, remaining_value_rial)
               VALUES ($1, $2::uuid, $3, $4, 'reconciliation_import', $5::uuid, $5::uuid, $3, $6, $6)`,
              [locationId, inventoryItemId, delta.toString(), unitCostStr, eventId, costValue],
            );
          }
        }
        return { canonicalId: inventoryItemId };
      },
    });
  }

  // The review is only valid for the source version it was built from. A
  // product/customer/order event that arrived after staging means the source
  // moved; send the approvals back to review instead of applying an old view.
  if (await hasNewSourceEventsForRun(run)) {
    await markRunStale(input.businessId, run.id, ["source_changed"]);
    throw new ReconciliationError("preview_stale", { reasons: ["source_changed"] });
  }

  const canonicalToken = await currentTokenForRun(run);
  const summary = await applyRun({
    businessId: input.businessId,
    runId: run.id,
    handler,
    current: {
      sourceFingerprint: run.sourceFingerprint,
      policyVersion: run.policyVersion,
      canonicalToken,
    },
    actor: input.actor,
  });
  const crossCheck = await crossCheckRun(input.businessId, run.id);
  // An empty run proves nothing: do not let applying it release buffered
  // source events past review.
  if (summary.run.status === "applied" && (summary.counts?.read ?? 0) > 0) {
    await releaseDeferredInboxIfClear(input.businessId, run.connectionId);
  }
  if (summary.run.status === "applied" && run.sourceKind === "file" && run.sourceKey.startsWith("job:")) {
    await finalizeReconciledImportJob(input.businessId, run.id, {
      locationId: locationId ?? null,
      actorUserId: input.actor.userId,
      actorName: input.actor.name,
    });
  }
  return { summary, crossCheck };
}
