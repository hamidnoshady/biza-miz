# Windows standalone Bizamiz

The supported on-site deployment is a Windows 11 Electron installer for the
complete Bizamiz platform: Accounting, CRM, Growth/Marketing, Website Management,
POS and supporting capabilities. It requires no preinstalled Docker, Node.js or
PostgreSQL.

## Packaged architecture

```text
Bizamiz.exe
├── Electron shell
│   ├── single-instance/startup orchestration
│   ├── persistent secrets and instance identity
│   ├── local certificate authority and HTTPS/WSS gateway
│   ├── optional scoped Windows Firewall integration
│   └── graceful application/database shutdown
├── desktop-runtime/                 positive production staging
│   ├── bin/server.cjs               bundled custom Next/WS server
│   ├── bin/migrate.cjs
│   ├── bin/derive-runtime-database-url.cjs
│   ├── .next/                       production output; no build cache
│   ├── node_modules/                traced runtime dependencies only
│   ├── migrations/
│   └── public/
└── one Windows embedded PostgreSQL 16 payload (outside ASAR)
```

The staged runtime is produced by `scripts/build-desktop-runtime.mjs`. It starts
from the Next standalone trace and copies an allowlisted set of executables,
migrations and public assets. It rejects top-level TypeScript, test/build
tooling, caches, development packages and unexpected source files instead of
trying to prune a copied development checkout with broad exclusion globs.

## Network boundaries

- Next.js binds to `127.0.0.1` by default.
- The Electron `BrowserWindow` always uses that loopback origin.
- Embedded PostgreSQL listens on loopback only.
- Printing does **not** go through the browser/cloud product's loopback print
  connector (`127.0.0.1:9123`) here: the desktop app reaches Windows printers
  and network ESC/POS printers directly from the Electron main process
  (`electron/native-printing.js`), so a desktop install never needs to
  install that separate helper. See [printing.md](../features/printing.md) for the full
  two-backend split.
- Phones/tablets use the dedicated HTTPS gateway. It terminates TLS and proxies
  both HTTP and WebSocket traffic to the internal server.
- The gateway exposes neither PostgreSQL nor the desktop's native printing IPC.

The Owner's **Settings → Connections → Local Devices** panel selects a valid
Private LAN adapter, enables/disables the gateway, displays the HTTPS address
and QR code, and provides the local root certificate for device onboarding.
Optional firewall creation is limited to the selected gateway TCP port and the
Private profile; it is the only action allowed to request elevation.

Normal production authentication still uses Secure cookies. The proxy forwards
the original host/protocol information needed by the server's existing host,
origin, CSRF and WebSocket checks. The gateway does not enable
`ALLOW_INSECURE_LAN` or bypass tenant/RLS controls.

## Persistent state

Installation resources are immutable. The following remain beneath the
app's data directory so they survive app updates and reinstall/uninstall by
default:

- PostgreSQL data directory
- generated database password (the restricted runtime-role URL is derived at boot)
- JWT and application master keys
- desktop instance identity
- local CA/server certificates
- gateway configuration
- application/Electron logs

By default that data directory is Electron's standard OS-appropriate
`userData` path. Since Section 3 of the desktop audit, a genuinely first
launch (no `config.json` at the default path, no previously recorded choice)
asks once whether to keep that default or use a different drive/folder — a
bigger disk, an external drive — via `electron/local-storage.js`'s
`evaluateFolder` (a real free-space check plus a write/read/delete round
trip on the candidate folder, not just a typed path) and `main.js`'s
`runStorageBootstrap`/`promptForStorageLocation`. The answer is written once
to a small marker file at the *default* `userData` path (so it is always
findable regardless of what was chosen) and reused silently on every later
launch — the prompt never repeats. The desktop has no "unattended" switch:
the CI acceptance harness (`electron/scripts/smoke-packaged.js`, not shipped)
pre-writes that same marker file into its disposable profile before the first
launch, which `decideStorageBootstrap` answers with `use_marker_root`, so a
scripted run never blocks on a dialog. Relocating an *already-initialised*
`pgdata` directory later is out of scope for this feature and belongs with
the Section 10 backup/restore wizard instead.

Within whichever root that resolves to, Section 8 of the desktop audit
splits it into four subfolders rather than leaving everything flat —
`electron/app-paths.js`'s `computePaths()` is the single source of truth:

