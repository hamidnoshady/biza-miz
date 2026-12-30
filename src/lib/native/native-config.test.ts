/**
 * Drift guards for the Android TWA runtime (issue #884).
 *
 * The bridge contract, the environment table, and the Digital Asset Links file
 * are read by three consumers: this web code, the Gradle build, and the
 * instrumented Android tests. These checks make sure each consumer still agrees
 * with the shared JSON, so a change in one place cannot silently break another.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import assetLinks from "../../../public/.well-known/assetlinks.json";
import contract from "../../../config/native-bridge-contract.json";
import environments from "../../../config/android-environments.json";
import {
  NATIVE_CAPABILITIES,
  NATIVE_CAPABILITY_MIN_BRIDGE,
  NATIVE_COMMAND_MIN_BRIDGE,
  NATIVE_COMMANDS,
  NATIVE_ENVIRONMENTS,
  NATIVE_ERROR_CODES,
  NATIVE_EVENTS,
  NATIVE_PERMISSION_STATES,
  NATIVE_BRIDGE_VERSION,
  parseCrmCallEndedEvent,
  parseDeepLinkEvent,
  parseSyncCompletedEvent,
} from "./bridge-contract";
import { ANDROID_PACKAGE_ENVIRONMENTS } from "./native-environment";
import {
  buildNativeFcmPayload,
  mapNotificationEventToNativeCategory,
} from "@/lib/notifications-service";

function repoFile(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../${relative}`, import.meta.url)), "utf8");
}

const sorted = (values: readonly string[]) => [...values].sort();

describe("Android camera capture provider", () => {
  it("keeps capture grants non-exported and scoped to the capture cache directory", () => {
    const manifest = repoFile("android/app/src/main/AndroidManifest.xml");
    const provider = manifest.match(/<provider\b[^>]*\.media\.CameraCaptureFileProvider[^>]*>[\s\S]*?<\/provider>/)?.[0];
    expect(provider).toContain('android:exported="false"');
    expect(provider).toContain('android:grantUriPermissions="true"');
    expect(provider).toContain('android:resource="@xml/camera_capture_paths"');
    const capturePaths = repoFile("android/app/src/main/res/xml/camera_capture_paths.xml");
    expect(capturePaths.match(/<\w[\w-]*\s[^>]*\bpath="[^"]*"[^>]*>/g)).toEqual([
      '<cache-path name="camera-captures" path="camera-captures/" />',
    ]);
    expect(manifest).not.toContain('android:name="android.permission.CAMERA"');
  });
});

describe("bridge contract matches its TypeScript mirror", () => {
  it("uses the protocol version in the JSON", () => {
    expect(NATIVE_BRIDGE_VERSION).toBe(contract.bridgeVersion);
  });

  it("has the same commands", () => {
    expect(sorted(NATIVE_COMMANDS)).toEqual(sorted(Object.keys(contract.commands)));
  });

  it("has the same events", () => {
    expect(sorted(NATIVE_EVENTS)).toEqual(sorted(Object.keys(contract.events)));
  });

  it("has the same error codes", () => {
    expect(sorted(NATIVE_ERROR_CODES)).toEqual(sorted(contract.errorCodes));
  });

  it("has the same permission states", () => {
    expect(sorted(NATIVE_PERMISSION_STATES)).toEqual(sorted(contract.permissionStates));
  });

  it("has the same environments", () => {
    expect(sorted(NATIVE_ENVIRONMENTS)).toEqual(sorted(contract.environments));
  });

  it("has the same capabilities, each with the same minimum bridge version", () => {
    expect(sorted(NATIVE_CAPABILITIES)).toEqual(sorted(Object.keys(contract.capabilities)));
    for (const capability of NATIVE_CAPABILITIES) {
      expect(NATIVE_CAPABILITY_MIN_BRIDGE[capability]).toBe(contract.capabilities[capability].nativeMinBridgeVersion);
    }
  });

  it("has the same minimum bridge version for each command", () => {
    for (const command of NATIVE_COMMANDS) {
      expect(NATIVE_COMMAND_MIN_BRIDGE[command]).toBe(contract.commands[command].minBridgeVersion);
    }
  });

  it("never declares a command or event that needs a bridge newer than the current protocol", () => {
    for (const spec of [...Object.values(contract.commands), ...Object.values(contract.events)]) {
      expect(spec.minBridgeVersion).toBeLessThanOrEqual(contract.bridgeVersion);
    }
  });

  it("keeps the command set explicit: no generic executor, only named allowlisted commands", () => {
    expect(NATIVE_COMMANDS).toEqual([
      "app.info",
      "notifications.status",
      "device.identity",
      "notifications.register",
      "biometric.status",
      "biometric.authenticate",
      "scanner.scan",
      "media.pick",
      "share.open",
      "printer.discover",
      "printer.print",
      "crm.callerId.status",
      "crm.callerId.sync",
      "sync.status",
      "sync.trigger",
      "sync.acknowledge",
    ]);
  });
});

describe("environment table", () => {
  it("has exactly the three environments the contract names", () => {
    expect(sorted(Object.keys(environments.environments))).toEqual(sorted(NATIVE_ENVIRONMENTS));
  });

  it("gives every environment a distinct applicationId", () => {
    const ids = Object.values(environments.environments).map((spec) => spec.applicationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives production the applicationId that Play already knows", () => {
    expect(environments.environments.production.applicationId).toBe("com.bizamiz.app");
  });

  it("keeps every webOrigin either empty (must be supplied at build time) or a bare https origin", () => {
    for (const spec of Object.values(environments.environments)) {
      if (spec.webOrigin === "") continue;
      expect(spec.webOrigin).toMatch(/^https:\/\/[a-z0-9.-]+$/);
    }
  });

  it("uses canonical HTTPS origins for staging and production and never ships .invalid", () => {
    expect(environments.environments.staging.webOrigin).toBe("https://staging.eshobe.com");
    expect(environments.environments.production.webOrigin).toBe("https://app.eshobe.com");
    expect(environments.environments.staging.webOrigin.endsWith(".invalid")).toBe(false);
    expect(environments.environments.production.webOrigin.endsWith(".invalid")).toBe(false);
  });

  it("maps every applicationId to its environment on the web side", () => {
    for (const [env, spec] of Object.entries(environments.environments)) {
      expect(ANDROID_PACKAGE_ENVIRONMENTS[spec.applicationId]).toBe(env);
    }
  });
});

describe("Digital Asset Links", () => {
  it("is an array with one statement per environment package", () => {
    const packages = assetLinks.map((statement) => statement.target.package_name);
    expect(sorted(packages)).toEqual(sorted(Object.values(environments.environments).map((spec) => spec.applicationId)));
  });

  it("grants the TWA the two relations it needs and nothing else", () => {
    for (const statement of assetLinks) {
      expect(sorted(statement.relation)).toEqual([
        "delegate_permission/common.handle_all_urls",
        "delegate_permission/common.use_as_origin",
      ]);
      expect(statement.target.namespace).toBe("android_app");
    }
  });

  it("lists certificate fingerprints only in the form Digital Asset Links expects", () => {
    for (const statement of assetLinks) {
      expect(Array.isArray(statement.target.sha256_cert_fingerprints)).toBe(true);
      for (const fingerprint of statement.target.sha256_cert_fingerprints) {
        expect(fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      }
    }
  });
});

describe("Android build reads the shared contract", () => {
  it("loads both JSON files instead of copying their values", () => {
    const gradle = repoFile("android/app/build.gradle.kts");
    expect(gradle).toContain("config/native-bridge-contract.json");
    expect(gradle).toContain("config/android-environments.json");
  });

  it("pins the Gradle wrapper to a checksum-verified distribution", () => {
    const properties = repoFile("android/gradle/wrapper/gradle-wrapper.properties");
    expect(properties).toMatch(/^distributionUrl=https\\:\/\/services\.gradle\.org\/distributions\/gradle-8\.14\.3-bin\.zip$/m);
    expect(properties).toMatch(/^distributionSha256Sum=[0-9a-f]{64}$/m);
    expect(properties).toMatch(/^validateDistributionUrl=true$/m);
  });

  it("enforces Kotlin-to-TypeScript event schema parity and root-cause guards (#884)", () => {
    const screeningService = repoFile(
      "android/app/src/main/java/com/bizamiz/android/callerid/BizaCallScreeningService.kt",
    );
    const bridgeProtocol = repoFile(
      "android/app/src/main/java/com/bizamiz/android/bridge/BridgeProtocol.kt",
    );
    const callerCache = repoFile(
      "android/app/src/main/java/com/bizamiz/android/callerid/CallerIdCache.kt",
    );
    const encryptedStore = repoFile(
      "android/app/src/main/java/com/bizamiz/android/security/EncryptedKeyValueStore.kt",
    );
    const syncStore = repoFile(
      "android/app/src/main/java/com/bizamiz/android/sync/TenantSyncStateStore.kt",
    );
    const syncWorker = repoFile(
      "android/app/src/main/java/com/bizamiz/android/sync/BizaSyncWorker.kt",
    );
    const notifManager = repoFile(
      "android/app/src/main/java/com/bizamiz/android/notifications/NotificationChannelManager.kt",
    );
    const manifest = repoFile("android/app/src/main/AndroidManifest.xml");

    // Root Cause 2: onScreenCall only identifies incoming calls and never fabricates crm.callEnded with displayName.
    expect(screeningService).toContain("CallLifecycleTracker.shared.onCallScreened");
    expect(screeningService).not.toContain('.put("displayName"');
    expect(bridgeProtocol).toContain("fun buildCrmCallEndedEventPayload");

    // Legacy invalid payload (displayName without durationSeconds/endedAt) is rejected by TS parser.
    expect(
      parseCrmCallEndedEvent({
        businessId: "biz-1",
        customerId: "c-1",
        displayName: "رضا محمدی",
        phoneNormalized: "+989121112233",
        direction: "incoming",
      }),
    ).toBeNull();

    // Canonical payload produced by BridgeProtocol.buildCrmCallEndedEventPayload is accepted by TS parser.
    const validCallEnded = parseCrmCallEndedEvent({
      businessId: "biz-1",
      phoneNormalized: "+989121112233",
      direction: "incoming",
      durationSeconds: 95,
      customerId: "11111111-2222-4333-8444-555555555555",
      customerName: "رضا محمدی",
      endedAt: "2026-10-15T12:00:00.000Z",
    });
    expect(parseCrmCallEndedEvent({ ...validCallEnded, businessId: undefined })).toBeNull();
    expect(validCallEnded).toEqual({
      businessId: "biz-1",
      phoneNormalized: "+989121112233",
      direction: "incoming",
      durationSeconds: 95,
      customerId: "11111111-2222-4333-8444-555555555555",
      customerName: "رضا محمدی",
      endedAt: "2026-10-15T12:00:00.000Z",
    });

    // Root Cause 3: TenantSyncStateStore delegates scheduling to WorkManagerSyncScheduler and never stamps lastSyncedAt on enqueue.
    // BizaSyncWorker probes /api/health as SyncPassOutcome.OriginReachable and NEVER marks business sync complete on its own.
    expect(syncStore).toContain("WorkManagerSyncScheduler");
    expect(syncStore).toContain("fun acknowledgeSyncCompletion");
    expect(syncStore).toContain("STATE_WAITING_FOR_APP");
    expect(syncStore).not.toContain('.put("lastSyncedAt", nowIso)');
    expect(syncWorker).toContain("SyncPassOutcome.OriginReachable");
    expect(syncWorker).toContain("EVENT_SYNC_RECONCILE_REQUESTED");
    expect(syncWorker).not.toContain("flushedCount = pendingBefore");
    expect(
      parseSyncCompletedEvent({
        businessId: "biz-1",
        syncedAt: "2026-10-15T12:05:00.000Z",
        revoked: false,
        flushedCount: 3,
      }),
    ).toEqual({
      businessId: "biz-1",
      syncedAt: "2026-10-15T12:05:00.000Z",
      revoked: false,
      flushedCount: 3,
    });

    // Root Cause 4: Real FirebaseMessaging SDK & BizaFirebaseMessagingService (no Class.forName reflection).
    expect(notifManager).toContain("FirebaseMessaging.getInstance()");
    expect(notifManager).not.toContain('Class.forName("com.google.firebase.messaging.FirebaseMessaging")');
    expect(manifest).toContain(".notifications.BizaFirebaseMessagingService");
    expect(manifest).toContain("com.google.firebase.MESSAGING_EVENT");

    expect(
      parseDeepLinkEvent({
        path: "/accounting/orders/109",
        notificationCategory: "orders",
        businessId: "biz-42",
      }),
    ).toEqual({
      path: "/accounting/orders/109",
      notificationCategory: "orders",
      businessId: "biz-42",
    });

    expect(mapNotificationEventToNativeCategory("orders.ready")).toBe("orders");
    expect(mapNotificationEventToNativeCategory("crm.follow_up")).toBe("crm");
    expect(mapNotificationEventToNativeCategory("inventory.low_stock")).toBe("inventory");
    expect(
      buildNativeFcmPayload({
        businessId: "biz-42",
        eventId: "ev-1",
        eventKey: "orders.ready",
        title: "سفارش آماده تحویل",
        body: "سفارش شماره ۱۰۹ آماده است",
        url: "/accounting/orders/109",
        pushToken: "fcm_token_example_1234567890",
      }),
    ).toEqual({
      message: {
        token: "fcm_token_example_1234567890",
        data: {
          businessId: "biz-42",
          eventId: "ev-1",
          eventType: "orders.ready",
          category: "orders",
          title: "سفارش آماده تحویل",
          body: "سفارش شماره ۱۰۹ آماده است",
          path: "/accounting/orders/109",
        },
      },
    });

    // Root Cause 6: CallerIdCache uses EncryptedKeyValueStore (AES/GCM/NoPadding) at rest.
    expect(callerCache).toContain("EncryptedKeyValueStore.fromContext(context)");
    expect(encryptedStore).toContain("AES/GCM/NoPadding");
    expect(encryptedStore).toContain("AndroidKeyStore");
  });

  it("keeps docs/deployment/android-runtime.md and docs/plans/ISSUE_884_PLAN.md aligned with Bridge v3 and Phase 8", () => {
    const runtimeDoc = repoFile("docs/deployment/android-runtime.md");
    const planDoc = repoFile("docs/plans/ISSUE_884_PLAN.md");

    expect(runtimeDoc).toContain("### Commands and events (version 3)");
    expect(runtimeDoc).not.toContain("### Commands and events (version 2)");
    for (const command of NATIVE_COMMANDS) {
      expect(runtimeDoc).toContain(`\`${command}\``);
    }
    for (const eventName of NATIVE_EVENTS) {
      expect(runtimeDoc).toContain(`\`${eventName}\``);
    }

    expect(planDoc).toContain("arena/980efbf2-biza-miz");
    expect(planDoc).toContain("Phase 8");
    expect(planDoc).not.toContain("None of those are started.");
  });
});
