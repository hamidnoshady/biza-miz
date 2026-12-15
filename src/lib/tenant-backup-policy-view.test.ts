import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  scope: vi.fn(),
  listBackupPlanPolicies: vi.fn(),
  resolveTenantBackupPolicy: vi.fn(),
}));

vi.mock("./db", () => ({
  query: mocks.query,
  withoutTenantScope: (reason: string, work: () => Promise<unknown>) => mocks.scope(reason, work),
}));

vi.mock("./tenant-backup-plan-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tenant-backup-plan-policy")>();
  return { ...actual, listBackupPlanPolicies: mocks.listBackupPlanPolicies };
});

vi.mock("./tenant-backup-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tenant-backup-storage")>();
  return { ...actual, resolveTenantBackupPolicy: mocks.resolveTenantBackupPolicy };
});

import { readTenantBackupPlanPolicyOverview } from "./tenant-backup-policy-view";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.scope.mockImplementation((_reason: string, work: () => Promise<unknown>) => work());
});

describe("readTenantBackupPlanPolicyOverview", () => {
  it("lists every catalogue plan, null when it inherits everything, with the fleet policy", async () => {
    const fleet = { intervalHours: 24, retentionDays: 30 };
    const pro = { intervalHours: 6 };
    mocks.resolveTenantBackupPolicy.mockResolvedValue(fleet);
    mocks.listBackupPlanPolicies.mockResolvedValue({ pro });
    mocks.query.mockResolvedValue({
      rows: [
        { key: "base", name: "پایه" },
        { key: "pro", name: "حرفه‌ای" },
      ],
    });

    const overview = await readTenantBackupPlanPolicyOverview();

    expect(overview).toEqual({
      fleet,
      plans: [
        { planKey: "base", name: "پایه", policy: null },
        { planKey: "pro", name: "حرفه‌ای", policy: pro },
      ],
      policies: { pro },
    });
  });

  it("degrades to an empty plan catalogue when billing_plans cannot be read", async () => {
    mocks.resolveTenantBackupPolicy.mockResolvedValue({ intervalHours: 24 });
    mocks.listBackupPlanPolicies.mockResolvedValue({});
    mocks.query.mockRejectedValue(new Error("billing_plans unavailable"));

    const overview = await readTenantBackupPlanPolicyOverview();

    expect(overview.plans).toEqual([]);
    expect(overview.policies).toEqual({});
    expect(overview.fleet).toEqual({ intervalHours: 24 });
  });
});
