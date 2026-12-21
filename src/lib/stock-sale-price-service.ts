/**
 * Transactional shelf sale-price writer for stock-backed trades (wholesale,
 * tools_fittings, haberdashery, fashion_apparel, accessories, cosmetics).
 *
 * Acquires a row lock on `item_stock` inside `withTenantTransaction`, writes
 * `unit_price`, appends an immutable `product_price_history` row whenever the
 * price actually changes, and records an `item.price_changed` audit event in
 * the same transaction so concurrent edits cannot race on `oldPrice` or lose
 * price history.
 */
import { withTenantTransaction } from "./db";
import { setUnitPrice, type ItemStock } from "./accessories-service";
import { recordPriceHistory } from "./price-history";
import { recordItemEvent } from "./item-audit-service";

export interface SetStockSalePriceInput {
  businessId: string;
  locationId: string;
  itemId: string;
  unitPrice: number;
  actorId: string | null;
}

export async function setStockSalePriceWithHistory(
  input: SetStockSalePriceInput,
): Promise<{ stock: ItemStock; previousPrice: number | null; changed: boolean }> {
  const nextPrice = Number(input.unitPrice);
  return withTenantTransaction(
    input.businessId,
    async (client) => {
      const { rows: prevRows } = await client.query<{ unit_price: string | null }>(
        `SELECT unit_price::text AS unit_price
           FROM item_stock
          WHERE item_id = $1
          FOR UPDATE`,
        [input.itemId],
      );
      const previousPrice =
        prevRows[0]?.unit_price == null ? null : Number(prevRows[0].unit_price);
      const stock = await setUnitPrice(input.itemId, nextPrice, client);
      const changed = previousPrice !== nextPrice;
      if (changed) {
        await recordPriceHistory([
          {
            businessId: input.businessId,
            locationId: input.locationId,
            itemId: input.itemId,
            priceKind: "sale",
            oldPrice: previousPrice,
            newPrice: nextPrice,
            source: "manual",
            actorId: input.actorId,
          },
        ]);
      }
      await recordItemEvent(
        {
          businessId: input.businessId,
          locationId: input.locationId,
          itemId: input.itemId,
          eventType: "item.price_changed",
          payload: { oldPrice: previousPrice, unitPrice: nextPrice },
          createdBy: input.actorId,
        },
        client,
      );
      return { stock, previousPrice, changed };
    },
    { locationId: input.locationId, userId: input.actorId ?? undefined },
  );
}
