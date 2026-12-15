/**
 * Issue #1001 — the Electron shell's hardening is wired, not just documented.
 *
 * Each case asserts one edge that used to be missing and that no unit test on a
 * single module can see on its own: the renderer-facing shell has no
 * owner-creating smoke code, every IPC handler is registered through the sender
 * check, the single-instance lock is taken *after* the storage location is
 * final, and the installer carries the fuses/appId/uninstall-cleanup the issue
 * asked for.
 *
 * Issue #1194 tightened the first edge from "the probe is gated" to "the probe
 * does not exist": the account-creation code, the mock cloud activation
 * service and every `DESKTOP_SMOKE_*` trigger are gone from `main.js`, from
 * the packaged file list and from the server child's environment. The packaged
 * acceptance harness now drives the installed executable over HTTP from
 * outside, and it is deliberately not in `build.files`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { RULE_NAME } = require("../../electron/firewall-manager.js") as { RULE_NAME: string };

const root = process.cwd();
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), "utf8");
const mainJs = read("electron", "main.js");
const backendManager = read("electron", "backend-manager.js");
const preloadJs = read("electron", "preload.js");
const desktopManifest = JSON.parse(read("electron", "package.json")) as {
  build: {
    appId: string;
    files: string[];
    nsis: { guid?: string; include?: string; deleteAppDataOnUninstall?: boolean };
    electronFuses?: Record<string, boolean>;
  };
};

/** electron-builder's default NSIS GUID: uuidv5(appId, its fixed namespace). */
function nsisGuidFor(appId: string): string {
  const namespace = Buffer.from("50e065bc-3134-11e6-9bab-38c9862bdaf3".replaceAll("-", ""), "hex");
  const hash = createHash("sha1").update(Buffer.concat([namespace, Buffer.from(appId, "utf8")])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

describe("the shipped main process has no smoke backdoor", () => {
  it("contains no test-mode trigger, probe, mock activation or hardcoded credential", () => {
    // Issue #1194 — not "gated", absent. A non-secret environment switch must
    // never be able to turn a signed install into a test harness.
    for (const source of [mainJs, backendManager]) {
      expect(source).not.toContain("DESKTOP_SMOKE");
      expect(source).not.toMatch(/runSmokeProbe|startMockCloudActivation|mayBootstrap/);
      expect(source).not.toContain("Packaged-Test-Password");
      expect(source).not.toContain("smoke-probe");
    }
    expect(existsSync(path.join(root, "electron", "smoke-probe.js"))).toBe(false);
  });

  it("spawns the server child without a test-loopback opt-in", () => {
    // The old shell forwarded DESKTOP_SMOKE_MARKER to the server together with
    // LOCAL_ACTIVATION_ALLOW_TEST_HTTP_LOOPBACK=1, which is what let the
    // packaged build redeem a plain-HTTP loopback "cloud". The shell must not
    // set it: the only remaining mention is the child-environment scrub that
    // deletes a customer-inherited value (issue #1194 defence in depth).
    expect(backendManager).not.toMatch(/LOCAL_ACTIVATION_ALLOW_TEST_HTTP_LOOPBACK\s*:\s*["']1["']/);
    expect(backendManager).toContain("TEST_ONLY_ENVIRONMENT");
  });

  it("ships an external acceptance harness that is not part of the package", () => {
    expect(existsSync(path.join(root, "electron", "scripts", "smoke-packaged.js"))).toBe(true);
    expect(desktopManifest.build.files).not.toContain("scripts/smoke-packaged.js");
    expect(desktopManifest.build.files).not.toContain("smoke-packaged.js");
    // The harness must not be reachable through a wildcard either.
    const includedFiles = desktopManifest.build.files.filter((entry) => !entry.startsWith("!"));
    expect(includedFiles.filter((entry) => entry.includes("*"))).toEqual([]);
  });

  it("excludes only the optional PostgreSQL GUI files from the package list", () => {
    expect(desktopManifest.build.files.filter((entry) => entry.startsWith("!"))).toEqual([
      "!node_modules/@embedded-postgres/windows-x64/native/bin/stackbuilder.exe",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxbase*.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw*.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxbase3210u_net_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxbase3210u_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxbase3210u_xml_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw3210u_adv_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw3210u_aui_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw3210u_core_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw3210u_html_vc_x64_custom.dll",
      "!node_modules/@embedded-postgres/windows-x64/native/bin/wxmsw3210u_xrc_vc_x64_custom.dll",
    ]);
  });
});

describe("IPC authority", () => {
  it("registers every handler through the trusted-sender wrapper", () => {
    expect(mainJs).not.toMatch(/ipcMain\.handle\(/);
    expect(mainJs).toContain("registerTrustedHandler(ipcMain, channel");
    // The bridge's channels are the ones the wrapper serves.
    const channels = [...preloadJs.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map((match) => match[1]);
    expect(channels.length).toBeGreaterThan(20);
    for (const channel of channels) expect(mainJs, channel).toContain(`handleIpc("${channel}"`);
  });

  it("keeps the gateway's own distinct refusal on top of the shared check", () => {
    expect(read("electron", "gateway-ipc-authorization.js")).toContain('"gateway_sender_forbidden"');
  });
});

describe("navigation and permissions are wired into the window", () => {
  it("uses the guard for navigations instead of the old single will-navigate listener", () => {
    expect(mainJs).toContain("installNavigationGuard(mainWindow.webContents, appUrl, shell)");
    expect(mainJs).not.toMatch(/webContents\.on\("will-navigate"/);
    const guard = read("electron", "navigation-guard.js");
    for (const event of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
      expect(guard, event).toContain(`"${event}"`);
    }
  });

  it("installs deny-by-default permissions for the window session and the cloud partition", () => {
    // #1571: cookies are host-scoped, not port-scoped, so the till window runs
    // in the active profile's own persistent partition. A legacy profile keeps
    // the default session (one-time session continuity), and no other profile
    // may use it — the resolver's "legacy only" rule is what makes that safe.
    expect(mainJs).toContain(
      "const windowSession = appSessionPartitionName\n      ? session.fromPartition(appSessionPartitionName)\n      : session.defaultSession;",
    );
    expect(mainJs).toContain("installPermissionHandlers(windowSession, { appOrigin })");
    expect(mainJs).toContain("appSessionPartitionName = appSessionPartition(profile)");
    expect(mainJs).toContain("partition: appSessionPartitionName");
    // Each business gets its own persistent CloudPane partition, so the
    // window's cloud session is the ACTIVE profile's partition, never a shared one.
    expect(mainJs).toContain("installPermissionHandlers(session.fromPartition(cloudPartitionName), { appOrigin: null })");
    expect(mainJs).toContain("cloudPartitionName = cloudPartition(profile.id)");
  });
});

describe("multi-business lifecycle", () => {
  it("drains the running business before relaunching into the picker", () => {
    const start = mainJs.indexOf('handleIpc("desktop:business-switch"');
    const end = mainJs.indexOf("// Desktop updates", start);
    expect(start).toBeGreaterThan(-1);
    const handler = mainJs.slice(start, end);
    const cleanupAt = handler.indexOf("await cleanup();");
    const relaunchAt = handler.indexOf("app.relaunch();");
    expect(cleanupAt).toBeGreaterThan(-1);
    expect(relaunchAt).toBeGreaterThan(cleanupAt);
    expect(handler).toContain("quitting = true;");
    // The old business's background work is cancelled, not merely stopped.
    expect(handler).toContain("serverSupervisor?.cancel();");
  });

  it("offers the business picker when a multi-business target will not start", () => {
    const start = mainJs.indexOf("async function showStartupFailure");
    const end = mainJs.indexOf("let serverSupervisor = null;", start);
    const dialog = mainJs.slice(start, end);
    expect(dialog).toContain("readRegistry(installRoot)");
    expect(dialog).toContain("multiBusiness");
    expect(dialog).toContain('"Choose another business"');
    expect(dialog).toContain('return "switch";');
    // A relaunch reopens the picker; the failed profile is never adopted by A.
    expect(mainJs).toMatch(/choice === "switch"[\s\S]*?app\.relaunch\(\);[\s\S]*?app\.exit\(0\);/);
  });

  it("clears a removed business's local and cloud partition state", () => {
    expect(mainJs).toContain("clearRemovedProfileStorage(removed.removed)");
    const start = mainJs.indexOf("async function clearRemovedProfileStorage");
    const end = mainJs.indexOf("function applyPublishedIdentityUnsafe", start);
    const cleaner = mainJs.slice(start, end);
    expect(cleaner).toContain("session.fromPartition(partition)");
    expect(cleaner).toContain("session.defaultSession");
    expect(cleaner).toContain("cloudPartition(profile.id)");
    expect(cleaner).toContain("clearStorageData()");
  });

  it("resolves the session partition per profile, never for the legacy profile", () => {
    const start = mainJs.indexOf("function appSessionPartition");
    const end = mainJs.indexOf("/** The one link shape", start);
    const resolver = mainJs.slice(start, end);
    expect(resolver).toContain('profile?.source === "legacy"');
    expect(resolver).toContain("return null");
    expect(resolver).toContain("persist:profile-");
  });
});

describe("server supervision", () => {
  it("arms the restart listener only once the server has passed readiness", () => {
    expect(backendManager).toContain("onUnexpectedExit(listener)");
    expect(backendManager).toMatch(/this\.ready = true;\s*\n\s*this\.watchServer\(\);/);
    expect(backendManager).toContain("async restartServer()");
    expect(mainJs).toContain("startServerSupervision()");
    expect(mainJs).toContain("backend.restartServer()");
  });

  it("asks the owner only after the supervisor's attempts are spent", () => {
    expect(mainJs).toContain("onExhausted:");
    expect(mainJs).toContain("showServerCrashRecovery");
  });
});

describe("startup ordering", () => {
  it("takes the single-instance lock after the storage location is final", () => {
    const bootstrapCall = mainJs.indexOf("await runStorageBootstrap();");
    const lockCall = mainJs.indexOf("app.requestSingleInstanceLock()", bootstrapCall);
    const secondInstance = mainJs.indexOf("registerSecondInstanceHandler();", bootstrapCall);
    expect(bootstrapCall).toBeGreaterThan(-1);
    expect(lockCall).toBeGreaterThan(bootstrapCall);
    expect(secondInstance).toBeGreaterThan(lockCall);
    // It is taken exactly once, in that window-ready handler.
    expect(mainJs.match(/app\.requestSingleInstanceLock\(\)/g)).toHaveLength(1);
  });

  it("does not fall straight back into boot after 'Open logs'", () => {
    expect(mainJs).toMatch(/shell\.showItemInFolder\(logger\.path\);\s*\n\s*return showStartupFailure\(error, \{ logged: true \}\);/);
    expect(mainJs).not.toMatch(/choice === "logs"/);
  });
});

describe("installer configuration", () => {
  it("declares the new appId but keeps the existing install's NSIS identity", () => {
    expect(desktopManifest.build.appId).toBe("com.businesssuite.desktop");
    // An upgrade must install over the existing app rather than beside it.
    expect(desktopManifest.build.nsis.guid).toBe(nsisGuidFor("com.cafepos.desktop"));
  });

  it("flips the fuses the design allows, and keeps RunAsNode for the server child", () => {
    expect(desktopManifest.build.electronFuses).toEqual({
      runAsNode: true,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    });
    // The server child is spawned as process.execPath with ELECTRON_RUN_AS_NODE.
    expect(backendManager).toContain('ELECTRON_RUN_AS_NODE: "1"');
  });

  it("ships an uninstaller cleanup for the firewall rule and the protocol handler", () => {
    const include = desktopManifest.build.nsis.include;
    expect(include).toBe("scripts/installer-cleanup.nsh");
    const nsh = read("electron", "scripts", "installer-cleanup.nsh");
    // The rule name must be the one the app creates, not a copy that can drift.
    expect(nsh).toContain(RULE_NAME);
    expect(nsh).toContain("netsh advfirewall firewall delete rule");
    expect(nsh).toContain('DeleteRegKey HKCU "Software\\Classes\\businesssuite"');
    expect(nsh).toContain("customUnInstall");
    expect(existsSync(path.join(root, "electron", include!))).toBe(true);
    // Application data is still the owner's after an uninstall.
    expect(desktopManifest.build.nsis.deleteAppDataOnUninstall).toBe(false);
  });

  it("packages every module the new hardening needs", () => {
    for (const file of [
      "ipc-sender.js",
      "navigation-guard.js",
      "permissions.js",
      "print-target-guard.js",
      "server-supervisor.js",
    ]) {
      expect(desktopManifest.build.files, file).toContain(file);
    }
    // Issue #1194 — the probe is not part of the payload at all.
    expect(desktopManifest.build.files).not.toContain("smoke-probe.js");
  });
});
