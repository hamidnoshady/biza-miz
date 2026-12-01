-- ============================================================================
-- 0338_legacy_pos_migration.sql — the fields a real legacy POS export carries.
--
-- A migration from a real system is not a tidy CSV: the item sheet has a
-- group/subgroup instead of a SKU, a stock column whose grand-total row is a
-- sentinel, and a cost that is denominated in Toman with a fraction; the
-- customer sheet carries an opening balance, a credit limit and the last
-- payment/receipt as separate facts; the invoice sheet is one flat line per
-- row with the invoice number, date and status repeated on every line.
--
-- Three tables gain the columns those facts need:
--
--   * `parties` gets `legacy_code` — the source system's party number, which is
--     the first duplicate key of a migration. It lives in a column rather than
--     in `general_info` so the lookup is indexed; the index is deliberately not
--     unique, because the real export repeats one code for two people.
--   * `inventory_items` gets the catalogue facts the current row shape had
--     nowhere to put: the source code, the two group levels, the sale/last
--     prices and the discount. They are physical columns because the stock
--     valuation query sums them and a JSONB key would make that query a scan.
--   * `orders`/`order_items` get the legacy invoice identity and the exact
--     line evidence. `client_request_id` is already unique per branch, but the
--     natural key (number, date, status) is what an operator recognises, and a
--     unique index on it is what makes a second import of the same file a
--     no-op rather than a duplicate history.
--
-- Everything is additive. No existing column changes type, no existing row is
-- rewritten, and no new table needs an RLS policy.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Parties — the source system's party number
-- ---------------------------------------------------------------------------
ALTER TABLE parties ADD COLUMN IF NOT EXISTS legacy_code text
    CHECK (legacy_code IS NULL OR char_length(trim(legacy_code)) BETWEEN 1 AND 64);

-- The source's party numbers are a lookup key, not a database-enforced unique
-- identity: the real export contains one code twice (two different people),
-- and a unique index would refuse the second real customer. The engine still
-- tries the code first, then phone+name, then name — it simply does not let a
-- duplicate code become a failed import.
CREATE INDEX IF NOT EXISTS idx_parties_legacy_code_lookup
    ON parties (business_id, legacy_code)
    WHERE legacy_code IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Inventory items — the legacy catalogue's own facts
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS legacy_code text,
    ADD COLUMN IF NOT EXISTS legacy_identity text,
    ADD COLUMN IF NOT EXISTS group_name text,
    ADD COLUMN IF NOT EXISTS subgroup_name text,
    -- Sale and last-purchase prices are integer Rial, like every other money
    -- column on this platform; the Toman conversion happens at the import
    -- boundary, never here.
    ADD COLUMN IF NOT EXISTS sale_price_rial bigint
        CHECK (sale_price_rial IS NULL OR sale_price_rial >= 0),
    ADD COLUMN IF NOT EXISTS last_cost_rial bigint
        CHECK (last_cost_rial IS NULL OR last_cost_rial >= 0),
    ADD COLUMN IF NOT EXISTS discount_percent numeric(6, 3)
        CHECK (discount_percent IS NULL OR (discount_percent >= 0 AND discount_percent <= 100));

-- The deterministic key derived from name + subgroup + sale price + cost when
-- the file has no SKU. A second import of the same file finds the same item
-- instead of creating a twin; a genuinely different price is a different key,
-- which is the same rule the duplicate review already applies.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_items_legacy_identity
    ON inventory_items (location_id, legacy_identity)
    WHERE legacy_identity IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_items_legacy_code
    ON inventory_items (location_id, legacy_code)
    WHERE legacy_code IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Orders — the legacy invoice's natural identity and line evidence
-- ---------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS legacy_invoice_number text,
    ADD COLUMN IF NOT EXISTS legacy_invoice_date date,
    ADD COLUMN IF NOT EXISTS legacy_invoice_status text;

-- The natural key. Two invoices may legitimately share a number across dates
-- (the source reused a number) and the status is part of the document's
-- identity in that export, so all three participate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_legacy_invoice
    ON orders (location_id, legacy_invoice_number, legacy_invoice_date, legacy_invoice_status)
    WHERE legacy_invoice_number IS NOT NULL;

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS legacy_snapshot jsonb;

COMMENT ON COLUMN parties.legacy_code IS
    'The source system''s party number, indexed per business; the first duplicate key of a legacy migration.';
COMMENT ON COLUMN inventory_items.legacy_identity IS
    'Deterministic key (name + subgroup + sale price + cost) used when the source file has no SKU.';
COMMENT ON COLUMN orders.legacy_invoice_number IS
    'The invoice number as the source system printed it. With date and status it is the idempotency key of a flat invoice import.';
COMMENT ON COLUMN order_items.legacy_snapshot IS
    'The exact quantity/unit price/line total as the source file stated it, for a line whose integer quantity/unit price columns cannot represent the fraction.';
