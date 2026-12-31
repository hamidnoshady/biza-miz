# Site-to-cloud synchronization

The Windows desktop deployment is an offline-capable site server for the full
Bizamiz (Accounting, CRM, Growth/Marketing, Website Management, POS and
supporting modules). It runs the application and PostgreSQL locally and can
exchange explicitly supported domain events with a hosted deployment.

This is **not full-database replication**. The current event catalog is listed
under [Supported event scope](#supported-event-scope).

## Cloud-primary split (Phase 45)

The cloud is the system of record; a paired desktop is the till. On a Hybrid
desktop only the till screens render locally — selling (`/accounting/pos`,
`/accounting/orders`, `/accounting/waiter`), floor & kitchen
(`/accounting/floor`, `/accounting/kitchen`, `/accounting/reservations`,
`/accounting/delivery`), shifts, and this computer's own settings (cloud sync,
devices, desktop, printers, backup, logs). The list is `src/lib/site-routes.ts`.
The desktop's home is the member's till screen (`siteHomeFor`: kitchen →
`/accounting/kitchen`, waiter → `/accounting/waiter`, everyone else →
`/accounting/pos`), falling back to `/accounting/pos` and then
`/accounting/orders` when the role's screen is not available to that member (a
waiter without reservations, a trade without the kitchen module); with none
openable it explains rather than redirecting — except a member who can use the
assistant, whose home is the cloud's assistant (Phase 46). Every other screen
renders the cloud inside the till window, under the desktop's full menu
(`CloudPane`, a `<webview>` hardened by `electron/cloud-pane.js`: no preload, no
Node, sandboxed, `persist:cloud` partition, navigation and redirects locked to
the origin it was attached with — a redirect anywhere else, a renamed business
subdomain included, goes to the system browser). The cloud recognises the pane
by a user-agent token and draws that page without its own sidebar
(`src/lib/cloud-embed.ts`). Billing and subscription (`/settings/billing`,
`/settings/subscription`) open in the system browser instead, because the
payment gateway returns to a page that needs the browser's own session.
Offline, the pane says the section needs the Internet and reopens by itself
once the connection returns, and the desktop toasts the change both ways. The
cloud itself is unchanged and standalone.

A paired desktop acknowledges a pulled cloud event whose domain it has no
screen for — stock, transfers and ledger reversals (`siteSkipsPulledEvent`) —
as an applied no-op, instead of deferring it forever on master data it never
receives (a cloud purchase names a supplier the desktop does not have).

«ورود با حساب ابری» (Phase 46) signs a member in on the desktop through the
cloud: the desktop opens `/desktop-login` in the system browser, the cloud
mints a two-minute single-use code for that one paired install and hands the
browser back through `businesssuite://cloud-login`, and the desktop redeems it
with its own bearer credential (`POST /api/server-sync/desktop-login`) after
checking the `state` cookie it set when the button was pressed. The answer
also carries a session code the cloud pane redeems once on the business's
origin (`GET /api/auth/desktop-session`), so one sign-in covers both.

