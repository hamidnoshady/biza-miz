import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  withTenantTransaction: vi.fn(),
  getArAging: vi.fn(),
  audit: vi.fn(),
  notification: vi.fn(),
  executor: vi.fn(),
  settings: vi.fn(),
  actionGate: vi.fn(),
  unattended: vi.fn(),
}));

vi.mock("./db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./db")>()),
  query: mocks.query,
  withTenantTransaction: mocks.withTenantTransaction,
}));
vi.mock("./tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tenant-context")>()),
  getTenantScope: () => ({
    kind: "business", businessId: "biz-1", locationId: null, userId: "owner-1",
  }),
}));
vi.mock("./ar-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ar-service")>()),
  getArAging: mocks.getArAging,
}));
vi.mock("./ai-action-audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-action-audit")>()),
  createAiActionAudit: mocks.audit,
}));
vi.mock("./ai-human-approval", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-human-approval")>()),
  runAiExecutor: mocks.executor,
}));
vi.mock("./notification-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notification-events")>()),
  recordNotification: mocks.notification,
}));
vi.mock("./ai-service-activation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-service-activation")>()),
  aiActionServiceGate: mocks.actionGate,
}));
vi.mock("./ai-autopilot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-autopilot")>()),
  evaluateUnattendedAction: mocks.unattended,
}));
vi.mock("./ai-autopilot-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-autopilot-service")>()),
  getAutopilotSettings: mocks.settings,
}));
vi.mock("./ai-amount-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai-amount-context")>()),
  autopilotAmountContext: vi.fn(async () => ({})),
}));

import { AUTOPILOT_EXECUTORS } from "./ai-autopilot-executors";

const now = new Date("2026-12-26T09:00:00.000Z");
const version = "1798275600.000000";
const CONTEXT = {
  businessId: "biz-1",
  authorizedByUserId: "actor-1",
  payload: { id: "automation-1" },
};

function automationRow() {
  return {
    id: "automation-1",
    business_id: "biz-1",
    location_id: null,
    project_id: null,
    name: "قاعدهٔ مالی",
    trigger_kind: "manual",
    event_kind: null,
    schedule_hour: null,
    schedule_weekday: null,
    conditions: { all: [{ field: "receivableTotalRial", op: "gte", value: 1 }] },
    action_type: "journal.manual.propose",
    action_payload: {},
    approval_mode: "ask",
    enabled: true,
    created_by: "owner-1",
    authorized_by: null,
    created_at: now,
    updated_at: now,
    last_run_at: null,
    definition_version: version,
  };
}

function lockedRow() {
  return {
    location_id: null,
    approval_mode: "ask",
    action_type: "journal.manual.propose",
    same_payload: true,
    same_version: true,
    same_rule: true,
    active_location: true,
    authorizer_is_owner: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withTenantTransaction.mockImplementation(async (_id: string, fn: () => unknown) => fn());
  mocks.audit.mockResolvedValue("audit-1");
  mocks.settings.mockResolvedValue({});
  mocks.actionGate.mockResolvedValue({ allowed: true });
  mocks.getArAging.mockResolvedValue({ rows: [], totals: { total: 10 } });
  mocks.unattended.mockReturnValue({
    decision: "needs_confirmation", reasonCode: "approval_requested", reasonFa: "در انتظار تأیید",
  });
});

describe("ai.automation.run executor owner boundary", () => {
  it("refuses a non-owner on a business-fact rule without claiming or firing a run", async () => {
    const calls: string[] = [];
    mocks.query.mockImplementation(async (sql: string) => {
      calls.push(sql);
      if (sql.includes("SELECT role, is_active FROM users")) return { rows: [{ role: "manager", is_active: true }] };
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) {
        return { rows: [automationRow()] };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await AUTOPILOT_EXECUTORS.aiAutomationRun({
      ...CONTEXT,
      payload: { id: "automation-1" },
    });

    expect(result).toEqual({
      ok: false,
      result: { error: "fact_access_required" },
      errorCode: "fact_access_required",
    });
    expect(calls.some((sql) => sql.includes("INSERT INTO ai_automation_runs"))).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
    expect(mocks.notification).not.toHaveBeenCalled();
  });

  it("executes an owner's business-fact rule through the shared guarded run path", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT role, is_active FROM users")) return { rows: [{ role: "owner", is_active: true }] };
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) {
        return { rows: [automationRow()] };
      }
      if (sql.includes("FOR UPDATE")) return { rows: [lockedRow()] };
      if (sql.includes("SELECT id FROM ai_automation_runs")) return { rows: [] };
      if (sql.includes("INSERT INTO ai_automation_runs")) return { rows: [{ id: "run-1" }] };
      return { rows: [], rowCount: 1 };
    });

    const result = await AUTOPILOT_EXECUTORS.aiAutomationRun({
      ...CONTEXT,
      payload: { id: "automation-1" },
    });

    expect(result).toEqual({
      ok: true,
      result: { run: { runId: "run-1", outcome: "pending_approval" } },
    });
    expect(mocks.getArAging).toHaveBeenCalledWith("biz-1");
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.unattended).toHaveBeenCalledTimes(1);
  });

  it("refuses an inactive owner on a business-fact rule with fact_access_required", async () => {
    const calls: string[] = [];
    mocks.query.mockImplementation(async (sql: string) => {
      calls.push(sql);
      if (sql.includes("SELECT role, is_active FROM users")) return { rows: [{ role: "owner", is_active: false }] };
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) {
        return { rows: [automationRow()] };
      }
      return { rows: [], rowCount: 0 };
    });

    const result = await AUTOPILOT_EXECUTORS.aiAutomationRun({
      ...CONTEXT,
      payload: { id: "automation-1" },
    });

    expect(result).toEqual({
      ok: false,
      result: { error: "fact_access_required" },
      errorCode: "fact_access_required",
    });
    expect(calls.some((sql) => sql.includes("INSERT INTO ai_automation_runs"))).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
    expect(mocks.notification).not.toHaveBeenCalled();
  });

  it("fails closed without querying when authorizedByUserId is null", async () => {
    const result = await AUTOPILOT_EXECUTORS.aiAutomationRun({
      ...CONTEXT,
      authorizedByUserId: null,
      payload: { id: "automation-1" },
    });

    expect(result).toEqual({
      ok: false,
      result: { error: "unauthenticated" },
      errorCode: "unauthenticated",
    });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
    expect(mocks.notification).not.toHaveBeenCalled();
  });
});
