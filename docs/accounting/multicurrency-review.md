# Multicurrency review and posting (#1507)

Open `/accounting/multicurrency?fx=revaluation`. Other `fx` values are `settings`, `documents`, `settlement`, and `reports`. Changing currency or cutoff cancels the existing review. Inspect the rate, totals and account differences before confirming. A changed valuation or an expired review requires a fresh preview. A retry of the same review uses its original key.

## API change (no database migration)

GET `/api/ledger/multicurrency/revaluations/preview?currency=USD&asOf=2026-03-02` now returns `reviewVersion` and `expiresAt` (Unix milliseconds, five minutes). POST `/api/ledger/multicurrency/revaluations` requires both fields, the reviewed `currencyCode` and `asOf`, and a stable `idempotencyKey`. Omit `rateId`: the service resolves the current cutoff rate, not a pinned historical override. Update other clients before rollout. Old unreviewed HTTP requests fail closed.

After resolving retries, the transaction compares the tenant, selection, precision, rate row and value, expiry and sorted effective accounting outcomes against the reviewed fingerprint. Mismatches return 409 `stale_revaluation_preview` before writing. The fingerprint compares data, not user identity or authorization. Existing view/post checks remain mandatory. This does not add ledger-wide locking or change FX math.

## Acceptance checks

Change date or currency during a slow preview and ensure the old response cannot enable posting. Change a balance or rate after review and verify rejection without a new journal. Retry the original successful request and verify the same entry. Test all five tabs at mobile and desktop widths with keyboard, light/dark mode and view-only access. Verify exports and settlement retry separately.
