-- ============================================================================
-- 0347_period_end_adjustments.sql — GitHub #1321 / Linear ESH-158
-- Period-End Adjustments: Accruals, Prepayments & Deferred Revenue
--
-- A new period-end adjustment/recognition module: accrued expense, accrued
-- revenue, prepaid expense and deferred (unearned) revenue. It is a
-- *schedule and recognition* layer over the canonical double-entry engine —
-- every scheduled posting goes through `postJournalEntry()` and therefore
-- through the existing fiscal-period lock trigger, voucher numbering and
-- audit conventions. There is no second ledger and no new posting engine.
--
-- Three additive, tenant-scoped tables:
--
--   period_adjustment_schedules  the schedule master: which adjustment, for
--                                which party, against which GL accounts, the
--                                approved total, the Jalali-aligned schedule
--                                and the lifecycle status.
--   period_adjustment_occurrences one planned posting per fiscal period,
--                                computed deterministically at approval so
--                                the scheduled postings sum exactly to the
--                                approved total (rounding remainders are
--                                allocated deterministically, never lost).
--   period_adjustment_events     the audit trail of every transition
--                                (create, approve, pause, resume, amend,
--                                recognize, fail, settle, reverse, complete,
--                                cancel).
--
-- Idempotency: `period_adjustment_occurrences (business_id,
-- idempotency_key)` is unique and the key is deterministic
-- (`period_adjustment:<scheduleId>:<seq>`), so a retried recognition tick
-- creates zero duplicate journal entries — the same exactly-once contract
-- `recurring_journal_occurrences` already enforces for recurring vouchers.
--
-- Fiscal-period behaviour is *not* re-implemented here: locked periods reject
-- the posting at the `journal_entries` trigger (`fiscal_period_locked`), and
-- soft-closed periods accept a new entry only from an actor authorized for
-- close (`fiscal_actor_authorized_for_close`, migration 0216) — the schedule
-- recognition passes the acting user through `postJournalEntry.createdBy`, so
-- the existing permission policy decides, exactly as it does for every other
-- posting in the system.
--
-- Rollback: all three tables are additive and new; older code ignores them.
-- Safe rollback is `DROP TABLE IF EXISTS period_adjustment_events;
-- DROP TABLE IF EXISTS period_adjustment_occurrences;
-- DROP TABLE IF EXISTS period_adjustment_schedules;` — no existing table is
-- altered and no row of any pre-existing table is touched.
-- ============================================================================

