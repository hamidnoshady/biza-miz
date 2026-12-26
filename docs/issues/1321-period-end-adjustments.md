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

`draft → active → (paused ⇄ active) → completed | cancelled`. Saving a draft
has no ledger effect. Activation seeds the plan in one transaction. For a
prepayment or deferred receipt it also posts and links the initial journal in
that same transaction. Activating twice or pausing and resuming does not
seed another plan or post another initial journal.

Draft edits use `edit`; a paused or active schedule uses `amend`. Amendments
leave recognized dates, amounts and journals untouched, re-allocate only the
remaining total via `computeFuturePlan()`, and reject changes that leave no
valid future period or alter the posted initial journal. Cancellation skips
the unposted slots; it does not reverse posted entries or close an outstanding
prepayment balance. Completion requires no pending or failed slots. These
transitions and posting attempts are recorded in the event trail.

One-time, monthly and quarterly schedules. Monthly posts on the last day of
each Jalali month; quarterly posts on the last day of each quarter (months 3,
6, 9, 12). Partial first/last periods are flagged but do not affect the
amount allocation — the scheduled postings always sum **exactly** to the
approved total, because `allocateRemainder()` is a deterministic base-share +
leftover-rials-to-earliest-periods allocation.

The canonical fiscal trigger rejects locked and unauthorized soft-closed
postings. A rejected recognition is held with its error and the next automatic
run does not pass it; a posting-authorized actor can retry after resolving the
period. The journal, occurrence link and audit event commit together under a
`FOR UPDATE` schedule lock. `UNIQUE (schedule_id, sequence)` prevents duplicate
plan rows, and the ledger's unique idempotency key
`period_adjustment:<scheduleId>:<sequence>` prevents duplicate journals.

### Posting authorization and branch scope

- `ledger.view`: register and detail, restricted to the member's allowed branches.
- `ledger.propose`: create/edit drafts, pause, cancel, complete a drained plan,
  or record a settlement reference without touching the ledger.
- `ledger.post`: activate, resume, amend future postings, generate or retry.
  The service checks the current tenant membership and the schedule's branch
  as well as the route guard. The original draft author is not the posting actor.
- The default-off tick (`PERIOD_ADJUSTMENTS_TICK_ENABLED=1` opts in) runs under
  each schedule's most recent activation/resume approver. It rechecks active
  membership, posting permission and branch scope, pauses if that authority
  has been revoked, and cannot use a fiscal-close grant.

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
- Exact Rial arithmetic. The database uses `bigint`, bounded to the ledger's
  existing safe integer Rial interface. Allocation and amendment totals use
  integer arithmetic; dates and timestamps cross the repository boundary as text.
- Settlement records the posted invoice/payment reference only. The original
  document workflow must clear the accrual control account, or use the existing
  journal reversal workflow if the document posts ordinary expense/revenue.
  This endpoint cannot create another expense or revenue journal.

## Verification

- Arithmetic, lifecycle and reversal line symmetry: `src/lib/period-adjustments.test.ts`.
- API permission dispatch: `src/app/api/ledger/period-adjustments/route-authorization.test.ts`.
- Real database: `npm run test:db -- integration/period-adjustments.integration.test.ts`.
  This covers the four adjustments, concurrent recognition, exact remaining
  amount, fiscal locks and retry, settlement reference replay, and branch and
  tenant boundaries using the restricted application role.

## Remaining gaps

- The dedicated trial-balance reconciliation panel is a follow-up; the workspace
  currently shows the schedule register, plan and occurrence history.
- External invoice allocation and journal reversal are separate workflows. The
  settlement endpoint does not itself reconcile or post the real document.
