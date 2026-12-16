-- ============================================================================
-- 0343_order_change_approvals.sql — POS #1461 / ESH-250
--
-- The real manager-approval request queue for controlled order changes made
-- after the kitchen has started (item quantity/change/void) and for the other
-- controlled open-order actions (whole-order void, discount over the cashier
-- limit). A blocked non-manager staff member records the intended change here
-- instead of receiving a dead-end 403; a manager (owner/admin/manager, never
-- the requester) approves or rejects it. Approval applies the stored change in
-- the same transaction and stamps `applied_at`.
--
-- Status lifecycle:
--   pending -> approved (applied_at set; single use, never replayed)
--   pending -> rejected | cancelled | expired
--
-- Rollback: additive table; older code ignores it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS order_change_approvals (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id        uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    order_id           uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    order_item_id      uuid REFERENCES order_items(id) ON DELETE SET NULL,
    action             text NOT NULL CHECK (action IN ('discount', 'order_void', 'item_quantity', 'item_change', 'item_void')),
    payload            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
    baseline           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(baseline) = 'object'),
    fingerprint        text NOT NULL CHECK (char_length(fingerprint) > 0),
    reason             text NULL CHECK (reason IS NULL OR char_length(reason) <= 500),
    status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
    requested_by       uuid REFERENCES users(id) ON DELETE SET NULL,
    decided_by         uuid REFERENCES users(id) ON DELETE SET NULL,
    decided_at         timestamptz NULL,
    decision_note      text NULL CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
    applied_at         timestamptz NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    CHECK (status = 'pending' OR decided_at IS NOT NULL),
    CHECK (status <> 'approved' OR applied_at IS NOT NULL),
    -- A request can never be approved by its own requester, even by a later
    -- UPDATE that bypasses the service layer.
    CHECK (status <> 'approved' OR decided_by IS NULL OR requested_by IS NULL OR decided_by <> requested_by)
);

-- A pending branch queue reads newest first; decisions look rows up by id.
CREATE INDEX IF NOT EXISTS idx_order_change_approvals_branch_queue
    ON order_change_approvals (business_id, location_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_change_approvals_order
    ON order_change_approvals (order_id, status, created_at DESC);

-- One live pending request per requester/action/target/change. Re-submitting
-- the same intended change returns the existing request instead of queueing a
-- second copy; a concurrent duplicate insert loses on this index.
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_change_approvals_pending_request
    ON order_change_approvals (
        business_id,
        order_id,
        action,
        COALESCE(order_item_id, '00000000-0000-0000-0000-000000000000'::uuid),
        requested_by,
        fingerprint
    )
    WHERE status = 'pending';

ALTER TABLE order_change_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_change_approvals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON order_change_approvals;
CREATE POLICY tenant_isolation ON order_change_approvals FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
