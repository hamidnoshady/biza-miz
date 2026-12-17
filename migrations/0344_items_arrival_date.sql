-- ============================================================================
-- 0344_items_arrival_date.sql — optional «تاریخ ورود به انبار» on a product.
--
-- The add-product form's «سفارش» step records the date the product arrived at
-- the warehouse. Stored as a calendar date (Gregorian, like every stored
-- date); the UI converts to and from Shamsi. Null means no date was supplied —
-- the product's own created_at stays the registration instant.
--
-- Additive and nullable, so no backfill and no change to existing rows.
-- ============================================================================

ALTER TABLE items
    ADD COLUMN IF NOT EXISTS arrival_date date;
