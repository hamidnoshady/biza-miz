# Multicurrency review and posting (#1507)

Open `/accounting/multicurrency?fx=revaluation`. Other `fx` values are `settings`, `documents`, `settlement`, and `reports`. Changing currency or cutoff cancels the existing review. Inspect the rate, totals and account differences before confirming. A changed valuation or an expired review requires a fresh preview. A retry of the same review uses its original key.

## API change (no database migration)

GET `/api/ledger/multicurrency/revaluations/preview?currency=USD&asOf=2026-03-02` returns a server-signed `reviewVersion` and `expiresAt` (Unix milliseconds, five minutes). POST `/api/ledger/multicurrency/revaluations` requires both fields, the reviewed `currencyCode` and `asOf`, and a stable `idempotencyKey` (a nonblank string up to 128 characters). Omit `rateId`: preview and posting resolve the rate in force at the cutoff. The service rejects unreviewed calls and pinned-rate overrides independently of the HTTP route.

Preview, history and posting require unrestricted business-wide location access as well as the existing ledger view/post capabilities. Revaluation covers all branches and unassigned balances, so a selected branch or a grant for particular branches is not enough. AI and MCP clients cannot preview or post revaluations; use the accounting screen to review and confirm. Other multicurrency operations remain available subject to their own permissions.

The signature binds the business, actor, cutoff, currency settings, rate, rounding policy, expiry and effective accounting outcomes. Malformed reviews, expired reviews, and changed snapshots return 409 `stale_revaluation_preview` without a journal. Previously issued unsigned previews must be refreshed. The server signing secret must be consistent across app replicas.

Posting takes a business advisory lock and recomputes under serializable isolation before writing. A review is consumed once even if it produced no journal. While the review is fresh, the same key and payload return the original result, including after a write conflict; a reused key with a different payload returns 409 `idempotency_payload_mismatch`. If a conflict has no matching result, request a fresh preview rather than automatically posting again. No schema migration or change to FX arithmetic is required.

## Acceptance checks

Change date or currency during a slow preview and ensure the old response cannot enable posting. Change a balance or rate after review and verify rejection without a new journal. At the expiry boundary, an unused valid review must fail. Submit the same review concurrently with matching and distinct keys, and verify there is at most one run and one journal. Try reusing the same key with a different signed review. Verify that restricted members cannot view runs or preview/post them. Test all five tabs at mobile and desktop widths with keyboard, light/dark mode and view-only access. Verify export data (including spreadsheet-safe text) and settlement retry separately.
