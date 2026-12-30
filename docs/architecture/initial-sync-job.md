# Durable initial sync job (#1115 P0)

`initial_sync_job` is the single finite, measurable first-run pairing job. It
reuses the existing pairing code/session/snapshot contract instead of adding a
second credential system:

- `migrations/0347_initial_sync_jobs.sql` adds `initial_sync_jobs` (one row per
  pairing session; nullable `business_id` for pre-business desktop staging) and
  `initial_sync_job_chunks` (distinct accepted chunk indices; bytes retained on
  the desktop, `data NULL` on the cloud as a delivery receipt).
- `src/lib/initial-sync-job.ts` is the pure model: canonical snapshot bytes,
  deterministic chunk manifest (size, SHA-256, per-chunk offset/length/hash),
  strict manifest validation, idempotent chunk acceptance (duplicate vs
  conflict), missing-index resume planning, assembly checksum verification,
  measured stages, blocker-aware progress and final verification.
- `src/lib/pairing-initial-sync.ts` + `POST /api/pairing/initial-sync` are the
  cloud protocol (`start|status|chunk|cancel`). Authorization is the existing
  pairing code + installation id; chunks are delivered one at a time and
  recorded by distinct index.
- `src/lib/initial-sync-local.ts` persists each accepted chunk locally before
  applying anything, resumes from missing indices after a crash, retries a
  failed download from clean staging, cancels in-flight downloads, applies the
  assembled snapshot through the existing single transaction, and detects a
  committed-but-unupdated apply idempotently.
- `POST /api/setup/pair` tries the chunked protocol first and keeps the legacy
  whole-snapshot redeem path as fallback for older clouds.

## Honest progress

Stages carry measured unit totals (`bytes`, `rows`, `checks`) or `total: null`
when indeterminate. Unmeasured incomplete stages are reported in
`indeterminateStages` and never receive a fabricated weight. Total progress is
capped at **99%** until all stages are complete, the job is `verified`, and the
blocker list is empty. Only then is `fullySynced: true` and progress 100%.

Finalization derives `CoverageEvidence` from measured local state (identity
credential sync health, completed push/pull, zero outbox/deferred/dead-letter/
conflict counters, day-digest drift, Cloud acknowledgement) and delegates
required-domain blockers to `fullySyncedBlockers()`. Required classes with
`verifier: "none"` therefore keep the job honestly blocked at <=99% until real
verifiers exist.

## Not changed / still gated

No UI/UX controls are added here; Send/Receive/Both controls still await UX
approval. Windows Hybrid E2E proof (DPAPI/IAM/onboarding/upgrade) still requires
a Windows host; local Linux tests are not a substitute.
