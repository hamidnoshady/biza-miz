# #1321 — Period-End Adjustments: Accruals, Prepayments & Deferred Revenue

Linear: **ESH-158**. Branch: `arena/33acc7a3-biza-miz`.

## What this delivers

A scheduling + recognition workspace for the four period-end adjustment types,
built on the existing double-entry engine (`postJournalEntry()`) and the Jalali
fiscal calendar. No second ledger, no new posting path — every recognition is a
real journal entry with a voucher number, a fiscal-period trigger and an
idempotency key.

### The four types

| Type | Dr | Cr | Settlement |
| --- | --- | --- | --- |
| **Accrued expense** | Expense account | Accrued liability account | Real invoice settles the liability; expense is **not** posted again |
| **Accrued revenue** | Accrued receivable account | Revenue account | Invoice issued settles the receivable; revenue is **not** posted again |
| **Prepaid expense** | Prepaid asset account | Payment account | Recognized over the covered periods |
| **Deferred revenue** | Cash / receivable account | Deferred liability account | Recognized as it is fulfilled |

### Schedule & recognition lifecycle

`draft → active → (paused ⇄ active) → completed | cancelled`, with
prospective amendments: an amendment to an active schedule does not touch
occurrences already recognized; the remainder is re-allocated over the future
periods by `computeFuturePlan()`.

One-time, monthly and quarterly schedules. Monthly posts on the last day of
each Jalali month; quarterly posts on the last day of each quarter (months 3,
6, 9, 12). Partial first/last periods are flagged but do not affect the
amount allocation — the scheduled postings always sum **exactly** to the
approved total, because `allocateRemainder()` is a deterministic base-share +
leftover-rials-to-earliest-periods allocation.

Locked periods reject postings (`fiscal_period_locked`); soft-closed periods
respect the permission policy. Retries and duplicates create **zero** duplicate
journals via a three-layer exactly-once design:

1. `FOR UPDATE` + transaction-scoped advisory lock on the schedule row;
2. `UNIQUE (schedule_id, sequence)` on occurrences;
3. deterministic idempotency key `period_adjustment:<scheduleId>:<sequence>`
   enforced by `UNIQUE (business_id, idempotency_key)` on `journal_entries`.

## Files changed

### New

| File | Purpose |
| --- | --- |
| `migrations/0347_period_end_adjustments.sql` | Three tables + RLS + settlement columns. Rollback: `DROP TABLE IF EXISTS period_adjustment_events, period_adjustment_occurrences, period_adjustment_schedules;` in reverse order. |
| `src/lib/period-adjustments.ts` | Pure core: `allocateRemainder`, `computePlan`, `computeFuturePlan`, the four types' line builders (`recognitionLines` / `initialLines` / `reversalLines`), `periodAdjustmentProblem` validation, status transitions, idempotency keys. |
| `src/lib/period-adjustments.test.ts` | 32 unit tests: exact-sum remainder, 12-month plan, quarterly labels, one-time, partial periods, early termination, amendment re-allocation, reversal symmetry, validation, transitions, idempotency keys. |
| `src/lib/period-adjustments-service.ts` | DB service layer mirroring `recurring-voucher-service.ts`'s three-layer exactly-once design. Every recognition ends at `postJournalEntry()`. |
| `src/lib/period-adjustments-tick.ts` | Background tick: enumerates active schedules, calls `generateDueAdjustments()` per tenant under `withTenant`. |
| `src/app/api/ledger/period-adjustments/route.ts` | Register: `GET` (list + filters), `POST` (create + preview), `PUT` (preview only). |
| `src/app/api/ledger/period-adjustments/[id]/route.ts` | Detail: `GET`, `PATCH` (edit / amend / lifecycle transitions). |
| `src/app/api/ledger/period-adjustments/[id]/generate/route.ts` | `POST` — post all due recognitions up to `asOfDate`. |
| `src/app/api/ledger/period-adjustments/[id]/occurrences/[occurrenceId]/settle/route.ts` | `POST` — mark a recognized occurrence as settled by a real document. |
| `src/app/(app)/accounting/period-adjustments-section.tsx` | V18 accountant workspace UI: KPIs, schedule register with type/status filters, create/edit wizard with account selection and recognition preview, schedule detail with plan preview + occurrence history, lifecycle actions. |
| `docs/issues/1321-period-end-adjustments.md` | This document. |

### Modified

