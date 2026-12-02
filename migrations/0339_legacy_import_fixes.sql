-- ============================================================================
-- 0339_legacy_import_fixes.sql — follow-up fixes for the legacy POS import.
--
-- The first migration (0338) added the legacy columns. This one fixes the two
-- defects a real migration exposed:
--
--   * `inventory_items` is written with `updated_at = now()` by the import
--     adapter, but the table never had the column.
--   * a flat invoice's status is repeated on every line and the source mixes
--     Arabic yeh/kaf with Persian forms. The natural key must use one spelling
--     or the same invoice is imported twice. The raw source spelling is kept in
--     its own column for display and audit.
-- ============================================================================

ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS legacy_invoice_status_source text;

-- Rebuild the natural-key index while the old rows are normalized. The old
-- index is dropped first so the update cannot trip over two spellings of the
-- same invoice during the migration itself.
DROP INDEX IF EXISTS uq_orders_legacy_invoice;

UPDATE orders
   SET legacy_invoice_status_source = legacy_invoice_status
 WHERE legacy_invoice_status IS NOT NULL
   AND legacy_invoice_status_source IS NULL;

-- Same normalization as `legacyPartyName` / `legacyInvoiceStatusKey`:
-- Arabic yeh/kaf and the Kurdish/Persian heh forms become Persian, bidi marks
-- and zero-width joiners become spaces, and whitespace is collapsed.
UPDATE orders
   SET legacy_invoice_status = regexp_replace(
         btrim(
           translate(
             legacy_invoice_status,
             'يكەہۀ' || chr(8204) || chr(8205) || chr(8206) || chr(8207),
             'یکههه' || repeat(' ', 4)
           )
         ),
         '\s+', ' ', 'g'
       )
 WHERE legacy_invoice_status IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_legacy_invoice
    ON orders (location_id, legacy_invoice_number, legacy_invoice_date, legacy_invoice_status)
    WHERE legacy_invoice_number IS NOT NULL;

COMMENT ON COLUMN orders.legacy_invoice_status IS
    'Normalized settlement/status spelling used in the import natural key; the raw source spelling is legacy_invoice_status_source.';
COMMENT ON COLUMN orders.legacy_invoice_status_source IS
    'The invoice status exactly as the source file wrote it.';
COMMENT ON COLUMN inventory_items.updated_at IS
    'Row update timestamp; the legacy catalogue import updates an existing item when the same identity is uploaded again.';
