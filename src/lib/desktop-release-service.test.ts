import { afterEach, describe, expect, it, vi } from "vitest";
import { certificateFreeRegistration } from "../../integration/fixtures/desktop-release-registration";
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
    ["malformed activation", { notBefore: "not-a-date" }],
    ["malformed expiry", { notAfter: "" }],
    ["non-string activation", { notBefore: 0 }],
    ["boolean expiry", { notAfter: false }],
    ["non-string bound paired with null", { notBefore: 123, notAfter: null }],
    ["reversed interval", { notBefore: "2030-01-01T00:00:00Z", notAfter: "2020-01-01T00:00:00Z" }],
  ])("refuses a correctly signed manifest when its key is %s", (_state, keyPatch) => {
    const { entry, body } = certificateFreeRegistration();
    configure(JSON.stringify({ schemaVersion: 1, keys: [{ ...entry, ...keyPatch }] }));
    expect(validateDesktopReleaseInput(body)).toMatchObject({ ok: false });
  });

  it.each([
    ["unbounded", {}],
    ["explicit null bounds", { notBefore: null, notAfter: null }],
    ["null activation with expiry", { notBefore: null, notAfter: "2999-01-01T00:00:00Z" }],
    ["activation with null expiry", { notBefore: "2000-01-01T00:00:00Z", notAfter: null }],
    ["activation only", { notBefore: "2000-01-01T00:00:00Z" }],
    ["expiry only", { notAfter: "2999-01-01T00:00:00Z" }],
    ["active interval", { notBefore: "2000-01-01T00:00:00Z", notAfter: "2999-01-01T00:00:00Z" }],
  ])("accepts a correctly signed manifest with %s eligibility", (_state, keyPatch) => {
    const { entry, body } = certificateFreeRegistration();
    configure(JSON.stringify({ schemaVersion: 1, keys: [{ ...entry, ...keyPatch }] }));
    expect(validateDesktopReleaseInput(body)).toMatchObject({ ok: true });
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
