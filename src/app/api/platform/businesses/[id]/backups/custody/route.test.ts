import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  business: vi.fn(),
  audit: vi.fn(),
  recentAuth: vi.fn(),
  profile: vi.fn(),
  role: vi.fn(),
  summary: vi.fn(),
  coverage: vi.fn(),
  rotate: vi.fn(),
  unlock: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  withPlatformScope: (fn: unknown) => fn,
  requirePlatformCapability: mocks.permission,
  platformAudit: mocks.audit,
}));
vi.mock("@/lib/platform-service", () => ({ getBusiness: mocks.business }));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: mocks.recentAuth }));
vi.mock("@/lib/deployment-mode", () => ({ readDeploymentProfile: mocks.profile }));
vi.mock("@/lib/deployment-role", () => ({ deploymentRole: mocks.role }));
vi.mock("@/lib/tenant-backup-artifacts-service", () => ({
  businessCustodySummary: mocks.summary,
  rotateArtifactCustodyKey: mocks.rotate,
}));
vi.mock("@/lib/tenant-backup-custody-ops", () => ({
  custodyCoverageReport: mocks.coverage,
  unlockLegacyArtifact: mocks.unlock,
}));

import { GET, POST } from "./route";

const context = { params: Promise.resolve({ id: "business-a" }) };
const request = new NextRequest("http://app/api/platform/businesses/business-a/backups/custody");

function post(body: unknown) {
  return POST(
    new NextRequest("http://app/api/platform/businesses/business-a/backups/custody", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    context,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.permission.mockResolvedValue({ session: { padmin: "admin-1" } });
  mocks.business.mockResolvedValue({ id: "business-a" });
  mocks.audit.mockResolvedValue(undefined);
  mocks.recentAuth.mockReturnValue(null);
  mocks.profile.mockResolvedValue({ profile: "cloud" });
  mocks.role.mockReturnValue("central");
  mocks.summary.mockResolvedValue({
    scheme: "managed_envelope_v1",
    activeVersion: 2,
    versions: [],
    legacyArtifacts: false,
  });
  mocks.coverage.mockResolvedValue({
    missingVersions: [],
    unreadableRefs: [],
    legacyRefs: [],
    complete: true,
  });
  mocks.rotate.mockResolvedValue({ ok: true, version: 3 });
  mocks.unlock.mockResolvedValue({ ok: true, ref: "legacy-ref", keyVersion: 2 });
});

it("reads custody coverage behind the metadata capability", async () => {
  const response = await GET(request, context);
  expect(response.status).toBe(200);
  expect(mocks.permission).toHaveBeenCalledWith("tenant_backup.read");
  await expect(response.json()).resolves.toMatchObject({
    custody: { activeVersion: 2 },
    coverage: { complete: true },
  });
});

it("rotates the custody key behind the policy capability and audits the new version", async () => {
  const response = await post({ action: "rotate" });
  expect(response.status).toBe(200);
  expect(mocks.permission).toHaveBeenCalledWith("tenant_backup.policy");
  expect(mocks.rotate).toHaveBeenCalledWith("business-a");
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.objectContaining({ action: "tenant_backup.custody.rotate", payload: { version: 3 } }),
  );
});

it("unlocks a legacy artifact behind verify without logging the passphrase", async () => {
  const response = await post({ action: "unlock", ref: "legacy-ref", passphrase: "owner-secret" });
  expect(response.status).toBe(200);
  expect(mocks.permission).toHaveBeenCalledWith("tenant_backup.verify");
  expect(mocks.unlock).toHaveBeenCalledWith(
    expect.objectContaining({
      businessId: "business-a",
      ref: "legacy-ref",
      passphrase: "owner-secret",
      deployment: { role: "central", profile: "cloud" },
    }),
  );
  const auditPayload = mocks.audit.mock.calls[0]?.[0];
  expect(JSON.stringify(auditPayload)).not.toContain("owner-secret");
});

it("requires recent authentication for rotation and unlock", async () => {
  mocks.recentAuth.mockReturnValue(
    NextResponse.json({ error: "recent_auth_required", maxAgeSeconds: 900 }, { status: 403 }),
  );
  expect((await post({ action: "rotate" })).status).toBe(403);
  expect((await post({ action: "unlock", ref: "legacy-ref", passphrase: "x" })).status).toBe(403);
  expect(mocks.rotate).not.toHaveBeenCalled();
  expect(mocks.unlock).not.toHaveBeenCalled();
});

it("refuses unknown actions and a missing unlock reference", async () => {
  expect((await post({ action: "destroy" })).status).toBe(400);
  expect((await post({ action: "unlock", passphrase: "x" })).status).toBe(400);
  expect(mocks.rotate).not.toHaveBeenCalled();
  expect(mocks.unlock).not.toHaveBeenCalled();
});
