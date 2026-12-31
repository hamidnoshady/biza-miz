/**
 * Custom server (Phase 4): wraps Next.js's request handler with a plain
 * `http.Server` so we can also accept WebSocket upgrades on `/ws` for live
 * sync between the cashier, waiter app, KDS, and floor plan. `npm run build`
 * still uses plain `next build`; only `dev`/`start` go through this file.
 *
 * Other upgrade requests (e.g. Next's dev-mode HMR websocket) are handed off
 * to Next's own upgrade handler so `next dev` keeps working normally.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "http";
import { createServer as createHttpsServer } from "https";
import fs from "fs";
import path from "path";
import type { Duplex } from "stream";
import { WebSocketServer } from "ws";

const port = Number(process.env.PORT) || 3000;
const dev = process.env.NODE_ENV !== "production";

if (!dev && !process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
  // `next build` positively selects the production config and writes it into
  // this traced manifest. Next's generated standalone server sets the same
  // variable before loading `next`; our WebSocket-aware custom server must do
  // likewise. Without it, Next tries to reload next.config.ts and its untraced
  // build-only webpack package, so a packaged desktop cannot start.
  const requiredFilesPath = path.join(process.cwd(), ".next", "required-server-files.json");
  const requiredFiles = JSON.parse(fs.readFileSync(requiredFilesPath, "utf8")) as { config?: unknown };
  if (!requiredFiles.config) throw new Error(`${requiredFilesPath} contains no standalone Next config`);
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(requiredFiles.config);
}

// `require`, not `import`: Next's own require-hook (which wires up the
// AsyncLocalStorage polyfill app-render needs) only runs on a CJS require of
// the package; importing it as an ESM module under tsx skips that hook and
// crashes on first render ("AsyncLocalStorage accessed in runtime where it
// is not available").
// A custom server does not execute Next's generated standalone/server.js,
// which normally injects this already-resolved config. Without it, Next tries
// to load its build-time webpack hook; that can appear to work in a source
// checkout by falling through to the parent development node_modules, then
// fail in the positively staged installer where that parent correctly does
// not exist. Read the generated runtime metadata before constructing Next.
if (process.env.NODE_ENV === "production" && !process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
  try {
    const metadata = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), ".next", "required-server-files.json"), "utf8"),
    ) as { config?: { output?: string } };
    if (metadata.config?.output === "standalone") {
      process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(metadata.config);
    }
  } catch {
    // Non-standalone/custom production deployments keep Next's normal config
    // discovery behavior and receive its normal error if configuration fails.
  }
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const next = require("next") as typeof import("next").default;

const app = next({ dev });
const handle = app.getRequestHandler();

/** Parse an HTTP request target without Node's deprecated, non-standard url.parse(). */
function parseRequestUrl(value: string) {
  const url = new URL(value, "http://localhost");
  const query: Record<string, string | string[]> = {};
  for (const [key, item] of url.searchParams) {
    const existing = query[key];
    query[key] = existing === undefined ? item : Array.isArray(existing) ? [...existing, item] : [existing, item];
  }
  return {
    auth: null,
    hash: url.hash || null,
    host: null,
    hostname: null,
    href: value,
    path: `${url.pathname}${url.search}`,
    pathname: url.pathname,
    port: null,
    protocol: null,
    query,
    search: url.search || null,
    slashes: null,
  };
}

