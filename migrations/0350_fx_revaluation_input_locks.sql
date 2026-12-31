-- GH #1507 — make FX revaluation freshness checks safe under concurrency
-- without database-wide table locks.
--
-- runFxRevaluation recomputes the signed review from ledger, rate, account and
-- currency settings and refuses to post when the preview changed (409
-- stale_revaluation_preview). That guarantee needs to order the recomputation
-- against default-isolation writers, otherwise a writer can commit between the
-- snapshot and the revaluation commit. A table SHARE lock would order them but
-- is database-wide: it blocks every tenant's accounting writes and lets two
-- concurrent revaluations deadlock on the inserts that follow.
--
-- Instead, writers of the inputs a revaluation reads take a SHARED
-- transaction-scoped advisory lock on the affected business's key; a
-- revaluation takes the same key EXCLUSIVELY before recomputing (under its 2s
-- lock_timeout). Shared locks do not block each other, so ordinary writers in
-- the same business keep running concurrently, while an in-flight writer
-- (whose shared lock lasts until commit) makes the revaluation wait and then
-- see the committed change. Writers in other tenants use other keys and are
-- never blocked by one business's revaluation.
--
-- Global currency settings (currencies.precision / is_active) affect every
-- business; changes there take a global key exclusively and a revaluation
-- holds it shared while it reads them, so currency-setting writes never block
-- or are blocked by other revaluations.
--
-- Inputs covered: journal_entries, journal_lines, exchange_rates,
-- exchange_rate_voids, accounts, business_currencies, businesses.base_currency_code
-- and currencies. The functions only take locks; they never read or change
-- caller data.

CREATE OR REPLACE FUNCTION lock_fx_revaluation_input() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_business_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'businesses' THEN
    v_business_id := COALESCE(NEW.id, OLD.id);
  ELSIF TG_TABLE_NAME = 'journal_lines' THEN
    -- journal_lines carries no business_id; its entry is in the same tenant
    -- and is normally inserted in the same transaction (which already holds
    -- the shared key through the journal_entries trigger above).
    SELECT business_id INTO v_business_id
      FROM journal_entries
     WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);
  ELSE
    v_business_id := COALESCE(NEW.business_id, OLD.business_id);
  END IF;
  IF v_business_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock_shared(
      hashtextextended('fx-revaluation:inputs:' || v_business_id::text, 0)
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION lock_fx_revaluation_currency_config() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('fx-revaluation:currency-config', 0));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_journal_entries ON journal_entries;
CREATE TRIGGER trg_fx_revaluation_input_journal_entries
  AFTER INSERT OR UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_journal_lines ON journal_lines;
CREATE TRIGGER trg_fx_revaluation_input_journal_lines
  AFTER INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_exchange_rates ON exchange_rates;
CREATE TRIGGER trg_fx_revaluation_input_exchange_rates
  AFTER INSERT OR UPDATE OR DELETE ON exchange_rates
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_exchange_rate_voids ON exchange_rate_voids;
CREATE TRIGGER trg_fx_revaluation_input_exchange_rate_voids
  AFTER INSERT OR UPDATE OR DELETE ON exchange_rate_voids
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_accounts ON accounts;
CREATE TRIGGER trg_fx_revaluation_input_accounts
  AFTER INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_business_currencies ON business_currencies;
CREATE TRIGGER trg_fx_revaluation_input_business_currencies
  AFTER INSERT OR UPDATE OR DELETE ON business_currencies
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_businesses ON businesses;
CREATE TRIGGER trg_fx_revaluation_input_businesses
  AFTER UPDATE OF base_currency_code ON businesses
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_input();

DROP TRIGGER IF EXISTS trg_fx_revaluation_input_currencies ON currencies;
CREATE TRIGGER trg_fx_revaluation_input_currencies
  AFTER INSERT OR UPDATE OR DELETE ON currencies
  FOR EACH ROW EXECUTE FUNCTION lock_fx_revaluation_currency_config();