CREATE TABLE IF NOT EXISTS period_adjustment_schedules (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id        uuid NOT NULL,
    adjustment_type    text NOT NULL CHECK (adjustment_type IN
                         ('accrued_expense', 'accrued_revenue', 'prepaid_expense', 'deferred_revenue')),
    name               text NOT NULL CHECK (char_length(name) > 0 AND char_length(name) <= 200),
    memo               text NOT NULL DEFAULT '' CHECK (char_length(memo) <= 500),
    party_id           uuid REFERENCES parties(id) ON DELETE SET NULL,
    -- GL accounts, resolved and validated against this business's chart at
    -- write time. Which pairs are mandatory is enforced per adjustment_type
    -- by the service (a schedule that posts an unbalanced or half-wired
    -- document is refused before it reaches this table); the columns are
    -- nullable so a later amendment that re-points one leg is expressible.
    expense_account_id     uuid REFERENCES accounts(id) ON DELETE RESTRICT,
    liability_account_id   uuid REFERENCES accounts(id) ON DELETE RESTRICT,
    asset_account_id       uuid REFERENCES accounts(id) ON DELETE RESTRICT,
    revenue_account_id     uuid REFERENCES accounts(id) ON DELETE RESTRICT,
    payment_account_id     uuid REFERENCES accounts(id) ON DELETE RESTRICT,
    -- The approved total, integer Rial. Recognition posts must sum exactly
    -- to this number; the deterministic remainder allocation in
    -- src/lib/period-adjustments.ts guarantees it.
    approved_total     bigint NOT NULL CHECK (approved_total BETWEEN 1 AND 9007199254740991),
    -- Schedule, aligned to the Jalali fiscal calendar. `frequency` is
    -- one_time / monthly / quarterly; monthly and quarterly step through
    -- Jalali months so a posting never drifts across fiscal periods.
    frequency          text NOT NULL CHECK (frequency IN ('one_time', 'monthly', 'quarterly')),
    start_date         date NOT NULL,
    end_date           date NULL,
    -- `one_time` schedules recognize the whole approved total on the start
    -- date. Recurring schedules recognize per fiscal period; the period
    -- boundaries come from the fiscal calendar, not from this row.
    status             text NOT NULL DEFAULT 'draft' CHECK (status IN
                         ('draft', 'active', 'paused', 'completed', 'cancelled')),
    current_version    integer NOT NULL DEFAULT 1,
    currency_code      text NOT NULL DEFAULT 'IRR' CHECK (currency_code = 'IRR'),
    initial_entry_id   uuid REFERENCES journal_entries(id) ON DELETE RESTRICT,
    next_date          date NULL,
    last_recognized_at timestamptz NULL,
    -- The posting approver, never implicitly the draft creator.
    owner_user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
    created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    -- Client-supplied creation idempotency key; unique per business so a
    -- retried create request returns the same schedule instead of a second.
    idempotency_key    text NOT NULL,
    FOREIGN KEY (location_id, business_id) REFERENCES locations(id, business_id) ON DELETE CASCADE,
    UNIQUE (business_id, location_id, id),
    UNIQUE (business_id, id),
    CONSTRAINT uq_period_adjustment_schedules_idempotency
        UNIQUE (business_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_period_adjustment_schedules_business
    ON period_adjustment_schedules (business_id, adjustment_type, status);
CREATE INDEX IF NOT EXISTS idx_period_adjustment_schedules_location
    ON period_adjustment_schedules (business_id, location_id);
CREATE INDEX IF NOT EXISTS idx_period_adjustment_schedules_party
    ON period_adjustment_schedules (business_id, party_id);

COMMENT ON TABLE period_adjustment_schedules IS
    'Period-end adjustment schedules (#1321 / ESH-158): accrued expense, accrued revenue, prepaid expense and deferred revenue, with their Jalali-aligned recognition plans';

CREATE TABLE IF NOT EXISTS period_adjustment_occurrences (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id        uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    schedule_id        uuid NOT NULL REFERENCES period_adjustment_schedules(id) ON DELETE CASCADE,
    schedule_version   integer NOT NULL,
    -- 1-based position of this planned posting within the schedule's plan.
    sequence           integer NOT NULL CHECK (sequence > 0),
    scheduled_date     date NOT NULL,
    -- The fiscal period this posting lands in, as the fiscal calendar
    -- labels it (e.g. "1404-01"). Denormalised so the register can group
    -- and filter without re-deriving the calendar on every read.
    fiscal_period_label text NOT NULL,
    is_partial         boolean NOT NULL DEFAULT false,
    memo               text NULL,
    location_id        uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    updated_at         timestamptz NOT NULL DEFAULT now(),
    amount             bigint NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    status             text NOT NULL DEFAULT 'pending' CHECK (status IN
                         ('pending', 'recognized', 'failed', 'skipped')),
    -- Populated once recognition has posted the journal entry through
    -- postJournalEntry(); the entry is the ledger record, this id is the link.
    entry_id           uuid REFERENCES journal_entries(id) ON DELETE RESTRICT,
    attempt_count      integer NOT NULL DEFAULT 0,
    last_error         text NULL CHECK (last_error IS NULL OR char_length(last_error) <= 500),
    recognized_at      timestamptz NULL,
    -- Set when a settlement or reversal has mirrored this posting's entry
    -- (an accrued expense settled against the later invoice, an accrued
    -- revenue linked to the invoice that supersedes it). The register's
    -- «recognized» column counts only un-settled postings, so a settled
    -- accrual does not keep inflating the recognized total.
    settled_at         timestamptz NULL,
    settlement_reference text NULL CHECK (settlement_reference IS NULL OR char_length(settlement_reference) <= 200),
    created_at         timestamptz NOT NULL DEFAULT now(),
    -- Deterministic per (schedule, sequence): a retried recognition tick
    -- computes the same key and the unique index makes the second attempt a
    -- no-op, so retries and duplicate requests create zero duplicate
    -- journals.
    idempotency_key    text NOT NULL,
    FOREIGN KEY (business_id, location_id, schedule_id)
        REFERENCES period_adjustment_schedules(business_id, location_id, id) ON DELETE CASCADE,
    UNIQUE (schedule_id, id),
    CONSTRAINT uq_period_adjustment_occurrences_idempotency
        UNIQUE (business_id, idempotency_key),
    CONSTRAINT uq_period_adjustment_occurrences_plan
        UNIQUE (schedule_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_period_adjustment_occurrences_schedule
    ON period_adjustment_occurrences (schedule_id, status, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_period_adjustment_occurrences_due
    ON period_adjustment_occurrences (business_id, status, scheduled_date);

COMMENT ON TABLE period_adjustment_occurrences IS
    'One planned period-end adjustment posting per fiscal period; recognition posts the real journal entry and links it here (#1321 / ESH-158)';

CREATE TABLE IF NOT EXISTS period_adjustment_events (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    business_id     uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    schedule_id     uuid NOT NULL,
    occurrence_id   uuid,
    action          text NOT NULL,
    actor_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
    detail          jsonb NULL CHECK (detail IS NULL OR jsonb_typeof(detail) = 'object'),
    created_at      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (business_id, schedule_id)
        REFERENCES period_adjustment_schedules(business_id, id) ON DELETE CASCADE,
    FOREIGN KEY (schedule_id, occurrence_id)
        REFERENCES period_adjustment_occurrences(schedule_id, id) ON DELETE SET NULL (occurrence_id)
);

CREATE INDEX IF NOT EXISTS idx_period_adjustment_events_schedule
    ON period_adjustment_events (business_id, schedule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_period_adjustment_events_occurrence
    ON period_adjustment_events (business_id, occurrence_id, created_at DESC);

COMMENT ON TABLE period_adjustment_events IS
    'Audit trail of every period-end adjustment transition (#1321 / ESH-158)';

-- ---------------------------------------------------------------------------
-- Tenant isolation: the same policy shape every tenant-scoped table uses.
-- ---------------------------------------------------------------------------
ALTER TABLE period_adjustment_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE period_adjustment_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON period_adjustment_schedules;
CREATE POLICY tenant_isolation ON period_adjustment_schedules FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

ALTER TABLE period_adjustment_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE period_adjustment_occurrences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON period_adjustment_occurrences;
CREATE POLICY tenant_isolation ON period_adjustment_occurrences FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

ALTER TABLE period_adjustment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE period_adjustment_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON period_adjustment_events;
CREATE POLICY tenant_isolation ON period_adjustment_events FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
