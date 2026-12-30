import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalDesktopManifestPayload, type DesktopReleaseManifest } from "./desktop-release";
import { businessScope, getTenantScope, runInTenantScope } from "./tenant-context";
const mocks = vi.hoisted(() => ({ query: vi.fn(), bypass: vi.fn() }));
vi.mock("./db", async () => {
  const context = await import("./tenant-context");
  return {
    query: mocks.query,
    withTenant: (id: string, fn: () => Promise<unknown>) => context.runInTenantScope(context.businessScope(id), fn),
    withoutTenantScope: mocks.bypass,
  };
});
import { businessDesktopCompliance, desktopFleetCompliance, validateDesktopReleaseInput } from "./desktop-release-service";
afterEach(() => vi.resetAllMocks());

function certificateFreeRegistration() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = `sha256:${createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex")}`;
  const entry = { id: keyId, algorithm: "ed25519", publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) };
  const manifest: DesktopReleaseManifest = {
    schemaVersion: 2, appId: "bizamiz-desktop", signatureAlgorithm: "ed25519", signingKeyId: keyId,
    version: "2.0.0", releaseSequence: 2000000, buildCommit: "a".repeat(40), buildId: "fixture",
    channel: "stable", platform: "win32", architecture: "x64", releasedAt: "2026-11-27T10:43:36.803Z",
    expiresAt: null, minimumSupportedVersion: "1.0.218", mandatory: false, manifestSignature: "",
    installer: { url: "https://example.test/installer.exe", sha256: "b".repeat(64), size: 1024,
      signatureRequired: false, expectedPublisher: null, expectedPublisherThumbprint: null },
    database: { migrationVersion: 311, minimumSchemaVersion: 1, maximumSchemaVersion: 311, backupRequired: true },
    releaseNotes: ["Synthetic release"], recovery: { knownGoodVersion: null, notes: null },
  };
  const { installer, database, recovery, ...release } = manifest;
  const body = {
    ...release, status: "published", rolloutState: "internal", rolloutPercentage: 0,
    manifestSignature: sign(null, Buffer.from(canonicalDesktopManifestPayload(manifest)), privateKey).toString("base64"),
    installerUrl: installer.url, installerSha256: installer.sha256, installerSize: installer.size,
    signatureRequired: installer.signatureRequired, migrationVersion: database.migrationVersion,
    minimumSchemaVersion: database.minimumSchemaVersion, maximumSchemaVersion: database.maximumSchemaVersion,
    recoveryNotes: recovery.notes,
  };
  return { body, entry };
}

describe("certificate-free registration with a configured keyring", () => {
  afterEach(() => vi.unstubAllEnvs());

  function configure(keyring: string) {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DESKTOP_RELEASE_ED25519_PUBLIC_KEY_PEM", "");
    vi.stubEnv("DESKTOP_RELEASE_PUBLIC_KEYS_JSON", keyring);
  }

  it("verifies a schema 2 manifest when the configured keyring contains a multiline PEM", () => {
    const { entry, body } = certificateFreeRegistration();
    configure(JSON.stringify({ schemaVersion: 1, keys: [entry] }));
    expect(validateDesktopReleaseInput(body)).toMatchObject({ ok: true, input: { schemaVersion: 2, signingKeyId: entry.id } });
    expect(validateDesktopReleaseInput({ ...body, installerSha256: "c".repeat(64) }))
      .toEqual({ ok: false, error: "invalid_manifest_signature" });
  });

  it.each([
    ["revoked", { revoked: true }],
    ["future", { notBefore: "2999-01-01T00:00:00.000Z" }],
    ["expired", { notAfter: "2000-01-01T00:00:00.000Z" }],
    ["unknown", { id: "unknown-key" }],
  ])("refuses a correctly signed manifest when its key is %s", (_state, keyPatch) => {
    const { entry, body } = certificateFreeRegistration();
    configure(JSON.stringify({ schemaVersion: 1, keys: [{ ...entry, ...keyPatch }] }));
    expect(validateDesktopReleaseInput(body)).toMatchObject({ ok: false });
  });

  it("fails closed when the configured keyring is malformed", () => {
    const { body } = certificateFreeRegistration();
    configure("{ not json");
    expect(validateDesktopReleaseInput(body)).toEqual({ ok: false, error: "manifest_public_key_not_configured" });
  });
});
describe("desktop compliance read boundaries", () => {
  it("reads tenant telemetry and the global release catalog without entering fleet-wide bypass", async () => {
    mocks.query.mockImplementation(async () => {
      expect(getTenantScope()).toMatchObject({ kind: "business", businessId: "selected" });
      return { rows: [] };
    });
    await runInTenantScope(businessScope("selected"), async () => {
      const result = await businessDesktopCompliance("selected");
      expect(result.devices).toEqual([]);
      expect(result.summary.installations).toBe(0);
      expect(getTenantScope()).toMatchObject({ kind: "business", businessId: "selected" });
    });
    expect(mocks.bypass).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(4);
    const telemetry = mocks.query.mock.calls.find(([sql]) => sql.includes("FROM site_devices d"));
    expect(telemetry?.[0]).toContain("WHERE d.business_id = $1");
    expect(telemetry?.[1]).toEqual(["selected"]);
  });
  it("retains the explicit fleet-wide platform wrapper for the existing update console", async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    mocks.bypass.mockImplementation((_reason, fn) => fn());
    expect((await desktopFleetCompliance()).summary.installations).toBe(0);
    expect(mocks.bypass).toHaveBeenCalledWith("platform", expect.any(Function));
    const telemetry = mocks.query.mock.calls.find(([sql]) => sql.includes("FROM site_devices d"));
    expect(telemetry?.[0]).not.toContain("WHERE d.business_id = $1");
    expect(telemetry?.[1]).toEqual([]);
  });
});