app.prepare().then(async () => {
  // Loaded dynamically, and only after prepare(): src/lib/auth.ts pulls in
  // next/server + next/headers, and importing those before Next's own
  // server bootstrap has run (inside prepare()) caches a broken internal
  // AsyncLocalStorage stub that then breaks every page render.
  const { SESSION_COOKIE, resolveSessionFromToken } = await import("./src/lib/auth");
  const { registerConnection, resolveRealtimeScope } = await import("./src/lib/realtime");
  // Pure, dependency-free host parsing — safe to load here alongside the rest.
  const { websocketOriginAllowed } = await import("./src/lib/host");
  type HostEnv = import("./src/lib/host").HostEnv;
  // Issue #1003 — the `/ws` upgrade decisions and liveness, and the peer
  // address the rate limiter falls back on when nothing is forwarded.
  const {
    REALTIME_HEARTBEAT_MS,
    REALTIME_MAX_PAYLOAD_BYTES,
    authorizeRealtimeUpgrade,
    createRealtimeHeartbeat,
    rejectUpgrade,
  } = await import("./src/lib/realtime-upgrade");
  const { PEER_ADDRESS_HEADER, normalizePeerAddress } = await import("./src/lib/rate-limit");
  const { runRollupSyncTick } = await import("./src/lib/rollup-service");
  const { ROLLUP_SYNC_INTERVAL_MS } = await import("./src/lib/rollup");
  const { runBackupTick, runTenantSnapshotTick } = await import("./src/lib/backup-service");
  const { BACKUP_TICK_INTERVAL_MS } = await import("./src/lib/backup");
  const {
    runServerSyncTick,
    SERVER_SYNC_INTERVAL_MS,
    runCentralSyncMaintenanceTick,
    CENTRAL_SYNC_MAINTENANCE_INTERVAL_MS,
  } = await import("./src/lib/server-sync");
  const { runCloudExceptionRelayTick, CLOUD_EXCEPTION_RELAY_INTERVAL_MS } = await import("./src/lib/cloud-exception-relay");
  const { assertRlsEffective, closeDatabasePool, getPool } = await import("./src/lib/db");
  const { deploymentRole, describeDeploymentRole } = await import("./src/lib/deployment-role");
  const { runWebsiteBillingTick, WEBSITE_BILLING_TICK_INTERVAL_MS } = await import("./src/lib/website/billing-service");
  const {
    runMediaBillingTick,
    runMediaTrashPurgeTick,
    runMediaOrphanReconcileTick,
    MEDIA_ORPHAN_RECONCILE_INTERVAL_MS,
  } = await import("./src/lib/media-service");
  const {
    runSubscriptionRenewalTick,
    SUBSCRIPTION_RENEWAL_TICK_INTERVAL_MS,
  } = await import("./src/lib/subscription-service");
  const { runAiProactiveTick, AI_PROACTIVE_TICK_INTERVAL_MS } = await import("./src/lib/ai-proactive-service");
  const {
    runPlatformCompanyBillingTick,
    runPlatformCompanyMaintenanceTick,
    PLATFORM_COMPANY_BILLING_TICK_MS,
    PLATFORM_COMPANY_MAINTENANCE_TICK_MS,
  } = await import("./src/lib/platform-company-billing");
  const { runWooCommerceSyncTick, WOO_SYNC_TICK_INTERVAL_MS } = await import("./src/lib/integrations/outbox-service");
  const { runQueueRetentionTick, QUEUE_RETENTION_TICK_INTERVAL_MS } = await import(
    "./src/lib/integrations/queue-retention"
  );
  const { runSignupRetentionTick, SIGNUP_RETENTION_TICK_INTERVAL_MS } = await import(
    "./src/lib/iam/signup-retention"
  );
  const { runWebsiteSyncTick, WEBSITE_SYNC_TICK_INTERVAL_MS } = await import("./src/lib/website/sync-service");
  const { runCrmScoringTick, CRM_SCORING_TICK_INTERVAL_MS } = await import(
    "./src/lib/crm-scoring-freshness"
  );
  const { runCmsControlTick } = await import("./src/lib/cms/platform-sync");
  const { inPlatformScope } = await import("./src/lib/cms/platform-control-service");
  const { runHolooSyncTick, HOLOO_SYNC_TICK_INTERVAL_MS } = await import("./src/lib/integrations/holoo/pull-service");
  const { runHolooPushTick, HOLOO_PUSH_TICK_INTERVAL_MS } = await import("./src/lib/integrations/holoo/push-service");
  const { runHolooReconciliationTick, HOLOO_RECONCILIATION_TICK_INTERVAL_MS } = await import("./src/lib/integrations/holoo/reconciliation-service");
  const { runNotificationTick, NOTIFICATION_TICK_INTERVAL_MS } = await import("./src/lib/notifications-service");
  const {
    runLowStockScanTick,
    LOW_STOCK_SCAN_INTERVAL_MS,
    runAecOverdueScanTick,
    AEC_OVERDUE_SCAN_INTERVAL_MS,
    runKitchenAgingScanTick,
    KITCHEN_AGING_SCAN_INTERVAL_MS,
  } = await import("./src/lib/notification-scans");
  // OpenObserve integration (docs/deployment/openobserve.md): taps console.* and
  // records errors/slow requests. No-op unless OPENOBSERVE_URL +
  // OPENOBSERVE_USER/PASSWORD are set — an install without a collector
  // boots exactly as before.
  const { installObservability, shipHttpEvent, flushObservability } = await import("./src/lib/observability");
  installObservability();

  // A dropped client connection must never take the POS down.
  //
  // `[Error: aborted] { code: 'ECONNRESET' }` is what Node emits when a
  // browser navigates away, a waiter's tablet leaves wifi, or the platform
  // edge recycles an idle keep-alive socket mid-response. Nothing in the
  // request pipeline owns that error — Next's handler has already returned —
  // so it lands on `uncaughtException`, where the default behaviour (and the
  // observability tap's flush-and-exit) killed the container. Production logs
  // showed the till going down at 23:23 for exactly this reason.
  //
  // Registering a listener here is also what stops Node's default fatal
  // handler from firing at all, so this must be installed unconditionally —
  // installObservability() above is a no-op when no collector is configured.
  const { isBenignNetworkError } = await import("./src/lib/network-errors");

  // Disconnects are normal transport lifecycle events (including managed-edge
  // health probes), not actionable application warnings. Handle them at the
  // stream/socket boundary but keep production logs for actual failures.

  process.on("uncaughtException", (error) => {
    if (isBenignNetworkError(error)) return;
    // Anything else is a real bug: print it and let the platform restart us
    // rather than serve from a process in an unknown state.
    console.error("> FATAL: uncaughtException:", error);
    void flushObservability().finally(() => process.exit(1));
  });

  process.on("unhandledRejection", (reason) => {
    if (isBenignNetworkError(reason)) return;
    console.error("> unhandledRejection:", reason);
  });

  const { assertSecurePosture } = await import("./src/lib/deployment-posture");
  assertSecurePosture(deploymentRole(), process.env.BIND_ADDR ?? "0.0.0.0", process.env.ALLOW_INSECURE_LAN === "1");

  // Phase 12: tenant isolation is enforced by Postgres row-level security,
  // which superusers and BYPASSRLS roles ignore outright — silently, with no
  // error to notice. Refuse to serve production traffic in that state; in
  // development this only warns (see assertRlsEffective).
  const { isDemoDeployment, requireDemoDeployment } = await import("./src/lib/demo-session-credentials");
  const demoDeployment = isDemoDeployment();
  if (demoDeployment) {
    const { assertDemoDatabase } = await import("./src/lib/demo-database");
    await assertDemoDatabase(getPool(), requireDemoDeployment());
  }
  await assertRlsEffective();

  // #1572 follow-up — name the saved business from the database this backend
  // already holds, before the first health probe can answer. A profile enrolled
  // before the identity file existed (or a legacy install imported into one)
  // never pairs again, so startup is the only place it gets named. Published
  // before `listen` so the desktop shell's own read after readiness sees it,
  // and best-effort so no metadata gap can stop the app from starting.
  const { publishStartupBusinessIdentity } = await import("./src/lib/desktop-identity-file");
  try {
    const startupIdentity = await publishStartupBusinessIdentity();
    if (startupIdentity.published) {
      console.log("> desktop business identity: published");
    } else if (startupIdentity.reason !== "not_desktop") {
      console.log(`> desktop business identity: ${startupIdentity.reason}`);
    }
  } catch (error) {
    console.warn("> desktop business identity could not be published:", error);
  }

  // Keep every scheduled job handle so a deploy can stop future work before
  // draining the HTTP server and database pool. The callbacks already catch
  // and log their own failures; this helper only owns their lifecycle.
  const backgroundTimers = new Set<NodeJS.Timeout>();
  const backgroundTasks = new Set<Promise<void>>();
  const runtimeRole = deploymentRole();
  const scheduleBackgroundTick = (
    tick: () => unknown | Promise<unknown>,
    intervalMs: number,
    initialDelayMs: number,
  ) => {
    // Demo workers are started separately and only run explicitly selected jobs.
    if (demoDeployment) return;

    const run = () => {
      const task: Promise<void> = Promise.resolve()
        .then(tick)
        .then(() => undefined)
        .catch((error) => console.error("unexpected background tick failure:", error))
        .finally(() => backgroundTasks.delete(task));
      backgroundTasks.add(task);
    };

    const interval = setInterval(run, intervalMs);
    interval.unref();
    backgroundTimers.add(interval);

    const initial = setTimeout(() => {
      backgroundTimers.delete(initial);
      run();
    }, initialDelayMs);
    initial.unref();
    backgroundTimers.add(initial);
  };
  const scheduleSiteTick = (tick: () => unknown | Promise<unknown>, intervalMs: number, initialDelayMs: number) => {
    if (runtimeRole === "site") scheduleBackgroundTick(tick, intervalMs, initialDelayMs);
  };
  const scheduleCentralTick = (tick: () => unknown | Promise<unknown>, intervalMs: number, initialDelayMs: number) => {
    if (runtimeRole === "central") scheduleBackgroundTick(tick, intervalMs, initialDelayMs);
  };

  // Phase 9: push this location's daily rollup to the configured central
  // server. A tick that can't reach central just records the error and the
  // next one retries the widened window — that's the offline catch-up story.
  const rollupTick = () =>
    runRollupSyncTick().catch((err) => console.error("rollup sync tick failed:", err));
  scheduleSiteTick(rollupTick, ROLLUP_SYNC_INTERVAL_MS, 30_000);

  // Phase 10 + issue #807: scheduled tenant backups, on a role-specific worker.
  //
  // The two deployment roles back a tenant up in two different ways, and the
  // audit's critical finding was that one generic tick let the *physical*
  // worker — a privileged whole-database `pg_dump` — run on central, where it
  // captures every other tenant too. So the workers are separate and each is
  // gated on the role *here*, at startup, in addition to the server-side guard
  // inside backup-service:
  //
  //   site     → `runBackupTick`          physical `pg_dump` of the local DB
  //   central  → `runTenantSnapshotTick`  logical, RLS-scoped tenant snapshots
  //
  // Neither worker depends on UI state, feature flags or business config for
  // this boundary — only on the process's own resolved deployment role.
  const siteBackupTick = () =>
    runBackupTick().catch((err) => console.error("backup tick failed:", err));
  scheduleSiteTick(siteBackupTick, BACKUP_TICK_INTERVAL_MS, 45_000);

  const tenantSnapshotTick = () =>
    runTenantSnapshotTick().catch((err) => console.error("tenant snapshot tick failed:", err));
  scheduleCentralTick(tenantSnapshotTick, BACKUP_TICK_INTERVAL_MS, 45_000);

  // Migration 0132: the platform's own whole-database backup, on the schedule the
  // super-admin set in the console. Deliberately a second timer rather than a
  // step inside runBackupTick: the tenant loop is per-business and skips anything
  // whose own backup is disabled, and a deployment whose businesses all have
  // backups switched off must still be backed up — that install is exactly the
  // one where the operator's copy is the only copy. Central-only by design: a
  // site's own local dump is the site worker above.
  const { runPlatformBackupTick } = await import("./src/lib/platform-backup-service");
  const platformBackupTick = () =>
    runPlatformBackupTick().catch((err) => console.error("platform backup tick failed:", err));
  scheduleCentralTick(platformBackupTick, BACKUP_TICK_INTERVAL_MS, 60_000);

  // Issue #903 §7 — managed-backup billing. Two timers, because they settle
  // different things:
  //
  //   sample   hourly   the retained managed-cloud bytes that the byte-day meter
  //                     integrates, so a day's growth is actually observed;
  //   settle   daily    the completed UTC day's `backup.storage_byte_day` event
  //                     plus the legacy pre-charge reconciliation.
  //
  // Both are central-only: a site has no catalog, no wallet and no tenants. Each
  // job is idempotent by its own window/idempotency key and takes a distributed
  // lock, so two instances waking together produce one settlement and one busy.
  const {
    runBackupStorageSampleJob,
    runBackupStorageBillingJob,
    runBackupLegacyRefundJob,
    STORAGE_SAMPLE_INTERVAL_MS,
  } = await import("./src/lib/tenant-backup-billing-jobs");
  const backupStorageSampleTick = () =>
    runBackupStorageSampleJob().catch((err) => console.error("backup billing sample failed:", err));
  scheduleCentralTick(backupStorageSampleTick, STORAGE_SAMPLE_INTERVAL_MS, 90_000);

  const backupStorageSettleTick = () =>
    runBackupStorageBillingJob().catch((err) => console.error("backup billing settlement failed:", err));
  // Every day at a fixed offset hour is the intent; a daily interval achieves it
  // without a cron parser, and the job's own window is the completed UTC day, so
  // an extra early run settles nothing twice.
  scheduleCentralTick(backupStorageSettleTick, 24 * 60 * 60 * 1000, 5 * 60_000);

  const backupRefundTick = () =>
    runBackupLegacyRefundJob().catch((err) => console.error("backup refund reconciliation failed:", err));
  scheduleCentralTick(backupRefundTick, 24 * 60 * 60 * 1000, 8 * 60_000);

  // Issue #903 §12 — automated recovery drills. Until now `npm run backup:drill`
  // existed and nothing ran it, so "we can restore you" was a claim nobody
  // exercised. This tick walks the businesses that have a restorable logical
  // artifact and drills each one at most once a day (`runScheduledBackupDrills`
  // owns that idempotency through `tenant_backup_drills`), notifying the Owner
  // when a backup that exists does not open. Run on *every* role: a site install
  // protects itself too, and the drill proves exactly the chain that role would
  // have to walk on the day it needs the backup.
  const { runScheduledBackupDrills } = await import("./src/lib/tenant-backup-drills-job");
  const backupDrillTick = () =>
    runScheduledBackupDrills().catch((err) => console.error("backup drill failed:", err));
  scheduleBackgroundTick(backupDrillTick, 60 * 60 * 1000, 12 * 60_000);

  // Issue #903 §1/§7 — artifact lifecycle. Three passes, bounded per business:
  // verify the cloud copies that were registered `verifying` (nothing ever ran
  // that pass, so a cloud backup stayed unproven and unrestorable), reclaim the
  // staged local twin on a Cloud deployment (its managed-storage-only rule), and
  // expire what `retention_until` has retired. Runs on every role: a Local or
  // Hybrid device owns its own local retention, and a Cloud server is the only
  // place a managed object can be removed.
  const { runBackupLifecycleTick } = await import("./src/lib/tenant-backup-lifecycle");
  const backupLifecycleTick = () =>
    runBackupLifecycleTick().catch((err) => console.error("backup lifecycle tick failed:", err));
  scheduleBackgroundTick(backupLifecycleTick, 60 * 60 * 1000, 15 * 60_000);

  // Phase 11: bidirectional server-to-server sync (café laptop ←→ VPS). Each
  // tick pushes locally-born sync_events to the configured remote and pulls
  // the remote's events back, replaying both through the same idempotent
  // applySyncEvent() engine the client offline-queue uses. A tick that can't
  // reach the remote just records the error; the next tick resumes from the
  // stored high-water mark. Disabled unless a business has configured a
  // server-sync target (settings key server_sync.config).
  //
  // Migration 0190: one single-flight runner (a slow tick and the next timer
  // can no longer overlap), which a committed local change (Postgres NOTIFY)
  // or a central-side change (long-poll) wakes early — see sync-wake-service.
  const { createSyncRunner } = await import("./src/lib/sync-wake");
  const syncRunner = createSyncRunner(
    async () => {
      // Tracked like every scheduled job, so shutdown drains a woken run too.
      const task = runServerSyncTick();
      backgroundTasks.add(task);
      try {
        await task;
      } finally {
        backgroundTasks.delete(task);
      }
    },
    (err) => console.error("server-sync tick failed:", err),
  );
  const serverSyncTick = () => syncRunner.run();
  scheduleSiteTick(serverSyncTick, SERVER_SYNC_INTERVAL_MS, 20_000);
  const syncWakeAbort = new AbortController();
  if (!demoDeployment && runtimeRole === "site") {
    const { startSyncWakeListeners } = await import("./src/lib/sync-wake-service");
    startSyncWakeListeners({ onWake: (delayMs) => syncRunner.kick(delayMs), signal: syncWakeAbort.signal });
  }

  // The receiving half of that link: retry site events the central deferred
  // for a missing prerequisite, and expire abandoned pairing sessions. Without
  // it a deferred event was only retried when the site re-sent it, which
  // stalled that site's whole push queue behind it.
  const centralSyncTick = () =>
    runCentralSyncMaintenanceTick().catch((err) =>
      console.error("central sync maintenance tick failed:", err),
    );
  scheduleCentralTick(centralSyncTick, CENTRAL_SYNC_MAINTENANCE_INTERVAL_MS, 25_000);

  // Local/Hybrid Support and Bug Report are durable even when nobody leaves a
  // dashboard open: this site-process worker leases and retries the exception
  // outbox independently of browser connection-status polling.
  const cloudExceptionTick = () =>
    runCloudExceptionRelayTick().catch((err) => console.error("cloud-exception relay tick failed:", err));
  scheduleSiteTick(cloudExceptionTick, CLOUD_EXCEPTION_RELAY_INTERVAL_MS, 10_000);

  // Issue #974: Full Offline (`local`) site Cloud validation/business-refresh
  // worker and outbound-initiated Superadmin remote support relay. Strictly
  // separated from Hybrid `runServerSyncTick()` so operational POS/accounting
  // transactions are never replicated.
  const { runLocalActivationValidationTick } = await import("./src/lib/local-activation-site-service");
  const { runLocalSupportRelayTick } = await import("./src/lib/local-remote-support-service");
  const localValidationTick = () =>
    runLocalActivationValidationTick().catch((err) =>
      console.error("local-activation validation tick failed:", err),
    );
  scheduleSiteTick(localValidationTick, 60_000, 5_000);
  const localSupportRelayTick = () =>
    runLocalSupportRelayTick().catch((err) =>
      console.error("local-support relay tick failed:", err),
    );
  scheduleSiteTick(localSupportRelayTick, 12_000, 8_000);

  // Phase J removed the Phase 18 AI subscription renewal tick: the legacy
  // credit-subscription system (ai_business_billing / ai_credit_ledger /
  // ai_subscription_plans) it fed was retired by Phase B's wallet cutover, and
  // its tables are dropped in migration 0164. AI spend now debits the canonical
  // business wallet directly (ai-wallet-billing.ts), so there is no monthly
  // credit grant to schedule.

  // Phase 18b Wave 4: opt-in proactive AI jobs. The service enumerates
  // businesses only under the documented platform bypass and then wraps each
  // tenant's facts, credit reservation and output rows in withTenant.
  const aiProactiveTick = () =>
    runAiProactiveTick().catch((err) => console.error("proactive AI tick failed:", err));
  scheduleCentralTick(aiProactiveTick, AI_PROACTIVE_TICK_INTERVAL_MS, 75_000);

  // Phase 23 (issue #118): drain the WooCommerce stock/price outbox. The tick
  // enumerates active connections under the documented platform bypass, then
  // wraps each business's diff/push work in withTenant — the same shape as
  // every other background tick here.
  const wooSyncRunner = createSyncRunner(
    runWooCommerceSyncTick,
    (err) => console.error("woocommerce sync tick failed:", err),
  );
  const wooSyncTick = () => wooSyncRunner.run();
  scheduleCentralTick(wooSyncTick, WOO_SYNC_TICK_INTERVAL_MS, 10_000);

  // Issue #1077: delete finished WP/Woo queue rows past their retention (90 days
  // done, 180 days dead/failed). The exact hour never matters; pending,
  // processing, deferred and needs_review rows are never touched, and each
  // sweep leaves a payload-free summary in the integration audit log.
  const queueRetentionTick = () =>
    runQueueRetentionTick().catch((err) => console.error("queue retention tick failed:", err));
  scheduleCentralTick(queueRetentionTick, QUEUE_RETENTION_TICK_INTERVAL_MS, 180_000);

  // ESH-200 (#1385): signup proofs are a support record, not a customer
  // archive. This sweep marks long-expired live requests consumed and deletes
  // consumed rows after 30 days, leaving one redacted audit row per pass.
  const signupRetentionTick = () =>
    runSignupRetentionTick().catch((err) =>
      console.error("signup retention tick failed:", err),
    );
  scheduleCentralTick(signupRetentionTick, SIGNUP_RETENTION_TICK_INTERVAL_MS, 240_000);

  // Issue #866: taxpayer invoices. Central, like the Woo outbox: the books are
  // authoritative there. Each pass sends due records, inquires the ones awaiting
  // an answer, and recovers any send whose lease ran out (never by resending).
  const { runTaxInvoiceTick, TAX_INVOICE_TICK_INTERVAL_MS } = await import("./src/lib/tax-invoice-service");
  const taxInvoiceTick = () =>
    runTaxInvoiceTick().catch((err) => console.error("tax invoice tick failed:", err));
  scheduleCentralTick(taxInvoiceTick, TAX_INVOICE_TICK_INTERVAL_MS, 110_000);

  // Issue #1323 — recurring journal voucher templates. Each pass claims the
  // dates that have come due and creates *drafts* only; approval stays on the
  // existing manual-journal queue. Central, because the books are
  // authoritative there, and safe to run concurrently: the per-template lock
  // and the occurrence/draft unique keys make a second worker a no-op.
  const { runRecurringVoucherTick, RECURRING_VOUCHER_TICK_INTERVAL_MS } = await import(
    "./src/lib/recurring-voucher-tick"
  );
  const recurringVoucherTick = () =>
    runRecurringVoucherTick().catch((err) =>
      console.error("recurring voucher tick failed:", err),
    );
  scheduleCentralTick(recurringVoucherTick, RECURRING_VOUCHER_TICK_INTERVAL_MS, 95_000);

  // Issue #1321 — unlike recurring vouchers, this posts real journal entries.
  // Leave it off until the schedule schema and activation permissions are verified.
  if (process.env.PERIOD_ADJUSTMENTS_TICK_ENABLED === "1") {
    const { runPeriodAdjustmentTick, PERIOD_ADJUSTMENT_TICK_INTERVAL_MS } = await import(
      "./src/lib/period-adjustments-tick"
    );
    const periodAdjustmentTick = () =>
      runPeriodAdjustmentTick().catch((err) =>
        console.error("period adjustment tick failed:", err),
      );
    scheduleCentralTick(periodAdjustmentTick, PERIOD_ADJUSTMENT_TICK_INTERVAL_MS, 105_000);
  }

  // Issue #901 — campaign cashback. A live campaign's settled POS sales earn a
  // reward; the same pass takes back what a refund cancelled, releases holds
  // that ended and expires what lapsed. Central, like the books it posts to,
  // and safe to run twice: one entitlement per campaign+order, a
  // transaction-scoped campaign lock around the budget decision, and the
  // append-only event keys make a second pass a no-op rather than a second
  // reward.
  const { runGrowthRewardTick, GROWTH_REWARD_TICK_INTERVAL_MS } = await import(
    "./src/lib/campaign-reward-service"
  );
  const growthRewardTick = () =>
    runGrowthRewardTick().catch((err) => console.error("growth reward tick failed:", err));
  scheduleCentralTick(growthRewardTick, GROWTH_REWARD_TICK_INTERVAL_MS, 60_000);

  // Phase 38 (issue #381): push product/stock/price changes to the business's
  // website through website_outbox — the WooCommerce tick's shape exactly
  // (bypass to enumerate, withTenant per business, one business's failure
  // never stops the next). A site that is down simply grows its queue.
  const websiteSyncTick = () =>
    runWebsiteSyncTick().catch((err) => console.error("website sync tick failed:", err));
  scheduleCentralTick(websiteSyncTick, WEBSITE_SYNC_TICK_INTERVAL_MS, 100_000);

  // Issue #894 (§6f): tell Torob which pages changed, so it re-fetches them
  // sooner than a crawl would. Central, like the other outboxes, and the same
  // shape: bypass to enumerate enabled+authorized shops, withTenant per business,
  // one shop's failure never stopping the next. The tick fills and drains in one
  // pass; a shop with nothing due costs one query and no HTTP call.
  const { runTorobWebhookTick, TOROB_WEBHOOK_TICK_INTERVAL_MS } = await import(
    "./src/lib/torob/webhook-service"
  );
  const torobWebhookTick = () =>
    runTorobWebhookTick().catch((err) => console.error("torob webhook tick failed:", err));
  scheduleCentralTick(torobWebhookTick, TOROB_WEBHOOK_TICK_INTERVAL_MS, 115_000);

  // Migration 0157: keep RFM scores fresh. RFM is a whole-population quintile
  // calculation, so it can never run on the checkout path — a busy Friday
  // would make the till wait on a full scan of every customer and every order,
  // and a failure in a reporting calculation would fail the sale itself.
  // Instead, checkout marks the business dirty (one row) and this tick does
  // the scanning. It also rescores daily regardless of activity, because
  // recency decays with the calendar: a shop closed for Nowruz must not return
  // to scores frozen at the moment it shut.
  const crmScoringTick = () =>
    runCrmScoringTick().catch((err) => console.error("CRM scoring tick failed:", err));
  scheduleBackgroundTick(crmScoringTick, CRM_SCORING_TICK_INTERVAL_MS, 120_000);

  // Issue #1041: settle each active service's elapsed enabled seconds against
  // the business wallet at its versioned hourly tariff, then run any retention
  // purge whose customer-disable deadline has actually expired. Both halves
  // re-check their own state under a row lock, so a restart or a second worker
  // produces duplicates, never a second debit or deletion.
  const { runServiceActivationTick, SERVICE_ACTIVATION_TICK_INTERVAL_MS } = await import(
    "./src/lib/service-activation/tick"
  );
  const serviceActivationTick = () =>
    runServiceActivationTick().catch((err) =>
      console.error("service activation tick failed:", err),
    );
  scheduleCentralTick(serviceActivationTick, SERVICE_ACTIVATION_TICK_INTERVAL_MS, 135_000);

  // Migration 0138: a platform website's monthly fee. The service reads the
  // due list under the platform bypass and charges each business inside
  // `withTenant`; a wallet that cannot cover the renewal marks the
  // subscription past_due and leaves the site serving — cutting a shopfront
  // off from a cron is not this tick's decision to make.
  const websiteBillingTick = () =>
    runWebsiteBillingTick().catch((err) => console.error("website billing tick failed:", err));
  scheduleCentralTick(websiteBillingTick, WEBSITE_BILLING_TICK_INTERVAL_MS, 90_000);

  // Migration 0176 — the platform plan's own renewal. Same shape as the
  // website tick: the due list is read under the platform bypass, each
  // business's renewal runs inside withTenant, and idempotency is the
  // invoice's UNIQUE (business_id, reference) claim — a retried tick can
  // never bill the same period twice. Only auto-renew subscriptions are
  // touched; the migration backfilled every existing business with
  // auto_renew off, so nobody is charged who never opted in.
  const subscriptionRenewalTick = () =>
    runSubscriptionRenewalTick().catch((err) => console.error("subscription renewal tick failed:", err));
  scheduleCentralTick(subscriptionRenewalTick, SUBSCRIPTION_RENEWAL_TICK_INTERVAL_MS, 65_000);

  // Platform-company ledger bridge: source changes are already committed to a
  // transactional outbox; this worker only performs idempotent tenant-scoped
  // posting and leaves failures visible for authorized reconciliation/retry.
  const platformCompanyBillingTick = () =>
    runPlatformCompanyBillingTick().catch((err) => console.error("platform company billing tick failed:", err));
  scheduleCentralTick(platformCompanyBillingTick, PLATFORM_COMPANY_BILLING_TICK_MS, 70_000);

  // Housekeeping for the same feature: prune redeemed and long-expired company
  // handoff tokens. Central only, like the posting tick it sits beside — a site
  // or desktop process has no business deleting another realm's credentials,
  // and the audit trail of who opened what lives in platform_audit_log.
  const platformCompanyMaintenanceTick = () =>
    runPlatformCompanyMaintenanceTick().catch((err) =>
      console.error("platform company maintenance tick failed:", err),
    );
  scheduleCentralTick(platformCompanyMaintenanceTick, PLATFORM_COMPANY_MAINTENANCE_TICK_MS, 140_000);

  // Migration 0149: the media library's daily storage charge. The tick runs
  // hourly but the charge is claimed once per (business, local Tehran day) —
  // a UNIQUE row per day, ON CONFLICT DO NOTHING — so the hour it fires in
  // never matters and a restart never double-bills. A wallet that cannot
  // cover today rolls the claim back and is retried tomorrow; the library
  // keeps serving either way, the same "never cut off from a cron" rule as
  // the website tick above.
  const mediaBillingTick = () =>
    runMediaBillingTick().catch((err) => console.error("media billing tick failed:", err));
  scheduleCentralTick(mediaBillingTick, WEBSITE_BILLING_TICK_INTERVAL_MS, 95_000);

  // Phase 2 (media library trash): purge assets that have sat in the trash
  // longer than MEDIA_TRASH_RETENTION_DAYS. Runs on the same hourly cadence
  // as the billing tick — the exact hour never matters, only that a business
  // which soft-deleted something a month ago eventually has it, and its
  // stored bytes, actually removed.
  const mediaTrashPurgeTick = () =>
    runMediaTrashPurgeTick().catch((err) => console.error("media trash purge tick failed:", err));
  scheduleBackgroundTick(mediaTrashPurgeTick, WEBSITE_BILLING_TICK_INTERVAL_MS, 97_000);

  // Issue #926 (P1.7): read-only scheduled orphan detection against object
  // storage. Persists scan status, orphan counts, bytes and oldest timestamp
  // into `platform_media_orphan_scans` for Superadmin visibility; never deletes
  // objects automatically (destructive cleanup always requires explicit backup
  // confirmation via `/api/platform/media/reconcile` or `--apply --backup-confirmed`).
  const mediaOrphanReconcileTick = () =>
    runMediaOrphanReconcileTick().catch((err) => console.error("media orphan reconcile tick failed:", err));
  scheduleCentralTick(mediaOrphanReconcileTick, MEDIA_ORPHAN_RECONCILE_INTERVAL_MS, 102_000);

  // Migration 0139: the website platform's control plane. Two jobs in one tick —
  // refresh the mirror of every site on eshobe-cms (on the operator's configured
  // interval, so the console's report answers from one local query and keeps
  // answering when the CMS is unreachable), and poll the CMS's own event feed into
  // OpenObserve so its site changes, orders, failed gateway self-tests and issued
  // keys are readable beside this deployment's own logs.
  //
  // Both halves are opt-in and default off (`mirror_enabled`,
  // `log_shipping_enabled`), so a deployment with no CMS makes no network call at
  // all: a migration must not turn a POS into an HTTP client for a service it has
  // never heard of. It runs under the platform bypass because there is no session
  // to derive a tenant from and none of the three tables is tenant data.
  const cmsControlTick = () =>
    inPlatformScope(() => runCmsControlTick()).catch((err) =>
      console.error("cms control tick failed:", err),
    );
  scheduleCentralTick(cmsControlTick, 5 * 60_000, 110_000);

  // Phase 26 (issue #125) Wave 7: mirror Holoo base data for companion-mode
  // businesses. Polling (Holoo cannot call back), gated on holoo_companion,
  // enumerating under the platform bypass and re-entering each business with
  // withTenant — the same shape as the WooCommerce tick above.
  const holooSyncTick = () =>
    runHolooSyncTick().catch((err) => console.error("holoo sync tick failed:", err));
  scheduleCentralTick(holooSyncTick, HOLOO_SYNC_TICK_INTERVAL_MS, 120_000);

  // Phase 26 Wave 8: drain the Holoo push outbox (sales/receipts/purchases)
  // with the same backoff/dead-letter policy, web_service preferred and the
  // guarded direct_sql fallback.
  const holooPushTick = () =>
    runHolooPushTick().catch((err) => console.error("holoo push tick failed:", err));
  scheduleCentralTick(holooPushTick, HOLOO_PUSH_TICK_INTERVAL_MS, 150_000);

  // Phase 26 Wave 9: nightly reconciliation of the shadow books against Holoo.
  const holooReconciliationTick = () =>
    runHolooReconciliationTick().catch((err) => console.error("holoo reconciliation tick failed:", err));
  scheduleCentralTick(holooReconciliationTick, HOLOO_RECONCILIATION_TICK_INTERVAL_MS, 180_000);

  // Phase 35: drain the notification outbox and push to each recipient's
  // devices. Producers only enqueue — a cashier closing their till must never
  // wait on a push service — so this tick is the only thing that sends. It
  // enumerates businesses with pending rows under the documented platform
  // bypass and wraps each one's fan-out in withTenant, like every tick above.
  // The shortest interval here on purpose: a notification that arrives ten
  // minutes late is one the person has already found out about another way.
  const notificationTick = () =>
    runNotificationTick().catch((err) => console.error("notification tick failed:", err));
  scheduleCentralTick(notificationTick, NOTIFICATION_TICK_INTERVAL_MS, 25_000);

  // Phase 35: the one notification producer that has to scan rather than be
  // told. Stock leaves an item through six different paths, so "is this item
  // below its reorder level" is a property of the level, not of any one of
  // them — see src/lib/notification-scans.ts. Much slower than the delivery
  // tick above because a reorder level is a "order more this week" signal.
  const lowStockScan = () =>
    runLowStockScanTick().catch((err) => console.error("low-stock scan failed:", err));
  scheduleBackgroundTick(lowStockScan, LOW_STOCK_SCAN_INTERVAL_MS, 120_000);

  // Issue #799 §29 (Wave 6): the two constructed-world reminders, «RFI overdue»
  // and «submittal overdue». Same reason as low stock for scanning rather than
  // being told — a record becomes overdue by the passage of a date, not by a
  // write — and the same engine for delivering it, per the issue's own rule.
  const aecOverdueScan = () =>
    runAecOverdueScanTick().catch((err) => console.error("AEC overdue scan failed:", err));
  scheduleBackgroundTick(aecOverdueScan, AEC_OVERDUE_SCAN_INTERVAL_MS, 240_000);

  // Issue #1047 — kitchen ticket age is also a fact the passage of time creates.
  // One minute matches the KDS's own age redraw, so the shared notification and
  // the screen cannot disagree about when "approaching" began. The scan is a
  // no-op for trades without the kitchen module.
  const kitchenAgingScan = () =>
    runKitchenAgingScanTick().catch((err) => console.error("kitchen aging scan failed:", err));
  scheduleBackgroundTick(kitchenAgingScan, KITCHEN_AGING_SCAN_INTERVAL_MS, 50_000);

  // Phase 37: drain the SMS/email marketing outbox. Producers only enqueue —
  // an owner clicking "send" must never wait on (or fail because of) an SMTP or
  // Kavenegar round trip. This tick is the only thing that sends: it enumerates
  // businesses with ready rows under the documented platform bypass and wraps
  // each business's drain in withTenant, like every other tick here. It also
  // swallows its own errors (a provider outage must not take down a request).
  const { runMessagingTick, MESSAGE_TICK_INTERVAL_MS } = await import(
    "./src/lib/message-outbox-service"
  );
  const messagingTick = () =>
    runMessagingTick().catch((err) => console.error("messaging tick failed:", err));
  scheduleCentralTick(messagingTick, MESSAGE_TICK_INTERVAL_MS, 35_000);

  // #1088: only the central runtime drains committed CRM appointment events.
  const { runCrmAppointmentReminderTick, APPOINTMENT_NOTICE_INTERVAL_MS } = await import(
    "./src/lib/crm-appointment-reminders"
  );
  scheduleCentralTick(runCrmAppointmentReminderTick, APPOINTMENT_NOTICE_INTERVAL_MS, 45_000);

  // Issue #902: keep each business's managed SMS account in step with its
  // Growth entitlement. The pass re-derives eligibility from the canonical
  // resolver every time, so activating Growth provisions a child, lapsing it
  // suspends one, and reactivation recovers it — all without a provider call
  // ever running inside a tenant request. Idempotent by construction: the
  // queue's partial unique index allows one open job per business and kind.
  const { runKavenegarManagedServiceTick } = await import(
    "./src/lib/kavenegar/provisioning-service"
  );
  const kavenegarManagedTick = () =>
    runKavenegarManagedServiceTick().catch((err) =>
      console.error("kavenegar managed-service tick failed:", err),
    );
  scheduleCentralTick(kavenegarManagedTick, 60_000, 65_000);

  // Issue #902: keep the children funded, and prove the provider's balance
  // against our own journal. Both passes are bounded and use the same
  // privileged adapter; neither runs in a request. The funding pass reads the
  // master's own credit from the provider (plan §9 item 4), so a configured
  // floor is a real guard rather than a switch that silently stops funding.
  const [{ runManagedFundingTick }, { runManagedReconciliationSweep }] = await Promise.all([
    import("./src/lib/kavenegar/pricing-service"),
    import("./src/lib/kavenegar/reconciliation-service"),
  ]);
  const kavenegarFundingTick = () => runManagedFundingTick();
  scheduleCentralTick(
    () => kavenegarFundingTick().catch((err) => console.error("kavenegar funding tick failed:", err)),
    15 * 60_000,
    5 * 60_000,
  );
  const kavenegarReconciliationTick = async () => {
    const result = await runManagedReconciliationSweep();
    if (result.drifted > 0) {
      console.error(`kavenegar reconciliation: ${result.drifted} drifted account(s)`);
    }
  };
  scheduleCentralTick(
    () =>
      kavenegarReconciliationTick().catch((err) =>
        console.error("kavenegar reconciliation tick failed:", err),
      ),
    6 * 60 * 60_000,
    10 * 60_000,
  );

  // The resolved role, not the raw variable (#1004). `runtimeRole` is what
  // `describeDeploymentRole()` logs and what `assertSecurePosture` enforced: it
  // falls back to inference when DEPLOYMENT_ROLE is unset, and it trims and
  // lower-cases the value. Comparing the raw string here made a site whose role
  // came from inference (or was spelled " Site ") run the central CMS ticks.
  if (runtimeRole !== "site") {
    const { runCmsEntitlementOutboxTick } = await import("./src/lib/billing/entitlement/outbox-service");
    const cmsEntitlementTick = () =>
      runCmsEntitlementOutboxTick().catch((err) => console.error("cms entitlement tick failed:", err));
    scheduleCentralTick(cmsEntitlementTick, 60_000, 42_000);

    const { runCmsStoreOrderPollTick } = await import("./src/lib/cms/order-poll-service");
    const cmsStoreOrderPollTick = () =>
      runCmsStoreOrderPollTick().catch((err) => console.error("cms store order poll failed:", err));
    scheduleCentralTick(cmsStoreOrderPollTick, 60_000, 45_000);

    const { runCafeOrderStateDeliveryTick } = await import("./src/lib/cms/cafe-order-state-delivery");
    const cmsCafeOrderStateTick = () =>
      runCafeOrderStateDeliveryTick().catch(() => console.error("CMS café order-state delivery tick failed"));
    scheduleCentralTick(cmsCafeOrderStateTick, 15_000, 48_000);
  }

  // «ورود و خروج داده» — the platform data transfer engine (migration 0169).
  // Two ticks, for two genuinely different jobs.
  //
  // The import worker claims ONE queued job per tick (a conditional UPDATE, so
  // two app instances cannot take the same one) and performs it inside
  // withTenant. One at a time on purpose: an import can be minutes of work,
  // and a worker that drained the whole queue would starve every other
  // business behind whichever one uploaded fifty thousand rows. The queue is
  // also what keeps the UI non-blocking — the operator confirms and carries on
  // working while progress lands in the history.
  const { runImportQueueTick, IMPORT_TICK_INTERVAL_MS } = await import(
    "./src/lib/data-transfer/import-service"
  );
  const importQueueTick = () =>
    runImportQueueTick().catch((err) => console.error("data import tick failed:", err));
  scheduleBackgroundTick(importQueueTick, IMPORT_TICK_INTERVAL_MS, 40_000);

  // Reconciliation progress for those imports. A populated tenant's file is
  // staged for review rather than applied blindly; this tick approves the safe
  // half, resumes an interrupted apply and queues the job once the run is
  // applied, so a migration cannot sit in `ready` forever waiting for somebody
  // to find the review screen.
  const { runImportReconciliationTick, RECONCILIATION_TICK_INTERVAL_MS } = await import(
    "./src/lib/data-transfer/reconciliation-worker"
  );
  const reconciliationTick = () =>
    runImportReconciliationTick().catch((err) =>
      console.error("data reconciliation tick failed:", err),
    );
  scheduleBackgroundTick(reconciliationTick, RECONCILIATION_TICK_INTERVAL_MS, 55_000);

  // Scheduled exports («فروش روزانه»، «مشتریان هفتگی»، «حسابداری ماهانه») plus
  // the retention sweep that drops the stored bytes of expired exports. Five
  // minutes is fine granularity for an hourly schedule and cheap when nothing
  // is due — the claim query is one indexed read against a partial index.
  const { runScheduledExportsTick, SCHEDULED_EXPORT_TICK_INTERVAL_MS } = await import(
    "./src/lib/data-transfer/schedule-service"
  );
  const { pruneExpiredExports } = await import("./src/lib/data-transfer/export-service");
  const scheduledExportTick = async () => {
    await runScheduledExportsTick().catch((err) =>
      console.error("scheduled export tick failed:", err),
    );
    // The history row survives; only the copy of the business's data goes.
    // The service establishes its own documented bypass — see its header.
    await pruneExpiredExports().catch((err) =>
      console.error("export retention sweep failed:", err),
    );
  };
  scheduleCentralTick(scheduledExportTick, SCHEDULED_EXPORT_TICK_INTERVAL_MS, 55_000);

  // #935: Woo recipient snapshots are fallback-only, not permanent history.
  // Run on central AND local/desktop installs; the service only erases expired ciphertext.
  const { pruneExpiredWooSnapshots } = await import("./src/lib/printing/woo-history-service");
  scheduleBackgroundTick(pruneExpiredWooSnapshots, 60 * 60 * 1000, 90_000);

  const requestListener = (req: IncomingMessage, res: ServerResponse) => {
    const t0 = Date.now();
    const parsed = parseRequestUrl(req.url ?? "/");
    // Own the per-request error events too, so the common case never even
    // reaches the process-level handler above.
    req.on("error", (error: unknown) => {
      if (!isBenignNetworkError(error)) console.error("> request stream error:", error);
    });
    res.on("error", (error: unknown) => {
      if (!isBenignNetworkError(error)) console.error("> response stream error:", error);
    });
    res.on("finish", () => {
      // Only noteworthy requests get shipped: a status >= 400 (something
      // broke) or a response over a second slow (something is about to).
      // Every line of the app's own logging goes through the console tap
      // installed above, so shipping all request records would only pay
      // ingestion for noise between the two.
      const ms = Date.now() - t0;
      if (res.statusCode >= 400 || ms >= 1000) {
        shipHttpEvent({
          method: req.method ?? "GET",
          path: String(parsed.pathname ?? "/"),
          status: res.statusCode,
          durationMs: ms,
          host: req.headers.host ?? "",
        });
      }
    });
    // Issue #1003 item 6 — the TCP peer, for the rate limiter's last resort
    // when no proxy says who the client is (PEER_ADDRESS_HEADER). Whatever a
    // client sent under that name is replaced or removed here, so this line
    // is the only thing that can set it.
    const peer = normalizePeerAddress(req.socket.remoteAddress);
    if (peer) req.headers[PEER_ADDRESS_HEADER] = peer;
    else delete req.headers[PEER_ADDRESS_HEADER];
    handle(req, res, parsed);
  };

  const server =
    process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE
      ? createHttpsServer(
          {
            cert: fs.readFileSync(process.env.TLS_CERT_FILE),
            key: fs.readFileSync(process.env.TLS_KEY_FILE),
          },
          requestListener
        )
      : createHttpServer(requestListener);

  // `clientError` fires for malformed requests and for sockets that reset
  // during the header phase — before any request object exists.
  server.on("clientError", (error: NodeJS.ErrnoException, socket: Duplex) => {
    if (!isBenignNetworkError(error)) console.error("> client error:", error);
    if (!socket.destroyed && socket.writable) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    }
    socket.destroy();
  });

  // Issue #1003 — `ws` accepts 100 MiB messages by default, and the browser
  // client never sends any; and nothing noticed a client that vanished without
  // closing (a tablet leaving Wi-Fi), which stayed registered and kept being
  // sent events. See src/lib/realtime-upgrade.ts.
  const wss = new WebSocketServer({ noServer: true, maxPayload: REALTIME_MAX_PAYLOAD_BYTES });
  wss.on("error", (error) => {
    if (!isBenignNetworkError(error)) console.error("> WebSocket server error:", error);
  });
  const heartbeat = createRealtimeHeartbeat(wss.clients, REALTIME_HEARTBEAT_MS);

  const handleUpgradeRequest = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname } = parseRequestUrl(req.url ?? "/");

    if (pathname !== "/ws") {
      // Next's own upgrade handler exists for `next dev`'s HMR socket. A
      // production build has no other upgrade route (no rewrite proxies one),
      // and when nothing matches Next's handler returns without answering or
      // closing — so in production the socket is refused here instead.
      if (dev) {
        await app.getUpgradeHandler()(req, socket, head);
        return;
      }
      rejectUpgrade(socket, 404);
      return;
    }

    // Origin first, then the cookie, then the database (issue #1003): a
    // request that can be refused for free never costs a lookup, and a lookup
    // that fails is an answer (503), not a rejection that skips the socket.
    //
    // The Origin comparison has to be against the host the BROWSER used, not
    // the one in this request's `Host` header. Behind a managed platform edge
    // (Runflare, ParsPack and most PaaS/CDN edges — the TRUST_FORWARDED_HOST
    // case documented in .env.example) the edge routes by hostname itself and
    // hands this container an internal name like `web-1234.internal:3000`,
    // while the browser's real hostname rides in `X-Forwarded-Host`. Comparing
    // `Origin` to the raw `Host` there rejected EVERY upgrade with 403, so
    // `/ws` never connected, useRealtime() reconnect-looped forever, and every
    // screen that derives its status strip from that socket sat on "اتصال به
    // سرور قطع است" even though the app and database were perfectly healthy.
    //
    // resolveRequestHost() is the same helper middleware and the login family
    // use, so the socket's idea of "this request's host" cannot drift from
    // theirs. With TRUST_FORWARDED_HOST off it still returns `Host`, keeping
    // the strict same-origin behaviour behind Traefik and on the desktop app.
    const decision = await authorizeRealtimeUpgrade(
      {
        originAllowed: websocketOriginAllowed(
          req.headers.origin,
          req.headers.host,
          req.headers["x-forwarded-host"] as string | undefined,
          process.env as HostEnv,
        ),
        cookieHeader: req.headers.cookie,
      },
      {
        cookieName: SESSION_COOKIE,
        resolveSession: resolveSessionFromToken,
        // Branch scope before the socket opens (#854 follow-up) — see
        // authorizeRealtimeUpgrade for why a refusal beats accept-then-close.
        resolveScope: resolveRealtimeScope,
      },
    );
    if (!decision.ok) {
      rejectUpgrade(socket, decision.status);
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      heartbeat.track(ws);
      // The token goes along so the socket's periodic re-check authenticates
      // it again, the way every request does; the scope is what it may hear
      // until that re-check decides again — see registerConnection.
      registerConnection(ws, decision.session, decision.token, decision.locationIds);
    });
  };

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // An upgrade socket is raw: without this, a tablet that drops mid-handshake
    // emits ECONNRESET with no listener and crashes the process.
    socket.on("error", (error: unknown) => {
      if (!isBenignNetworkError(error)) console.error("> upgrade socket error:", error);
    });
    // Issue #1003 — whatever goes wrong, the socket is answered and closed.
    // A rejection here used to escape before `socket.destroy()` and leave an
    // unauthenticated connection open for as long as the peer liked.
    handleUpgradeRequest(req, socket, head).catch((error: unknown) => {
      console.error("> upgrade handling failed:", error instanceof Error ? error.message : error);
      rejectUpgrade(socket, 500);
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`> ${signal} received; draining POS server ...`);

    // No new scheduled work may start once the pool begins draining. Jobs
    // already in flight are tracked and allowed to finish below.
    for (const timer of backgroundTimers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    backgroundTimers.clear();
    heartbeat.stop();
    syncWakeAbort.abort();
    syncRunner.cancel();

    // WebSockets are long-lived, so server.close() cannot make progress by
    // itself. 1012 tells browsers this is a service restart and invites the
    // existing reconnect loop to attach to the replacement container.
    for (const client of wss.clients) client.close(1012, "Service restart");

    const forceExit = setTimeout(() => {
      console.error("> Shutdown grace period expired; closing remaining connections.");
      for (const client of wss.clients) client.terminate();
      server.closeAllConnections();
      process.exit(0);
    }, 25_000);

    const httpClosed = new Promise<void>((resolve) => {
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
          console.error("> HTTP shutdown error:", error);
        }
        resolve();
      });
    });
    const websocketsClosed = new Promise<void>((resolve) => {
      wss.close((error) => {
        if (error) console.error("> WebSocket shutdown error:", error);
        resolve();
      });
    });

    try {
      await Promise.all([
        httpClosed,
        websocketsClosed,
        Promise.allSettled([...backgroundTasks]),
      ]);
      await app.close();
      await closeDatabasePool();
      await flushObservability();
      clearTimeout(forceExit);
      console.log("> POS server stopped cleanly.");
      process.exit(0);
    } catch (error) {
      clearTimeout(forceExit);
      console.error("> Error while shutting down POS server:", error);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  // Desktop: Windows does not kill children with their parent, so if the
  // Electron shell crashes or is killed this server would keep running hidden
  // and hold its port. Drain and exit once the shell is gone.
  const desktopParentPid = Number(process.env.DESKTOP_PARENT_PID);
  if (desktopParentPid > 0) {
    setInterval(() => {
      try {
        process.kill(desktopParentPid, 0);
      } catch {
        void shutdown("SIGTERM");
      }
    }, 2_000).unref();
  }

  const bindHost = process.env.BIND_ADDR ?? "0.0.0.0";
  server.listen(port, bindHost, () => {
    console.log(`> Ready on http://${bindHost}:${port} (WebSocket sync on /ws)`);
    console.log(`> Image: ${process.env.APP_IMAGE_SHA || "unknown"}`);
    // Phase 23 Wave 2: DEPLOYMENT_ROLE defaults by inference when unset, so
    // say out loud what the app decided — an operator otherwise has no way to
    // tell a central server from a site until the sync tab renders the wrong
    // form.
    console.log(describeDeploymentRole());

    // Phase 24: Warn if legacy token is configured but not allowed
    if (process.env.REMOTE_SYNC_TOKEN && process.env.ALLOW_LEGACY_SYNC_TOKEN !== "1") {
      console.warn("> WARN: REMOTE_SYNC_TOKEN is set but ALLOW_LEGACY_SYNC_TOKEN is not. Legacy sync token is denied by default.");
    }
  });
}).catch((error) => {
  // A rejected prepare/startup promise used to surface only as an unhandled
  // rejection, which is easy for a PaaS log viewer to separate from the boot
  // lines. Emit one unmistakable fatal line and exit non-zero so the deploy is
  // reported as failed rather than left in an indeterminate state.
  console.error("> FATAL: POS server failed to start:", error);
  process.exit(1);
});
