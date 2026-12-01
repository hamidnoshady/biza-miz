/**
 * The reconciliation worker: one job per tick, safe half approved, apply
 * resumed, and a job that still has a conflict parked visibly instead of
 * spinning forever. The SQL itself is exercised against Postgres in the
 * integration suite; this suite pins the scope and the state machine.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  withTenant: vi.fn(),
  withoutTenantScope: vi.fn(),
  getImportJob: vi.fn(),
  queueImportJob: vi.fn(),
  assertImportServiceOperational: vi.fn(),
  approveSafeBatch: vi.fn(),
  getRunSummary: vi.fn(),
  apply: vi.fn(),
  requireEntity: vi.fn(),
}));

vi.mock("../db", () => ({
  query: mocks.query,
  withTenant: mocks.withTenant,
  withoutTenantScope: mocks.withoutTenantScope,
}));
vi.mock("./import-service", () => ({
  getImportJob: mocks.getImportJob,
  queueImportJob: mocks.queueImportJob,
  assertImportServiceOperational: mocks.assertImportServiceOperational,
}));
vi.mock("../import-reconciliation/apply-runner", () => ({
  applyReconciliationRunWithDomainHandlers: mocks.apply,
}));
vi.mock("../import-reconciliation/service", () => ({
  approveSafeBatch: mocks.approveSafeBatch,
  getRunSummary: mocks.getRunSummary,
  ReconciliationError: class extends Error {},
}));
vi.mock("./registry", () => ({ requireEntity: mocks.requireEntity }));

import { runImportReconciliationTick } from "./reconciliation-worker";

const claim = {
  job_id: "job-1",
  business_id: "biz-1",
  location_id: "loc-1",
  created_by: "user-1",
  created_by_name: "مدیر",
  run_id: "run-1",
  run_status: "staged",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withoutTenantScope.mockImplementation(async (_reason: string, fn: () => Promise<unknown>) => fn());
  mocks.withTenant.mockImplementation(async (_businessId: string, fn: () => Promise<unknown>) => fn());
  mocks.query.mockImplementation(async (sql: string) => {
    if (String(sql).includes("FROM data_import_jobs j")) return { rows: [claim] };
    return { rows: [], rowCount: 0 };
  });
  mocks.getImportJob.mockResolvedValue({ id: "job-1", entityKey: "crm.customers", status: "ready" });
  mocks.requireEntity.mockReturnValue({ key: "crm.customers", module: "crm" });
  mocks.approveSafeBatch.mockResolvedValue({ approved: 2 });
  mocks.apply.mockResolvedValue({
    summary: { run: { status: "applied" }, counts: { read: 2 } },
    crossCheck: { ok: true, problems: [] },
  });
  mocks.getRunSummary.mockResolvedValue({
    run: { status: "in_review" },
    counts: { pending: 3, conflicts: 3 },
    progress: {},
  });
});

describe("runImportReconciliationTick", () => {
  it("claims under the platform bypass, acts inside the tenant, and queues the applied job", async () => {
    const touched = await runImportReconciliationTick();
    expect(touched).toBe(1);
    expect(mocks.withoutTenantScope).toHaveBeenCalledWith("platform", expect.any(Function));
    expect(mocks.withTenant).toHaveBeenCalledWith("biz-1", expect.any(Function));
    expect(mocks.approveSafeBatch).toHaveBeenCalledWith("biz-1", "run-1", {
      userId: "user-1",
      name: "مدیر",
    });
    expect(mocks.apply).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: "biz-1", runId: "run-1", locationId: "loc-1" }),
    );
    expect(mocks.queueImportJob).toHaveBeenCalledWith("biz-1", "job-1");
  });

  it("does nothing when there is no open run", async () => {
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    expect(await runImportReconciliationTick()).toBe(0);
    expect(mocks.withTenant).not.toHaveBeenCalled();
  });

  it("parks a job with unresolved conflicts visibly instead of leaving it ready", async () => {
    mocks.apply.mockResolvedValue({
      summary: { run: { status: "partially_applied" }, counts: { read: 3 } },
      crossCheck: { ok: false, problems: [] },
    });
    await runImportReconciliationTick();
    expect(mocks.queueImportJob).not.toHaveBeenCalled();
    const update = mocks.query.mock.calls.find((call) =>
      String(call[0]).includes("reconciliation_review_required"),
    );
    expect(update).toBeDefined();
  });
});
