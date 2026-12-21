-- ============================================================================
-- 0345_items_sale_price_rial.sql — model-level shelf sale price (Rial) for
-- serial-tracked catalogue items (e.g. watch models).
--
-- Serial-tracked units store their individual cost basis on `item_serials.unit_cost`
-- rather than in `item_stock` (which belongs to quantity/batch-tracked goods).
-- Storing the model's shelf sale price directly on `items.sale_price_rial`
-- inherits the table's existing RLS (`ENABLE`/`FORCE ROW LEVEL SECURITY` +
-- `tenant_isolation`), avoids creating synthetic zero-quantity `item_stock`
-- rows, and lets both the watch manager and the shared price matrix write
-- append-only history into `product_price_history`.
--
-- Additive and nullable, so no backfill and no change to existing rows.
-- ============================================================================

ALTER TABLE items
    ADD COLUMN IF NOT EXISTS sale_price_rial bigint
    CHECK (sale_price_rial IS NULL OR sale_price_rial > 0);

COMMENT ON COLUMN items.sale_price_rial IS
    'Model-level shelf sale price in Rial for serial-tracked items (watch models) — immutable history in product_price_history';