- `Configuration/config.json` — generated secrets, ports, instance identity
- `Data/pgdata` — the embedded PostgreSQL data directory
- `Data/gateway-certificates` — the local mobile-access CA/server certificates
- `Backup/emergency-backups` — automatic pre-restore safety dumps
- `Logs/desktop.log` (+ Postgres's own log) — everything `electron/logger.js` writes

An install that predates this split has all of the above sitting directly
in the `userData` root instead. `main.js` runs `app-paths.js`'s
`migrateLegacyLayout()` exactly once per install, immediately after the
storage-location choice above resolves and before the logger, backend
manager or certificate manager compute a single path from the result — it
moves each legacy entry that exists into its new home and records
completion in a `.folder-layout-v1` marker file at the root, so it never
re-runs and a fresh install (nothing to move) is a no-op. A move failure
(locked file, permissions) is not recorded as migrated, so it is retried on
the next launch, and a partially-migrated entry never causes data loss —
the source is only removed after a successful copy.

### Saved businesses (multi-business profiles, #1571/ESH-222)

One installation may hold several independent businesses. A profile is **its
own data root**, not a second tenant in one local database, so the canonical
`Configuration/ Data/ Backup/ Logs/` layout above and everything under it —
PostgreSQL cluster, generated secrets, instance identity, certificates,
pairing/device credentials, backups and logs — is per business. Only one local
backend is ever running: «تغییر کسب‌وکار» stops the current one and relaunches
into the saved-business picker, so no background sync tick of the old business
can outlive the switch.

- `business-profiles.json` at the installation root is a **non-secret index**
  (stable UUID, display metadata, validated business id/subdomain/Cloud origin,
  mode, last used). The record schema is closed and refuses any
  credential-shaped key; passwords, tokens and keys stay in the profile's own
  encrypted `config.json` or database.
- `businesses/<profile-uuid>/` is the profile's data root. The till window runs
  in `persist:profile-<uuid>` and the CloudPane in `persist:cloud-<uuid>`, so a
  removed or switched business's cookies and storage are neither shared nor
  reused. The legacy profile keeps Electron's default session so an existing
  install stays signed in through the upgrade; no other profile may use it.
  Removing a business also clears both partitions' storage.
- A **legacy single-business install** is imported as the first profile.
  `planLegacyImport` treats real business evidence (a readable config, a
  `pgdata` directory, or backup content) as legacy data — not the empty
  `Configuration/ Data/ Backup/` folders the folder-layout bootstrap creates or
  the shell's own `Logs/desktop.log` — so a fresh install starts as an ordinary
  empty profile.
- **Migration is resumable and reversible.** Before the first folder move the
  shell writes `.business-profile-migration.json` (the profile record, the
  planned folders and the ones already moved) and updates it after every move.
  It writes the registry last. A process killed mid-import resumes into the
  **same** profile on the next launch instead of orphaning folders under a new
  UUID; any reported move failure moves the already-moved folders back, removes
  the half-made profile root and deletes the journal. A journal this build
  cannot validate fails closed and touches nothing. If the shell recreated
  `Logs/` on the next launch, the live copy stays at the root and the moved
  legacy log is kept in the profile. An unfinished Section-8 folder-layout
  migration (real data still at the flat root) is reported the same way instead
  of starting an empty profile beside it; the next launch retries the layout
  move.
- A profile that will not start can return to the picker from the startup
  failure dialog when more than one business exists; its data was never touched.

The packaged Windows Hybrid/Full Offline acceptance is still the release gate
for these paths (`npm run desktop:acceptance`, which needs an installed
`electron/dist/win-unpacked/Bizamiz.exe`); the unit and failure-injection
coverage is in `src/lib/desktop-profile-registry.test.ts`,
`desktop-profile-manager.test.ts`, `desktop-config.test.ts` and
`desktop-shell-hardening.test.ts`.

The in-app **Setup wizard → Backup destination** step and the packaged app's
own first-run prompt both call through to the same `evaluateFolder` check —
disk-space and a real write/read/delete round trip — via
`window.businessSuiteDesktop.storage` (see `src/lib/desktop-bridge.ts`), so a
folder is never accepted purely because its path string looked valid.

The NSIS package is per-user by default. Ordinary install and startup therefore
do not need administrator rights. The uninstaller deliberately does not delete
application data.

## Startup and shutdown

`electron/main.js` coordinates focused modules rather than implementing every
service directly:

1. On a genuinely first launch, ask once where local data should live
   (default `userData` path or an owner-chosen folder) and record the
   answer — see "Persistent state" above.
2. Acquire the single-instance lock. It is scoped to `userData`, so it is
   taken only after step 1 may have moved that directory (issue #1001):
   taking it first let a second launch hold a different lock and run against
   a different data root.
3. Migrate an existing install's flat layout into
   Configuration/Data/Backup/Logs, once, idempotently — see "Persistent
   state" above.
4. Load or create protected persistent configuration.
5. Start embedded PostgreSQL and wait for readiness.
6. Apply forward-only migrations.
7. Derive the restricted `pos_app` runtime database URL.
8. choose a free loopback application port and start the staged server.
9. Verify identity-aware `/api/health` before opening the window.
9. Restore the configured HTTPS gateway where possible.

If another process owns a required resource, startup fails with a diagnostic
rather than attaching to an unrelated service. Shutdown stops the gateway,
drains the Node server and then stops PostgreSQL; logs remain available for
support. "Open logs" and "Open support companion" on the failure dialog are
inspection actions: they open/launch and then ask again, rather than silently
starting a new boot attempt behind the dialog (issue #1001).

### Server crash supervision

`server.ts` exits on a non-network uncaught exception on purpose — a broken
process must not keep serving — so the shell watches the child after its
readiness check (`electron/server-supervisor.js`). An unexpected exit restarts
it with exponential backoff (1 s, 2 s, 4 s … capped at 30 s) and reloads the
window once the same identity-aware `/api/health` answer is back. After three
consecutive failures it stops retrying and asks the owner (Restart now / Open
logs / Exit). Exits the app caused itself — quitting, an update install — are
not reported.

### Window and IPC boundaries

The window is sandboxed with `contextIsolation`, and four further boundaries
sit on top (issue #1001):

- **Navigation.** `electron/navigation-guard.js` handles `will-navigate`,
  `will-redirect` and `will-frame-navigate`. Only the loopback application
  origin may render in the window; an http(s) link elsewhere opens in the
  system browser, and every other scheme is refused. A server-side or open
  redirect therefore cannot load a foreign document into the frame that
  carries the privileged preload.
- **IPC senders.** Every `desktop:*` handler (and `pick-folder`) is registered
  through `electron/ipc-sender.js`, which requires the call to come from this
  window's **main frame** on the application origin; the gateway handlers keep
  their own additional live-role check and re-check the frame after it.
- **Printing.** `electron/print-target-guard.js` narrows a renderer-supplied
  print target to an RFC1918 address on one of this machine's own subnets with
  an allow-listed raw-print port (9100 by default), and bounds the payload
  before decoding it. Print IPC is no longer a general TCP primitive.
- **Permissions.** Electron's permissive defaults are replaced by
  deny-by-default `setPermissionRequestHandler`/`setPermissionCheckHandler` on
  both the window session and the remote cloud partition. The window may use
  the camera (barcode scanner, inventory vision count) and clipboard write; the
  cloud pane gets no device permission at all.

### Fuses

`electron/package.json` declares `electronFuses`, applied by electron-builder
before signing: cookie encryption on, `NODE_OPTIONS` and `--inspect` off, ASAR
integrity validation on, and `onlyLoadAppFromAsar` on. `RunAsNode` stays **on**
by design: the staged server, migrations and the runtime-role helper are
spawned as `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. Disabling it would
leave the app unable to start its own backend.

There is no packaged test bootstrap (issue #1194). The #1001 probe that could
create a known-password local Owner – and the mock Cloud activation service it
redeemed – has been deleted: `electron/main.js` contains no test branch, no
`DESKTOP_SMOKE_*` variable is read anywhere in the shell or the server child,
and `electron/package.json` does not package a probe. Fresh-install,
restart/upgrade and platform-realm checks live in
`electron/scripts/smoke-packaged.js`, a CI-only harness that is deliberately
outside `build.files` and drives the installed executable over its public HTTP
API; see [desktop Superadmin isolation](../audits/1194-desktop-superadmin-isolation.md).

### Uninstall

The installer is per-user, and the uninstaller keeps application data. What it
now also removes, via `electron/scripts/installer-cleanup.nsh`: the per-user
`businesssuite://` protocol registration Electron writes at launch, and the
"Bizamiz Local Devices" inbound firewall rule (and the "Business Suite Local Devices" rule earlier installs made) the app creates when the
owner enables local devices. Removing an administrator-created rule needs
elevation; that step is best-effort and never blocks the uninstall. The
application id is `com.businesssuite.desktop`; the NSIS GUID stays pinned to the
previous id's value so an existing install upgrades in place.

The product was renamed from "Business Suite" to Bizamiz. Electron derives its
`userData` folder from the app name, so `electron/main.js` pins it with
`electron/user-data-path.js`: an install whose data is in `%APPDATA%\Business Suite`
(or `business-suite-desktop`) keeps using that folder, and only a machine with no data
gets `%APPDATA%\Bizamiz`. An explicit `--user-data-dir` still wins. See
[branding](../architecture/branding.md).

## Pairing and offline operation

First launch either bootstraps a new local owner or redeems a short-lived code
issued for an explicitly selected cloud location. Every redemption creates a
separate site-device identity and credential. Pairing snapshot v3 seeds the
currently classified bootstrap data; supported ongoing sync events remain a
smaller explicit catalog documented in [server-sync.md](../architecture/server-sync.md).

Loss of Internet does not make the local server unavailable. Browser mutations
that encounter transient local-server failures can queue in IndexedDB for
supported routes, while cloud synchronization retries separately. The UI
reports local-server, Internet and cloud/service states independently rather
than treating `navigator.onLine` as proof that the local service is reachable.

## Build and verification

The `shadcn` component-generation CLI is a **development dependency**. Its
`shadcn/tailwind.css` import is compiled into the application styles at build
time; neither the production server nor the installed desktop runs the CLI.
Keep its code-generation/glob dependency graph marked development-only in the
lockfile. Both desktop CI workflows retain the unchanged
`npm audit --omit=dev --audit-level=high` production vulnerability gate.

PR/branch installer builds use unique `X.Y.Z-ci.<run>` preview versions and do
not publish release tags. They may still build when `desktop-vX.Y.Z` was
released after their branch was created. Stable tag-collision checks apply to
main/manual release builds, where rebuilding a shipped version remains blocked.

From the repository root:

```bash
npm ci
npm run build
npm run desktop:runtime
cd electron
npm ci
npm run verify:runtime
npm run dist
```

The Windows workflow additionally:

- verifies exactly one Windows embedded-PostgreSQL payload and no Linux/macOS
  payloads;
- rejects root development-tree leakage;
- checks staged, unpacked and installer size budgets;
- parses the shipped PowerShell print connector;
- silently installs the actual NSIS installer under a newly-created standard
  (non-administrator) Windows user;
- launches the installed executable twice against the same `userData`;
- requires UTF-8 database initialization, all migrations, restricted-role/RLS
  startup, first-run bootstrap/authentication, persistence and clean shutdown.

### Measured acceptance (2026-09-20)

[Windows package run 35508534104](https://github.com/hamidnoshady/cafe-restaurant-pos/actions/runs/35508534104)
passed end to end:

| Measurement | Result | Regression gate |
|---|---:|---:|
| NSIS installer | 131.4 MiB | 350 MiB |
| Unpacked installed payload | 504.9 MiB | 600 MiB |
| Positively staged runtime (local Linux build) | 153.9 MiB | 200 MiB |

**Current configured budgets (2026-10-13; maintainer acceptance of the 640/220
MiB values is still open).** The installer gate is 175 MiB. The workflow
currently checks an unpacked-payload limit of **640 MiB** and a pre-package
staged-runtime limit of **220 MiB**. Both numbers were reached independently,
more than once, by parallel branches that have now merged, and are recorded
here exactly rather than smoothed into a single tidy story:

- The AEC document-control wave took the traced runtime from 599.8 to 600.6
  MiB against the former 600 MiB gate, which moved it to 620 MiB (0.2 → 20 MiB
  headroom).
- Issue #884's device-registry slice (five API routes, a service module, a
  migration, the native-bridge device-identity command) took the unpacked
  payload from 618.6 to 621.4 MiB, crossing 620 MiB; that branch's owner
  explicitly signed off on moving the detector to 640/220 MiB for this reason.
- Separately, issue #834's Windows package measured 620.2 MiB
  ([run 38165434904](https://github.com/hamidnoshady/biza-miz/actions/runs/38165434904)),
  and the merged multicurrency/auth-hardening build on `main` measured 620.4
  MiB on 2026-10-11 — both also past the old 620 MiB gate, and that branch's
  own commit raised the configured value to 640 MiB too, but documented that
  **maintainer acceptance of that specific increase was still undecided** at
  the time, not a claim that either of those two results meets the former
  620 MiB policy.

So the number in the workflow files is 640/220 MiB, arrived at twice
independently, but it carries one open owner decision (from the issue #834 /
main-growth side) that has not been explicitly confirmed, alongside one that
has (the issue #884 side). Because this merge now ships every contributing
change together, the actual combined payload has not yet been re-measured;
the next `packaged Windows end-to-end` CI run is the source of truth for
whether 640/220 MiB still holds, and the budget is not to be raised again
without a fresh measurement and an explicit sign-off covering the still-open
question. The detector's job is to catch a payload that accidentally ships
`node_modules`, a build cache or source maps rather than to freeze the app's
growth. The component report shows the dominant term: roughly 103 MiB of
*unminified* `.next/server` chunks — minifying the compile pass is the real
size work available here and is tracked separately.

*(2026-10-03 history.)* The installer gate was 175 MiB and the unpacked
payload's runaway detector was 620 MiB, raised from 600 MiB when the AEC
document-control wave took the traced runtime to 600.6 MiB against 0.2 MiB of
headroom.

The uploaded installer artifact is 136,405,815 bytes as a GitHub artifact and
has digest
`sha256:b6aa7459191c4f59b47532594e94a5da61f19a0eaf6dc1afcd7019f52c2ceb93`.
The run also proved that exactly one executable Windows PostgreSQL payload was
present, no foreign-OS payload was packaged, and the installed app retained its
instance and database across the second launch.

GitHub's `windows-latest` hosted image is a clean Windows Server runner, not a
retail Windows 11 VM. The standard-user NSIS/runtime path is accepted there,
but a final signed-build check on a clean Windows 11 machine with the target
network adapters, firewall/UAC policy, printers, and phone certificate
onboarding remains a release acceptance step.

`npm run desktop:size` (or the Electron `size` script after packaging) writes a
Markdown report with component and largest-path measurements.

### PR #1036: compact live client-reference manifests, not the size gate

The Windows build of `a56634c` ([run 39402083005](https://github.com/hamidnoshady/biza-miz/actions/runs/39402083005))
passed installer/runtime acceptance but failed the final unpacked budget:
677,253,373 bytes (645.879 MiB) against **644 MiB**; its installer remained
165.6 MiB against **175 MiB**. Check annotations attributed **94.55 MiB in
1,238 files** to Next's client-reference manifests. Next emits these JSON-shaped
JavaScript objects for both pages and API route handlers; new client boundaries
and routes amplify the repeated mapping metadata.

Desktop staging now compacts **only** `*_client-reference-manifest.js` under
`.desktop-runtime/.next/server/app`, using the existing build-time esbuild
syntax/whitespace printer (no identifier mangling). This removes redundant
quoted property syntax and long boolean literals. Each generated script is
evaluated before and after in the same fresh-VM model used by Next; its entire
JSON payload must match or packaging fails. No manifest, client mapping, CSS or
chunk path is removed, including API manifests used by `use cache`. All other
runtime files and the original `.next/standalone` web build remain untouched.
The staging log and `runtime-build.json.clientManifests` record exact before/after
bytes. Regression tests also load the results with the pinned Next manifest
loader. Compaction itself changed neither Windows budget. The later merge of
`main` (7d31bf30) retains main's independently adopted #1029 cap of **646 MiB
unpacked / 175 MiB installer**, without a further budget change here. The 644 MiB
failure above is historical. The next packaged Windows CI run must confirm the
merged head's installed size and runtime acceptance.

Local verification: 51 desktop/manifest/size tests passed, plus changed-file
ESLint, JS syntax checks and the new test's focused TypeScript check. A small
production fixture built with the pinned Next 15.5.25, the real root layout and
notification bell produced three manifests: **24,529 → 21,718 bytes (11.46%)**.
After compaction, Node 24 served its page and API with HTTP 200 and all ten
referenced client scripts remained accessible. This is representative smoke
coverage, **not** a measurement of the full Windows package. Full-repository
production compilation and TypeScript checking exceeded this sandbox's memory
limits; their CI checks remain required.

## Backups, printing, and updates

The existing backup UI and print connector remain product capabilities.
However, a packaged release must include PostgreSQL 16-compatible `pg_dump` and
`pg_restore` plus their required DLLs before packaged physical backup/restore
can be claimed. Do not substitute old PostgreSQL 13/14 clients or download an
unverified archive during CI.

Desktop updates are manual in this release. Removed Docker-era update paths
must not be restored, and no downloaded executable/image may run without a
signed, integrity-verified update design with backup and rollback.

## Uninstall and recovery

Use Windows **Installed apps** to uninstall. App data remains by default. To
perform an intentional destructive reset, first create and verify a compatible
backup, uninstall, and remove the Bizamiz `userData` directory manually.
Never delete the data directory as part of a routine upgrade or reinstall.

After such a reset there are two ways back, both on the first-run screen:

- **«اتصال کسب‌وکار موجود»** — pair with a fresh code from the cloud panel. The
  new install is seeded from the cloud; anything the old install never managed
  to push is not in the cloud and is not brought back.
- **«بازگردانی از فایل پشتیبان»** — upload the `.dump`/`.dump.enc` taken before
  the reset (see [backup-restore.md](backup-restore.md) §A2). Then restart,
  sign in with the old account, and use «ترمیم / اتصال دوباره» on the desktop
  panel so the restored install pushes its pending events to the cloud.