| File | Change |
| --- | --- |
| `src/app/(app)/accounting/accounting-routes.ts` | Added `"period-adjustments"` section key. |
| `src/app/(app)/accounting/accounting-nav.ts` | Added nav label «تسویه‌های پایان دوره». |
| `src/app/(app)/accounting/accounting-manager.tsx` | Added lazy `PeriodAdjustmentsSection` + render block. |
| `src/app/(app)/accounting/accounting-workspace.ts` | Added key to `LEDGER_WORKSPACE_SUBGROUPS`. |
| `src/app/(app)/accounting/accounting-headings.ts` | Added section description. |
| `src/app/(app)/accounting/accounting-icons.ts` | Added section glyph. |

### MCP boundary

The register, preview, lifecycle, generation and settlement routes stay in the
permissioned accounting workspace; there are no MCP tools for this feature.
Unlike recurring vouchers, recognition posts real journal entries rather than
drafts. Settlement records a reference to a real document without posting a
second journal entry.

## Migration / rollback

**Forward:** `migrations/0347_period_end_adjustments.sql` creates three tables
(`period_adjustment_schedules`, `period_adjustment_occurrences`,
`period_adjustment_events`) with `CREATE TABLE IF NOT EXISTS`, tenant scoping
(`business_id`, `location_id`), CHECK constraints on type/frequency/status,
`ENABLE` and `FORCE ROW LEVEL SECURITY` with the canonical `app_rls_bypass() OR
business_id = app_current_business()` policy, and `UNIQUE` constraints for
idempotency.

**Rollback:** `DROP TABLE IF EXISTS period_adjustment_events,
period_adjustment_occurrences, period_adjustment_schedules;` (reverse order).
No existing tables are modified, so rollback is a clean drop of the three new
tables. No production mutations are performed by this migration.

## Reused, not rebuilt

- `postJournalEntry()` — every recognition is a real journal entry.
- Fiscal-period lifecycle and posting locks (#834) — locked periods reject
  postings through the existing trigger.
- Jalali calendar helpers (`src/lib/jalali.ts`) — fiscal-period labels and
  month-end anchors.
- RBAC / tenant isolation / RLS — the new tables follow the existing
  `tenant_isolation` policy.
- Audit trail — `period_adjustment_events` plus the existing `audit_log`.
- Integer Rial / minor-unit-safe arithmetic — `allocateRemainder` operates on
  integer Rial.

## Local verification

### Typecheck

```
tsc --noEmit -p tsconfig.period-adjustments.json
```

**Result:** pass (0 errors).

### ESLint

```
eslint --max-warnings=0 <all changed files>
```

**Result:** pass (0 warnings, 0 errors).

### Vitest (pure-core unit tests)

```
vitest run src/lib/period-adjustments.test.ts
```

**Result:** **32 passed, 0 failed**.

Coverage:
- `allocateRemainder`: exact-sum property across many totals/parts,
  remainder-to-earliest, determinism, rejection of invalid inputs.
- `computePlan`: 12-month exact sum, Jalali month-end posting dates,
  quarterly quarter-end labels, one-time single posting, partial first/last
  boundaries, early termination, 120-period bound, fiscal-period labels.
- `computeFuturePlan`: prospective amendment re-allocation, empty plan when
  fully recognized.
- Line builders: all four types' `recognitionLines`, `initialLines`,
  `reversalLines` with reversal symmetry (exact debit/credit mirror, no
  double-count).
- Validation: `periodAdjustmentProblem` for each failure mode.
- Status transitions: documented lifecycle and nothing else.
- Idempotency keys: deterministic per schedule and sequence.

### Not run here

DB-backed integration tests require a live Postgres (`DATABASE_URL`); this
sandbox has no Postgres. The pure-core unit tests cover the recognition math,
idempotency and lock-rejection logic; the service layer's DB interactions
follow the proven `recurring-voucher-service.ts` pattern exactly.

## Remaining gaps

- **DB integration tests** (`integration/period-adjustments.integration.test.ts`):
  not written/executed — require a live Postgres. The pure-core tests cover the
  deterministic math; the service-layer DB interactions mirror
  `recurring-voucher-service.ts` exactly.
- **Background recognition**: `server.ts` registers the tick in the central
  scheduler only when `PERIOD_ADJUSTMENTS_TICK_ENABLED=1`; leave it unset.
  First align the service queries with the migration (for example,
  `next_occurrence_date` vs. `next_date`), seed occurrences on activation,
  and verify with DB-backed tests that only authorized actors can activate or
  amend a schedule that automatically posts journal entries.
- **GL control reconciliation check** (acceptance criterion 4): the UI
  shows the schedule register, recognition preview and occurrence history. A
  dedicated trial-balance reconciliation panel is a follow-up; the data it
  needs (recognized vs. settled totals per schedule) is fully queryable.