Each tick, at most once per sync interval (30 s) however often a wake-up runs
it — after master data and **before** push/pull, so the bills pulled in
the same tick land on the cloud's business day — the desktop also reads
`GET /api/server-sync/site-profile` (bearer, the credential names the branch):
the branch row (name, address, phone, timezone, business-day start, active),
the effective feature switches and app availability, and the business settings
the till sells offline with — `tax.config` (VAT default), `pricing.config`
(margin/overhead policy), `orders.controls` (discount/void limits) and
`printing.behavior`. Print behavior travels as two scopes, `printDefaults`
(the business row) and `printBranch` (this branch's override), because the
cloud's print screen edits either and the till's screen must show the same
inheritance; a policy that is not a valid `PrintPolicy` is refused rather than
landing a row that would silently change automatic printing. It
applies the profile in one transaction on every successful fetch (the apply is
idempotent; the hash only decides whether the state records a new `appliedAt`),
writes each app's state as a per-business override so the desktop's global
catalogue is never rewritten, and keeps the last copy offline
(`site-profile-service.ts`). A setting sent as `null` is cleared locally; one
the cloud does not mention is left alone, so an older cloud cannot wipe a
till's copies. App keys, availability states and feature keys this desktop does
not know yet (a newer cloud) are skipped rather than rejected. A failure is
recorded in its own setting, `server_sync.site_profile_state`, backs off, and is
shown as its own line («تنظیمات شعبه از ابر») on the sync panel; it never blocks
push or pull and does not change the overall sync badge. The operator's
«به‌روزرسانی» (`sync-now`) runs the same profile fetch first, forced past the
30-second gate and a pending backoff, so a click is an answer from the cloud and
a forced event push also claims rows whose per-row `next_push_at` backoff is in
the future (retracted, errored/quarantined and out-of-branch rows stay excluded);
not a replay of the last tick. `POST /api/server-sync/reconcile` also accepts
`send` (Local → Cloud: master push and event push) and `receive` (Cloud → Local:
forced branch profile, master pull and event pull); `sync-now` remains both.
One owner-requested round is serialized per business with a Postgres advisory
lock (a concurrent click answers 409 `sync_in_progress`), and the response
reports `state: "verified"` only when every executed step succeeded, otherwise
`partial` with the failed step's result.

**Rollout: deploy the cloud first.** The shift events (`shift.opened@1`,
`shift.closed@1`) record on both sides. A desktop still on an older version
does not know them, so it dead-letters cloud-recorded `shift.*` events as
`unknown_event_version` until it is updated; the cloud must already serve
`/api/server-sync/site-profile` and accept the desktop's shift events before
any desktop is updated.

## Production architecture

```text
 Phone/tablet ── HTTPS / WSS ──> Desktop LAN gateway
                                     │ loopback HTTP / WS
 Electron BrowserWindow ───────────> Next.js server (127.0.0.1 only)
                                     │
                                     ├── PostgreSQL (127.0.0.1 only)
                                     └── print connector (127.0.0.1:9123)

 Next.js server ── HTTPS (when Internet is available) ──> Hosted deployment
```

The desktop installer includes Electron, the positively staged Next.js runtime
and one Windows embedded-PostgreSQL payload. Ordinary install and startup do
not require Docker, Node.js, a system PostgreSQL installation, or elevation.
Application data, credentials, local certificates, instance identity and logs
live under Electron `userData`, outside the installation directory.

The application server and Electron window remain on loopback. Phones never
connect to the application, PostgreSQL, or print connector ports directly.
Owner-controlled LAN access uses the desktop HTTPS reverse proxy, including
WebSocket proxying. The Local Devices settings panel provides the QR URL and
local root certificate onboarding. Optional Private-profile firewall setup is
the only operation that may request elevation.

## Pairing and credentials

A platform owner pairs a site by selecting the exact business location and
issuing a short-lived, one-use code. Redemption creates a distinct
`site_devices` identity and a hash-only `site_sync_credentials` row. The site
stores the one-time plaintext bearer credential in its encrypted local sync
configuration.

Each incoming sync request resolves to:

- `businessId`
- `locationId`
- `siteDeviceId`

Push and pull are constrained to that location. Inactive or revoked devices
are rejected. Legacy per-business and global tokens exist only for migration;
global fallback is off unless `ALLOW_LEGACY_SYNC_TOKEN=1` is explicitly set.
New installations must use site credentials.

The cloud device stays `pending` (every sync call answers 401) until the site
acknowledges the committed snapshot with `pairingSessionId` + `installationId`.
Both first-run pairing (`/api/setup/pair`) and repair (`/api/setup/reconnect`)
persist those two fields in `server_sync.config`, and every sync tick retries
`acknowledgePendingPairing` until the cloud confirms.

**Login is global.** Once the site credential is active, IAM sync fetches
`/api/iam/login-credentials` and makes each member's local identity equal the
cloud's: password hash, second factor (TOTP secret re-encrypted under the
site's own key) and recovery-code hashes (`src/lib/iam/login-credentials*.ts`).
The cloud is the source of truth: the site compares against its own current
rows each tick and puts back anything changed locally, and refuses password/2FA
changes (`login_managed_by_cloud`). A recovery code spent on the site is POSTed
back to the same endpoint so it is single-use on both replicas; while the site is
offline, that code still works on the cloud until the next tick reports it.

The same response carries every active member's quick-login **PIN hash**
(`pins`), so staff created and given a PIN on the cloud appear on the desktop's
«ورود سریع کارکنان» roster. For cashier/waiter/kitchen the cloud's PIN is
authoritative and a different local one is put back; an owner or manager keeps
the offline PIN chosen in the pairing wizard, and the cloud's only fills it in
when the desktop has none (`planPinReplication`). A member the cloud has no PIN
for keeps the desktop's.

Suspension and offboarding are the exception to "keeps the desktop's": the
cloud revokes such a member's PIN when it removes them, so the site's event
apply does too — for the PIN roles, whose PIN the cloud owns. The member's
device-local owner/manager PIN is deliberately left alone, since that is this
install's own offline door, and the membership itself is already inert.

Deleting a staff PIN without touching the membership is the other exception,
and it needs the cloud to say so explicitly (issue #850). `pins` only ever lists
members the cloud *has* a PIN for, so absence from it cannot mean "removed": it
also covers a member the cloud has never seen, a legacy cloud, and every
password-role member. The payload therefore carries a companion block —
`staffPins: { authoritative: true, memberships: [...] }` — naming the PIN-role
memberships the cloud speaks for. When it is present and complete, a listed
staff member with no entry in `pins` has their local PIN revoked, exactly as a
suspension would, and `pins_revoked` records how many. Without the block the
pre-#850 rule stands (the site keeps its own PIN); a half-sent block is an
invalid payload rather than a licence to delete.

### Credential convergence is its own plane (issue #843)

The IAM snapshot is metadata-only, so a site can be fully converged on
memberships while every replicated PIN is still missing: cloud-made cashiers
then exist locally but are silently absent from `loginRoster()`, and the
operator sees an owner-only login screen while ordinary sync looks healthy.
That partial state is no longer invisible:

- **Durable state.** `iam_login_credential_sync_state` (migration 0203) stores
  one row per `(business_id, site_device_id)`: `status` (`healthy` / `pending` /
  `syncing` / `degraded` / `unsupported_legacy_cloud` / `snapshot_required` /
  `repair_required`), attempt/success timestamps, `last_error`, how many
  credential and PIN records arrived and were applied, and what is still
  missing — `pin_members_expected`, `pin_members_usable`,
  `pin_members_missing`, `missing_identity_bindings`. Membership health stays in
  `iam_sync_state`; the two are read separately and only together do they mean
  "identity converged".
- **One reconciliation function.** `syncHybridLoginCredentials(businessId)`
  (`src/lib/iam/login-credential-sync.ts`) reports spent recovery codes, fetches
  and validates the payload in full before applying anything, applies PINs and
  password/MFA identities, measures the remaining PIN gap and records the
  outcome. The sync tick, pairing completion, the manual sync/repair action and
  the login screen's retry all call this one function.
- **Failures are visible, not console-only.** A non-404 HTTP error, an invalid
  payload, a failed apply, a failed spent-code report, or a remaining roster
  gap records `degraded` with the reason. A cloud that genuinely lacks the
  endpoint (404/405) records `unsupported_legacy_cloud` — supported, but never
  reported as fully healthy. Operational sync keeps running either way; the
  installation is simply no longer green.
- **Pairing does not finish before convergence.** `/api/setup/pair` runs the
  credential reconciliation right after the snapshot is committed and the site
  is acknowledged, so the first login after pairing already sees cloud PIN
  staff. If the cloud is momentarily unavailable, the local owner stays usable,
  the state is `pending`/`degraded` and the wizard says identity sync is still
  pending rather than claiming success.
- **The login screen and the connection panel read it.** The staff roster
  response carries the credential summary; when active PIN-role members cannot
  sign in yet the door shows «برخی حساب‌های کارکنان هنوز برای ورود آفلاین همگام
  نشده‌اند» with a retry (`POST /api/auth/pin-login/roster/sync`, rate-limited)
  and a link to Settings → اتصال. Settings shows identity/membership,
  login-credential and operational rows separately; `hybridIdentityHealth()`
  (`src/lib/iam/credential-health.ts`) refuses to call the combination healthy
  while required PIN credentials are missing.
- **Repair reconciles both planes.** `POST /api/team/iam-status
  { action: "repair" }` forces the canonical snapshot, reconciles events and
  then reconciles login credentials, verifying that active PIN-role members are
  locally sign-in capable before it reports success.
- **Cloud sign-in requires identity convergence.** «ورود با حساب ابری» on a
  paired desktop (`/api/auth/cloud-login/callback`) verifies that the member the
  cloud handed back is bound locally to the expected `platformUserId` and
  `tokenVersion` before minting a session. Membership-only convergence answers
  `identity_not_synced` (after one credential reconciliation attempt) instead of
  creating a session outside the cloud's token-version revocation chain; a
  PIN-only membership with no cloud identity is unaffected.
- **A tenant password lockout is disclosed only after the password is proven**
  (`/api/auth/login`, `/api/auth/directory`, `/api/platform/auth/login`): a
  wrong password on a locked account answers `401 invalid_credentials`, exactly
  like any other wrong password, and `423 account_locked` follows only a correct
  one.

### The gate that blocks operational sync is its own record (issue #988)

`runServerSyncTick()` will not run master-data sync, the site profile, push or
pull until the security control plane has converged. That gate is correct and
stays — a suspension or a permission revocation must land before the orders
queued behind it. What was missing was any durable trace of it firing: the
gated tick wrote one `console.error` line on the machine, so a real install ran
nine days and 1 092 ticks with every sale staying on the till while every health
surface read healthy.

- **Durable state.** `iam_operational_sync_block_state` (migration 0228) stores
  one row per `(business_id, site_device_id)`: `status` (`blocked` / `clear`),
  the episode bounds an operator can act on (`first_blocked_at`,
  `last_blocked_at`, `last_recovered_at`), how many ticks were gated in a row
  and in total, a short machine `last_code` next to the raw `last_error`, and
  `pending_outbox` — the local events the gate is holding back. Same shape as
  `iam_login_credential_sync_state`, for the same reason: a failure that only
  lives in a log is a failure nobody owns.
- **One gate function.** `runOperationalSyncGate()`
  (`src/lib/server-sync.ts`) decides and explains in one place:
  `reconciled`, `not_configured` (still pairing, sync switched off — never a
  blocked install), `pairing_pending` (the cloud has not taken this install's
  pairing snapshot, so it does not authenticate the device — issue #987's step,
  which used to `continue` the tick on its own), `credential_unsettled` (the
  staged site credential has not been handed over, which is where an
  unreachable cloud is noticed first), or `iam_failed`. `runIamSyncAttempt()` returns the reason beside the boolean and
  is total by construction, because an exception escaping it would skip the
  record along with the sync.
- **The reason is classified, not dumped.** `classifyIamFailure()`
  (`src/lib/iam/operational-sync-health.ts`) turns `events_http_403`,
  `fetch failed`, `sequence_gap:12:14` and the rest into a code with its own
  Persian sentence, so a surface can send an owner to the right fix. The raw
  message stays in `last_error` for support.
- **One alert per episode, after N ticks.** Past
  `OPERATIONAL_SYNC_ALERT_AFTER_TICKS` (ten consecutive gated ticks — five
  minutes of a 30 s tick, long enough that a cloud restart does not buzz
  anyone) `sync.operational_blocked` is raised through the shared notification
  engine, deduped on the episode rather than the moment.
- **The record lives on the install it describes.** The gated tick happens on
  the site, so `iam_operational_sync_block_state` is written to the site's
  database, and `listSiteDevices()` (which both «سرورهای ویندوز متصل» and the
  super-admin installations panel read) shows the block wherever that database
  is the one being queried — the same database in a single-DB deployment, the
  till's own in a split one. It is deliberately *absent* rather than *healthy*
  where the record cannot exist: a blocked install normally cannot reach the
  cloud to report that it is blocked, so the central's own signal for one is
  silence in `sync_runs` (no push, no pull), not this row.
- **It is read everywhere green was being claimed.** `GET /api/team/iam-status`
  answers the operational plane as `attention_required` while gated;
  `GET /api/connection/status` returns `operationalBlock` (state, consecutive
  ticks, since when, queue depth, code) both top level and inside `health`;
  the shell's status badge says «همگام‌سازی عملیاتی مسدود» instead of
  «در حال اتصال»; Settings → اتصال و همگام‌سازی shows it as the card's third
  row; and `listSiteDevices()` carries it per install, so both the owner's
  «سرورهای ویندوز متصل» panel and the super-admin fleet say it of the one
  device that is actually gated. `POST /api/team/iam-status { action: "repair"
  }` closes the episode when its own run converged, so a successful repair is
  not contradicted by a stale row for up to 30 s.

## Order numbers: one cloud sequence, blocks leased to the till (migration 0318)

A location's order numbers come from **one authority**, never from a counter
each replica advances on its own. `order_number_sequence` is the cloud's
per-location counter; `order_number_lease` records the blocks of it a paired
till has reserved.

- **A paired till leases, then mints locally.** When its block reaches
  `ORDER_NUMBER_LEASE_LOW_WATERMARK` (20 of 200 left), the sync tick calls
  `POST /api/server-sync/order-number-lease` and stores the granted block. It
  then mints inside the block with a local `UPDATE`, so selling never needs the
  cloud; only the next block does, and it is fetched before the current one is
  exhausted. The old block's tail is consumed before the new one, so an
  ordinary renewal leaves no gap. `highestLocalOrderNumber` rides on the request
  so the block starts above a sale that landed while the previous push was in
  flight.
- **The cloud's own bills draw from the same sequence.** POS orders rung up in
  the cloud, website/CMS and WooCommerce orders, retail invoices and imported
  sales all call `allocateOrderNumber`; a lease reserves its whole range out of
  that sequence, so a cloud-created bill can never land inside a till's block.
  A `local` install (no peer) uses the sequence directly.
- **A pulled order is never renumbered.** `order.create` carries the sender's
  `orderNumber`, and `order.state.synced` carries it in the bill itself. The
  receiver stores that number verbatim. A genuine collision is terminal: the
  event is dead-lettered with `order_number_conflict` and
  `sync.order_number_conflict` alerts the owner — the number is not rewritten to
  dodge it. This replaced the old "taken → take this side's next" fallback,
  which is how a till's #820 was stored in the cloud as #821.
- **Renewal is not a gate.** A failed renewal is reported and retried after a
  minute; the till keeps selling from the numbers it holds. Only a completely
  exhausted block refuses a new bill (`order_number_lease_exhausted`), rather
  than borrowing a number another install may own.
- **Upgrade.** The migration seeds every location from both
  `order_number_counters` and its highest existing order number, so an install
  continues where it was. `order_number_counters` is left in place for older
  desktop builds during rollout; no new code writes it.

## Event transport

On the site, `runServerSyncTick()` (`src/lib/server-sync.ts`, every 30 s):

1. Pushes local rows from `sync_events` that are applied and not yet
   delivered (`pushed_at IS NULL`, migration 0189) to
   `POST /api/server-sync/push`. Delivery is tracked **per row**, not by a
   high-water mark. A mark skipped any row whose transaction committed after
   a higher id, and any locally deferred row applied later. A row counts as
   delivered once the central durably holds it: applied, conflict, dead
   letter or **deferred**. One failed row does not hold back the rows after
   it; only that row is re-sent.
2. Pulls later location-scoped events from
   `GET /api/server-sync/pull?after=<id>`. The `id` cursor is a JSON number;
   the site also accepts the numeric string an older central sends.
3. Applies supported events through `applySyncEvent()`.
4. Records transport attempts that moved data or failed in `server_sync_log`
   (idle ticks are not logged). A pull failure may advance the cursor only
   after its original replay envelope is durably stored as a canonical
   `sync_event_dead_letters` row with `source='server_pull'`.

Transport details (migration 0190): the pull cursor is `(txid, id)` and only
rows whose writing transaction has finished are handed out, so a late commit
can never be skipped; each direction backs off exponentially (30 s → 15 min)
after failures, and a refused row backs off on its own; a committed local
change (`pg_notify`) or a central-side change (long-poll) wakes the tick
within seconds. The desktop's sync panel shows **health** (backlog and its
age, refused rows, dead letters, master conflicts) and the hourly **drift
check**: settled bills, sales and payments per business day compared with the
central server's for the last seven days.

### The wake-up long-poll and interrupted holds (issue #989)

The central-side wake-up is `GET /api/server-sync/pull?peek=1&wait=15`
(`src/lib/sync-watch.ts`). It is an optimisation over the 30 s tick, so a hold
that ends early must not look like a broken deployment:

- **A shorter hold.** The desktop asks for 15 s and the route caps `wait` at
  20 s (`MAX_PULL_WAIT_SECONDS`), including for an older desktop that still
  asks for 25. A request with no bytes flowing is killed by many CDNs, proxies
  and NAT tables at about 30 s; holding 25 s left no room for connect, auth
  and the final DB round-trip, which produced the paired `HTTP 502`s in the
  audit that raised this issue. A hold must end well inside the edge's idle
  window, not near it.
- **Quiet classification.** `502`/`503`/`504` without the app's marker,
  response-stage header/body timeouts, and a socket cut after it has been open
  for 5 s are `hold-ended`: debug-level at most, never `console.error`. The
  generic client `AbortSignal.timeout` is *not* enough evidence: DNS/TCP/TLS
  setup may still be stalled, so an ambiguous timeout remains warn-level on its
  first occurrence. Actionable failures (`401`/`403`, an app-marked status, an
  unreadable body, an unreachable central) are logged at warn/error once per
  failure streak. Recovery is one line. The 30 s tick covers every gap.
- **Retry delay with jitter.** A quick failure waits the 30 s base; a confirmed
  hold that was open long enough already served as the wait, so the next attempt
  follows in ~1.5 s instead of adding another 30 s of lost latency. Ambiguous
  connection-stage timeouts use the full jittered retry. Every delay is jittered
  ±20% (`sync-backoff.ts`'s spread), so a fleet that lost the edge together
  cannot retry in lockstep.
- **Which side wrote the failure.** Every answer the pull route itself writes
  carries `x-biza-sync-pull: 1` and `Cache-Control: no-store`. Next.js and Node
  never produce 502/503/504, so one of those gateway statuses *without* that
  marker was written in front of the pull handler, and the watcher's debug line
  names the upstream (`server=`, `via=`, `x-cache=`, `cf-ray=`, …) instead of
  leaving the operator to guess. A generic unmarked 500 stays unattributed — it
  may be Next.js rendering an exception — and is still logged as an application
  failure. An application-generated gateway response is marked and stays
  alarming.

The issue's remaining option — SSE or a WebSocket for the wake — is not taken
here: `/ws` authenticates a browser session cookie and a live connection
lifecycle, while the watcher is a site-device-bearer call that must survive
reconnects on an unattended desktop. Returning early well inside the idle
window (the shorter `wait`) solves the same problem with the transport already
in place; a push channel can be a later optimisation without changing the tick.

On the central, `runCentralSyncMaintenanceTick()` (every 60 s) retries each
business's dependency-deferred inbox rows and expires abandoned pairing
sessions. Before this existed, the central only retried a deferred event when
the site re-sent it, which stalled that site's whole push queue behind it.

The desktop's runtime report (`POST /api/server-sync/runtime-status`) and the
older `GET /api/server-sync/update-check` authenticate with the site bearer
credential, so middleware lets them through without a session, like push and
pull. The route checks the credential itself.

The schema records event origin, source site device, schema version and
idempotency metadata. Duplicate `client_event_id` values are rejected by a
location-scoped unique constraint. Deferred domain events, conflicts and
canonical dead letters are intentionally distinct operator outcomes. A
canonical pull row can replay its stored envelope; an operator may retry it or
explicitly discard it with resolver/note audit data. The old
`server_sync_dead_letters` table is retired by migration 0185.

Internet failures do not stop local use. The desktop continues to serve the
LAN, queued local mutations remain in IndexedDB or `sync_events` as
appropriate, and synchronization retries after cloud reachability returns.
The UI distinguishes local-server reachability from Internet/cloud status.

### Business-scope events (issue #869)

Almost every event belongs to one location, and every `sync_events` row carries
that location. A business-wide money action has none: a commission payout covers
every branch. Its event is recorded with `scope = 'business'`, `business_id` set and
`location_id` NULL (migration 0217). It is never borrowed from a branch.

- **Who records it:** only the cloud, in the transaction that moves the money
  (`appendBusinessSyncOutboxEvent`, `src/lib/sync-outbox.ts`). A site refuses to
  record one: a site pushes only its own location's rows, so a payout made there
  would never leave it.
- **Who receives it:** a location-bound credential (a site device) never does. Its
  pull filters on the location and on `scope = 'location'`. A business-wide
  credential (the per-business token, which resolves with no location) does. A
  desktop acknowledges a pulled copy without applying it (`siteSkipsPulledEvent`,
  effect class `commission_settlement`), and records that acknowledgement as an
  applied effect, so a re-pull is a duplicate. The record needs a location to attach to,
  so the desktop files the acknowledgement under its own location (or the business's first).
- **Idempotency:** the event's `client_event_id` is derived from the payout's (or
  reversal's) own id. The unique index `(business_id, client_event_id)` for business
  rows lands a retried or doubly delivered event once. On a desktop the
  `sync_domain_effects` key does the same.
- **Replay:** the handler refuses a replayed copy (`business_event_not_replayable`, a
  terminal dead letter). The money moved at its origin already, so applying it again
  would move it twice.
- **Isolation:** the `tenant_isolation` policy on `sync_events` has a business branch,
  `scope = 'business' AND business_id = app_current_business()`, next to the location
  branch. Another business neither reads such a row nor writes one.
- **Location-scoped sync is unchanged.** The push, pull, health and connection-status
  queries now also name `scope = 'location'`, so the rule is written where it applies.

### Commission verification status (2026-10-15 completion audit)

The #869 follow-up does not change the recorded/reversed v1 wire contracts or
financial authority. PostgreSQL handler/outbox tests are not evidence of live
transport between two instances. At the initial audit (`03f9cb3`), real two-instance central/site transport had not
been completed. The continuation harness below adds that acceptance; its result
is a mandatory release/issue-closure gate, not inferred from handler tests. Current
candidate evidence is maintained in [PR #964](https://github.com/hamidnoshady/biza-miz/pull/964).
To accept it, use separate central and site databases/processes and real credentials:
commit a central payout and reversal, verify business-wide pull and duplicate retry
acknowledgements, zero additional site payout/journal effects, tenant denial, and
location-credential exclusion as specified above. Record request IDs, original /
reversing payout IDs, effect IDs and persisted cursor/retry results, without tokens.
Do not claim branch devices should receive these events: business-wide versus
location-bound delivery is an intentional authority boundary, not lost replication.

## Supported event scope

`src/lib/data-ownership.ts` is the versioned, machine-readable replication
contract. It is the authority for domain ownership, stable identity,
conflict/tombstone policy, bootstrap boundary, retry semantics, deployment
availability, and exact `type@schemaVersion` event pairs. Pairing capability
disclosure and its tests consume this same contract.

The active Hybrid outbox/inbox set covers order creation, **the whole open
bill after every change** (`order.state.synced`: added lines, voids,
quantities, discount, customer, table, kitchen status — and once more inside
the payment transaction), payment v2 and customer returns, **closed-order
amendments** (`order.amendment.posted`), manual-journal reversals, purchases,
supplier returns, transfers, waste, retail/standard stock counts,
production/reversal events, and (contract v3) shifts opened and cashed up
(`shift.opened@1`, `shift.closed@1`, upserted by shift id; `client_event_id` is
derived from `shift.opened:<id>` / `shift.closed:<id>`; a second open shift for
the same person is a terminal error and dead-letters visibly). Each is written
in the local mutation transaction, uses stable IDs and `client_event_id`
idempotency, and is applied through the versioned registry. Commission payouts and their reversals
(`commission.payout.recorded@1`, `commission.payout.reversed@1`, #869) are business-scope
events the cloud records alone; see *Business-scope events* above. Since contract v2
the **central server records the same events for a branch that has an active
paired desktop**, so a bill, purchase or journal the owner records in the
cloud for that branch reaches it; the desktop stays the operational authority
and a cloud event it cannot apply becomes a dead letter the owner sees.
Replays keep the sale's own instant (`opened_at`, `closed_at`, `received_at`)
and the paying side's journal date.

**The ledger is the exception to "the desktop is the operational authority".**
Accounting has one authority — the cloud — and the three contracts that
describe it (`src/lib/data-ownership.ts`, `src/lib/replication-catalogue.ts`
and the sync-event registry) now say so identically: a pulled
`accounting.manual_journal.reversed@1` is *acknowledged* by a desktop rather
than applied, because re-deriving a posting locally would fork the books. What
a desktop sends is the request to reverse (`site_to_cloud`), and the reversal
is posted where the original entry lives — the event is tagged with the
**reversed entry's** branch, never the reversing user's currently active one,
so a head-office accountant correcting a branch's document cannot deliver that
branch's ledger effect into another branch's stream. Drafting, approval and
rejection of a journal draft are cloud-only workflow and have no sync events at
all: a draft is not a financial fact, so there is nothing for a peer to replay.

**Master data** — customers (`parties`, `party_categories`), payment ways, and
the branch's menu, modifiers, recipes, stock items and tables — synchronises
continuously in both directions through the master-data feed
(`/api/server-sync/master`, `master-sync-service.ts`, migration 0190). A
trigger records a hybrid-logical clock per edited field on every write path;
the receiver merges field by field (the later edit of each field wins; edits to
different fields both survive). Values each side derives for itself never
merge: stock average cost and carrying value, table occupancy, CRM scores and
ciphertext (the plaintext crosses and is re-encrypted under the receiver's
key). A change that cannot merge - two rows created independently with the
same unique name, a delete the other side's history blocks - is recorded as a
master conflict and listed on the sync panel. One exception is adopted rather
than conflicted: a party that arrives under a different UUID but the same
`employee_user_id` is the same membership's personnel file
(`idx_parties_employee_user` makes that an invariant), so the receiver keeps
its own UUID as the person, applies the peer's fields to it, and keeps the
peer's UUID as an archived alias (`merged_into_id`) for orders and events that
already reference it. Later edits under either UUID are redirected to the
winner, which is what stops issue #1446's duplicate employee parties from
blocking the queue again.

**AEC (issue #799 §26)** — the architecture/engineering/construction registers
are classified rather than assumed. `src/lib/aec-sync-classification.ts` puts
every AEC table in one of §26's buckets — the field-capture candidates (tasks,
checklists, site logs, inspections, snags, daily progress, photo and drawing
metadata, RFI and submittal drafts) and the financial/high-risk registers (BOQ
and estimates, variations, payment certificates, procurement, transmittals) —
and records for each the reason, the conflict rule and the protocol it would
need before it could travel. **Nothing there replicates today**, in either
direction: a pair is a till, an AEC business has no till modules, and a paired
AEC desktop opens on the cloud pane rather than a half-copy of a register.
`data-ownership.ts` carries the matching `aec_field_capture` and
`aec_commercial_registers` domains as `not_replicated`, which is what the
pairing disclosure prints, and two tests keep it honest: the unit suite refuses
a classification that leaves a table out, and
`integration/aec-sync-classification.integration.test.ts` proves against
PostgreSQL that no AEC table carries the master-data capture trigger and that a
paired desktop database holds zero rows in every one of them.

This is still **not** full-database replication. Staff access follows its own
IAM control plane; retail invoices and the retail catalogue are not part of
hybrid sync (pairing never copies them); website and imported sales are
settled on the central server and stay there. Printer settings, paths,
LAN/certificate configuration, and the cloud-exception relay are device-local
and never enter operational sync. Local-only profiles likewise never initiate continuous cloud
synchronization.

## Configuration and operations

1. Install and launch the signed Windows installer.
2. Complete first-run owner setup, or choose a location in the pairing UI and
   redeem its code on the desktop.
3. In **Settings → Connections**, configure the hosted URL and enable sync.
   Pairing supplies the site credential; operators must not paste a shared
   global token into new deployments.
4. In **Settings → Local Devices**, select the Private LAN adapter, enable the
   HTTPS gateway, install the displayed root certificate on each trusted
   phone/tablet, and scan the QR code.
5. If Windows Firewall blocks the selected port, use the scoped optional
   Private-profile firewall action. It must not open PostgreSQL or port 9123.

The owner connection page shows last attempts/successes, transport errors and
recent dead letters. Manual diagnostic calls should use the HTTPS gateway or
loopback on the desktop, never expose the internal HTTP port on the LAN.

## Updates

Desktop update installation is manual in this release. The dashboard can show
remote version information, but the application does not mint registry
credentials, download Docker images, or execute an unsigned/unverified update.
A future automatic Electron update path requires code signing, integrity
verification, pre-migration backup and rollback.

## Troubleshooting

- **Local app unavailable:** inspect desktop logs and the identity-aware
  `/api/health` response; this is separate from cloud reachability.
- **Cloud unreachable:** verify Internet/DNS/TLS and the hosted URL. Local POS
  and Bizamiz use should continue.
- **401 from sync endpoint:** pair again only after checking that the site
  device is active; a revoked credential is intentionally unusable.
- **Events stay queued:** undelivered rows are
  `sync_events WHERE origin='local' AND applied_at IS NOT NULL AND error IS NULL AND pushed_at IS NULL`.
  Inspect `server_sync_log` for the push error, and canonical
  `sync_event_dead_letters` / `sync_domain_effects` (status `deferred`) on
  the central. Then verify the event type is in the supported contract above.
- **A customer or menu edit did not arrive:** check the panel's master
  conflicts (a unique-name clash is recorded, not retried) and
  `server_sync.master_state` for the feed cursors and last error. A row
  waiting on a parent that has not arrived is retried ten times, then
  recorded as a conflict.
- **The drift check reports a day:** the two sides settled different bills
  or totals for that business day. Compare that day's bills on both sides;
  a bill missing on one side usually has a dead letter explaining why.
- **Phone cannot connect:** use the HTTPS URL/QR from Local Devices, trust the
  generated root certificate, confirm the chosen adapter is Private, and
  verify the gateway—not the internal server—is listening on the LAN.


### Commission controlled transport acceptance (#869 continuation)

See [commission acceptance](../features/commission-settlement.md#continuation-acceptance-869).
The new CI harness uses separate central/site application processes and databases,
the existing non-BYPASSRLS role and the real production pull implementation over HTTP.
The branch credential excludes business-scope commission envelopes; the business-wide
feed receives them and the site records durable `cloud_owned` acknowledgments without
re-posting their journals. The harness checks actual unreachable-endpoint failure,
backoff/cursor durability, recovery and duplicate re-delivery. It seeds a starting
snapshot, not a physical-device pairing ceremony, and does not claim the entire
IAM-gated modern branch scheduler or a customer's live deployment was verified.
This controlled real-HTTP acceptance PASSED at `9fdb199` (run `38743483853`, job
`116451226863`, transport step 36s); artifact `11976762680` retains the evidence.
Later candidates must pass again; this is not customer/physical pairing acceptance.
On success, `commission-transport-evidence` retains whitelisted source/effect identifiers,
exact Rial amounts, persisted retry/cursor state and before/after financial counts.
The credentials fixture is deliberately excluded from every artifact.
