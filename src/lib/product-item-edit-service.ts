import { withTenantTransaction, type PoolClient } from "./db";
import { assignBarcode } from "./item-barcodes-service";
import { getItem, listVariantChildren, updateItemMeta, type Item, type ItemMetaPatch } from "./items-service";
import type { Industry } from "./industries";

export interface ProductItemEditScope {
  businessId: string;
  locationId: string;
  industry: Industry;
}

const scopeParams = (scope: ProductItemEditScope, id: string) => [id, scope.locationId, scope.businessId];

async function scopedItem(client: PoolClient, scope: ProductItemEditScope, id: string, lock: boolean) {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i JOIN locations l ON l.id = i.location_id
      WHERE i.id = $1 AND i.location_id = $2 AND l.business_id = $3
      ${lock ? "FOR UPDATE OF i" : ""}`,
    scopeParams(scope, id),
  );
  if (!rows[0]) return null;
  const item = await getItem(id, client);
  if (!item) return null;
  if (scope.industry === "jewelry" && item.tracking !== "weight") return null;
  if ((scope.industry === "watch" || scope.industry === "automotive") && item.tracking !== "serial") return null;
  return item;
}

async function gallery(client: PoolClient, scope: ProductItemEditScope, id: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT m.media_asset_id AS id FROM item_media m
       JOIN media_assets a ON a.id = m.media_asset_id AND a.business_id = $2
      WHERE m.item_id = $1 AND a.deleted_at IS NULL
      ORDER BY m.sort_order, m.id`,
    [id, scope.businessId],
  );
  return rows.map(({ id }) => id);
}

export async function readProductItemForEdit(scope: ProductItemEditScope, id: string) {
  return withTenantTransaction(scope.businessId, async (client) => {
    const item = await scopedItem(client, scope, id, false);
    if (!item) return null;
    const variants = item.kind === "variant_parent"
      ? (await listVariantChildren(id)).filter((child) => child.locationId === scope.locationId)
      : [];
    return { item, variants, galleryMediaIds: await gallery(client, scope, id) };
  }, { locationId: scope.locationId, isolationLevel: "repeatable read" });
}

async function ownsImages(client: PoolClient, businessId: string, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM media_assets
      WHERE business_id = $1 AND id = ANY($2::uuid[]) AND kind = 'image'
        AND deleted_at IS NULL AND mime_type <> 'image/svg+xml'
      ORDER BY id FOR SHARE`,
    [businessId, unique],
  );
  return rows.length === unique.length;
}

export async function replaceProductItemMedia(
  scope: ProductItemEditScope,
  id: string,
  coverMediaId: string | null,
  galleryMediaIds: string[],
): Promise<{ error: "item_not_found" | "invalid_media_asset" | "unsupported_field" } | {
  item: Item | null; coverMediaId: string | null; galleryMediaIds: string[];
}> {
  return withTenantTransaction(scope.businessId, async (client) => {
    const item = await scopedItem(client, scope, id, true);
    if (!item) return { error: "item_not_found" } as const;
    if (item.kind === "variant_child" && galleryMediaIds.length > 0) return { error: "unsupported_field" } as const;
    if (!(await ownsImages(client, scope.businessId, coverMediaId ? [coverMediaId, ...galleryMediaIds] : galleryMediaIds))) {
      return { error: "invalid_media_asset" } as const;
    }
    const updated = await updateItemMeta(id, { imageMediaId: coverMediaId }, client);
    await client.query("DELETE FROM item_media WHERE item_id = $1", [id]);
    await client.query(
      `INSERT INTO item_media (item_id, media_asset_id, sort_order)
       SELECT $1, media_id, ordinality - 1
         FROM unnest($2::uuid[]) WITH ORDINALITY AS incoming(media_id, ordinality)`,
      [id, galleryMediaIds],
    );
    return { item: updated, coverMediaId, galleryMediaIds } as const;
  }, { locationId: scope.locationId });
}

export type ProductVariantPatch = Pick<ItemMetaPatch, "sku" | "barcode" | "imageMediaId" | "isActive"> & { id: string };

async function replacePrimaryBarcode(client: PoolClient, locationId: string, id: string, previous: string | null | undefined, next: string | null | undefined) {
  if (next === undefined || next === previous) return;
  // Keep separately assigned scanner labels; retire only the old primary code.
  if (next) {
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM item_barcodes WHERE location_id = $1 AND item_id = $2 AND code = $3`,
      [locationId, id, next],
    );
    if (!existing.rows[0]) await assignBarcode(id, { code: next }, client);
  }
  if (previous) {
    await client.query(
      `DELETE FROM item_barcodes WHERE location_id = $1 AND item_id = $2 AND code = $3`,
      [locationId, id, previous],
    );
  }
}

export async function patchProductItem(
  scope: ProductItemEditScope, id: string, patch: ItemMetaPatch, variants: ProductVariantPatch[] = [],
): Promise<{ error: "item_not_found" | "invalid_media_asset" | "unsupported_field" } | {
  item: Item | null; variants: (Item | null)[];
}> {
  return withTenantTransaction(scope.businessId, async (client) => {
    const item = await scopedItem(client, scope, id, true);
    if (!item) return { error: "item_not_found" } as const;
    if ((patch.isActive !== undefined && item.kind !== "variant_child") ||
      (variants.length > 0 && item.kind !== "variant_parent") ||
      (patch.barcode && item.kind === "variant_parent")) {
      return { error: "unsupported_field" } as const;
    }
    const children = [];
    for (const variant of [...variants].sort((a, b) => a.id.localeCompare(b.id))) {
      const child = await scopedItem(client, scope, variant.id, true);
      if (!child || child.kind !== "variant_child" || child.parentItemId !== item.id) {
        return { error: "item_not_found" } as const;
      }
      children.push({ child, variant });
    }
    const images = [patch.imageMediaId, ...children.map(({ variant }) => variant.imageMediaId)]
      .filter((image): image is string => Boolean(image));
    if (!(await ownsImages(client, scope.businessId, images))) return { error: "invalid_media_asset" } as const;

    await replacePrimaryBarcode(client, scope.locationId, id, item.barcode, patch.barcode);
    const updated = await updateItemMeta(id, patch, client);
    const updatedVariants = [];
    for (const { child, variant } of children) {
      const { id: childId, ...changes } = variant;
      await replacePrimaryBarcode(client, scope.locationId, childId, child.barcode, changes.barcode);
      updatedVariants.push(await updateItemMeta(childId, changes, client));
    }
    return { item: updated, variants: updatedVariants } as const;
  }, { locationId: scope.locationId });
}
