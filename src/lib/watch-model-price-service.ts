/**
 * Model-level sale price mutations for serial-tracked watch models.
 *
 * Writes `items.sale_price_rial` (Rial integer > 0) and appends one immutable
 * row into `product_price_history` inside the same tenant transaction so every
 * price change keeps its old -> new trail, actor, source, and Jalali timestamp.
 */
import { isPinnedToTransaction, query, withTenantTransaction } from "./db";
import { recordItemEvent } from "./item-audit-service";
import { recordPriceHistory, type PriceChangeSource } from "./price-history";

export interface SetWatchModelSalePriceInput {
  businessId: string;
  locationId: string;
  itemId: string;
  /** Positive integer Rial. */
  salePrice: number;
  actorId?: string | null;
  source?: PriceChangeSource;
  batchId?: string | null;
  reason?: string | null;
}

export interface SetWatchModelSalePriceResult {
  itemId: string;
  salePrice: number;
  previousPrice: number | null;
  changed: boolean;
}

export async function setWatchModelSalePrice(
  input: SetWatchModelSalePriceInput,
): Promise<SetWatchModelSalePriceResult> {
  if (!Number.isSafeInteger(input.salePrice) || input.salePrice <= 0) {
    throw new Error("قیمت فروش باید عدد صحیح و بیشتر از صفر باشد.");
  }

  const apply = async (): Promise<SetWatchModelSalePriceResult> => {
    const { rows } = await query<{ id: string; sale_price_rial: string | null }>(
      `SELECT id, sale_price_rial::text AS sale_price_rial
         FROM items
        WHERE id = $1 AND location_id = $2 AND tracking = 'serial'
        FOR UPDATE`,
      [input.itemId, input.locationId],
    );
    const row = rows[0];
    if (!row) {
      throw new Error("item_not_found");
    }

    const previousPrice = row.sale_price_rial == null ? null : Number(row.sale_price_rial);
    if (previousPrice === input.salePrice) {
      return {
        itemId: input.itemId,
        salePrice: input.salePrice,
        previousPrice,
        changed: false,
      };
    }

    await query(
      `UPDATE items
          SET sale_price_rial = $2,
              updated_at = clock_timestamp()
        WHERE id = $1`,
      [input.itemId, input.salePrice],
    );

    await recordPriceHistory([
      {
        businessId: input.businessId,
        locationId: input.locationId,
        itemId: input.itemId,
        priceKind: "sale",
        oldPrice: previousPrice,
        newPrice: input.salePrice,
        source: input.source ?? "manual",
        actorId: input.actorId ?? null,
        batchId: input.batchId ?? null,
        reason: input.reason ?? null,
      },
    ]);

    await recordItemEvent({
      businessId: input.businessId,
      locationId: input.locationId,
      itemId: input.itemId,
      eventType: "item.price_changed",
      payload: { oldPrice: previousPrice, newPrice: input.salePrice },
      createdBy: input.actorId ?? null,
    });

    return {
      itemId: input.itemId,
      salePrice: input.salePrice,
      previousPrice,
      changed: true,
    };
  };

  if (isPinnedToTransaction()) return apply();
  return withTenantTransaction(input.businessId, apply, {
    locationId: input.locationId,
    userId: input.actorId ?? null,
  });
}
