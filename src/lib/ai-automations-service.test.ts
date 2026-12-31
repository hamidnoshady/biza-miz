import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  withTenantTransaction: vi.fn(),
  projectExists: vi.fn(),
  getArAging: vi.fn(),
  getApAging: vi.fn(),
  summarizeWebsiteQueue: vi.fn(),
  audit: vi.fn(),
  notification: vi.fn(),
  executor: vi.fn(),
  settings: vi.fn(),
  feature: vi.fn(),
  actionGate: vi.fn(),
  unattended: vi.fn(),
}));

vi.mock("./db", () => ({
  query: mocks.query,
  withTenantTransaction: mocks.withTenantTransaction,
}));
vi.mock("./tenant-context", () => ({
  getTenantScope: () => ({
    kind: "business", businessId: "biz-1", locationId: null, userId: "owner-1",
  }),
}));
vi.mock("./ai-projects", () => ({ projectExistsForBusiness: mocks.projectExists }));
vi.mock("./ai-proactive", () => ({
  localBusinessClock: () => ({ dateKey: "2026-12-26", hour: 9, weekday: 0 }),
  DEFAULT_PROACTIVE_TIMEZONE: "Asia/Tehran",
  compactProactiveFacts: (value: unknown) => value,
}));
vi.mock("./ar-service", () => ({
  getArAging: mocks.getArAging,
  UNKNOWN_CUSTOMER_KEY: "unknown",
}));
vi.mock("./ap-service", () => ({
  getApAging: mocks.getApAging,
  UNKNOWN_SUPPLIER_KEY: "unknown",
}));
vi.mock("./ai-coworker", () => ({
  COWORKER_TRIGGER_KINDS: ["manual", "schedule", "event"],
  COWORKER_EVENT_KINDS: ["shift_open", "shift_close", "day_close"],
  isCoworkerEventKind: (value: unknown) => ["shift_open", "shift_close", "day_close"].includes(String(value)),
  isCoworkerTriggerKind: (value: unknown) => ["manual", "schedule", "event"].includes(String(value)),
  dedupeKeyForEvent: (id: string) => `event:${id}`,
  dedupeKeyForManual: (now: Date) => `manual:${now.toISOString()}`,
  scheduleDedupeKeyIfDue: () => "schedule:2026-12-26:09",
}));
vi.mock("./ai-service-activation", () => ({ aiActionServiceGate: mocks.actionGate }));
vi.mock("./ai-autopilot", () => ({ evaluateUnattendedAction: mocks.unattended }));
vi.mock("./ai-human-approval", () => ({ runAiExecutor: mocks.executor }));
vi.mock("./ai-amount-context", () => ({ autopilotAmountContext: vi.fn(async () => ({})) }));
vi.mock("./ai-autopilot-service", () => ({ getAutopilotSettings: mocks.settings }));
vi.mock("./ai-action-audit", () => ({ createAiActionAudit: mocks.audit }));
vi.mock("./notification-events", () => ({ recordNotification: mocks.notification }));
vi.mock("./notifications", () => ({ notificationDedupeKey: (key: string, id: string) => `${key}:${id}` }));
vi.mock("./features", () => ({ isFeatureEnabled: mocks.feature }));
vi.mock("./website/catalog-service", () => ({ summarizeWebsiteQueue: mocks.summarizeWebsiteQueue }));

import {
  createAutomation,
  fireEventAutomations,
  previewAutomation,
  runAutomationForMember,
  runAutomationNow,
} from "./ai-automations-service";

const now = new Date("2026-12-26T09:00:00.000Z");
const version = "1798275600.000000";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "automation-1",
    business_id: "biz-1",
    location_id: null,
    project_id: null,
    name: "قاعدهٔ آزمایشی",
    trigger_kind: "manual",
    event_kind: null,
    schedule_hour: null,
    schedule_weekday: null,
    conditions: {},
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
    ...overrides,
  };
}

function locked(overrides: Record<string, unknown> = {}) {
  return {
    location_id: null,
    approval_mode: "ask",
    action_type: "journal.manual.propose",
    same_payload: true,
    same_version: true,
    same_rule: true,
    active_location: true,
    authorizer_is_owner: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withTenantTransaction.mockImplementation(async (_id: string, fn: () => unknown) => fn());
  mocks.feature.mockResolvedValue(true);
  mocks.audit.mockResolvedValue("audit-1");
  mocks.settings.mockResolvedValue({});
  mocks.actionGate.mockResolvedValue({ allowed: true });
  mocks.unattended.mockReturnValue({
    decision: "needs_confirmation", reasonCode: "approval_requested", reasonFa: "در انتظار تأیید",
  });
});

const authoringInput = {
  name: "قاعدهٔ دسترسی",
  triggerKind: "manual" as const,
  conditions: {
    all: [{ field: "receivableTotalRial" as const, op: "gte" as const, value: 1 }],
  },
  actionType: "journal.manual.propose" as const,
  approvalMode: "ask" as const,
};

describe("automation authoring fact access", () => {
  it("derives owner fact permission server-side when the caller omitted it", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT role, is_active FROM users")) {
        return { rows: [{ role: "owner", is_active: true }] };
      }
      if (sql.includes("INSERT INTO ai_automations")) {
        return { rows: [row({ conditions: authoringInput.conditions })] };
      }
      throw new Error(`unexpected authoring query: ${sql}`);
    });

    const result = await createAutomation("biz-1", authoringInput, {
      userId: "owner-1", authorizedBy: "owner-1",
    });
    expect(result.ok).toBe(true);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO ai_automations"))).toBe(true);
  });

  it("denies business facts to a non-owner even when the caller omitted the flag", async () => {
    mocks.query.mockResolvedValue({ rows: [{ role: "manager", is_active: true }] });
    await expect(createAutomation("biz-1", authoringInput, {
      userId: "member-1", authorizedBy: "member-1",
    })).resolves.toEqual({ ok: false, errors: ["fact_access_required"] });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query.mock.calls[0][0]).toContain("SELECT role, is_active FROM users");
  });
});

describe("automation executability and dry-run preview", () => {
  it("does not propose or audit a retired action; the !isKnownAction guard records a failed run", async () => {
    const retired = row({ action_type: "retired.verb" });
    const calls: { sql: string; args: unknown[] }[] = [];
    mocks.query.mockImplementation(async (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (sql.includes("ORDER BY created_at DESC")) return { rows: [] };
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) return { rows: [retired] };
      if (sql.includes("FOR UPDATE")) {
        return { rows: [locked({ action_type: "retired.verb" })] };
      }
      if (sql.includes("FROM ai_automation_runs") && sql.includes("dedupe_key = $3")) return { rows: [] };
      if (sql.includes("INSERT INTO ai_automation_runs")) return { rows: [{ id: "run-1" }] };
      return { rows: [], rowCount: 1 };
    });

    const result = await runAutomationNow("biz-1", "automation-1", now);
    expect(result).toEqual({ runId: "run-1", outcome: "failed" });
    const finish = calls.find((call) => call.sql.includes("UPDATE ai_automation_runs"));
    expect(finish?.args).toEqual(expect.arrayContaining(["failed", "retired.verb", "unknown_action"]));
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
    expect(mocks.notification).not.toHaveBeenCalled();
  });

  it("previews selected conditions and facts without writing anything", async () => {
    const conditions = {
      all: [
        { field: "receivableTotalRial", op: "gt", value: 5 },
        { field: "lowStockSkuCount", op: "between", value: [1, 3] },
      ],
    };
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) {
        return { rows: [row({ conditions })] };
      }
      if (sql.includes("SELECT count(*)::text AS count FROM (")) return { rows: [{ count: "2" }] };
      throw new Error(`unexpected preview query: ${sql}`);
    });
    mocks.getArAging.mockResolvedValue({
      rows: [
        { customerId: "customer-1", current: 0, d31_60: 0, d61_90: 0, over90: 0, total: 0 },
        { customerId: "customer-2", current: 0, d31_60: 0, d61_90: 0, over90: 0, total: 0 },
      ],
      totals: { total: 10 },
    });

    const preview = await previewAutomation("biz-1", "automation-1", now, true);
    expect(preview).toMatchObject({
      facts: { receivableTotalRial: 10, lowStockSkuCount: 2 },
      conditionsMet: true,
      wouldFire: true,
      blockedBy: null,
      cooldownMinutes: 0,
    });
    expect(preview?.evaluation.all.every((entry) => entry.matched && entry.actual !== null)).toBe(true);
    expect(mocks.getApAging).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.every(([sql]) => {
      const text = String(sql).trimStart();
      return text.startsWith("SELECT");
    })).toBe(true);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
  });

  it("fails closed for business-fact previews when the caller omits the owner flag", async () => {
    mocks.query.mockResolvedValue({ rows: [row({
      conditions: { all: [{ field: "receivableTotalRial", op: "gte", value: 1 }] },
    })] });
    const preview = await previewAutomation("biz-1", "automation-1", now);
    expect(preview).toMatchObject({
      facts: {}, conditionsMet: false, wouldFire: false, blockedBy: "fact_access_required",
    });
    expect(mocks.getArAging).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("keeps business-wide fact previews on the owner side and does not read facts for a member", async () => {
    mocks.query.mockResolvedValue({ rows: [row({
      conditions: { all: [{ field: "receivableTotalRial", op: "gte", value: 1 }] },
    })] });
    const preview = await previewAutomation("biz-1", "automation-1", now, false);
    expect(preview).toMatchObject({
      facts: {}, conditionsMet: false, wouldFire: false, blockedBy: "fact_access_required",
    });
    expect(mocks.getArAging).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});

describe("automation cooldown and event hook", () => {
  it("throttles an automatic trigger before any facts, proposal, audit or notification", async () => {
    const eventRow = row({
      trigger_kind: "event", event_kind: "day_close",
      conditions: { cooldownMinutes: 5 },
    });
    const calls: { sql: string; args: unknown[] }[] = [];
    mocks.query.mockImplementation(async (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (sql.includes("FROM locations WHERE business_id = $1 AND id = $2 AND is_active")) return { rows: [{ id: "loc-1" }] };
      if (sql.includes("FROM ai_coworker_events")) return { rows: [{ id: "event-1" }] };
      if (sql.includes("FROM ai_automations WHERE business_id = $1 ORDER BY created_at DESC")) return { rows: [eventRow] };
      if (sql.includes("FOR UPDATE")) return { rows: [locked()] };
      if (sql.includes("FROM ai_automation_runs") && sql.includes("dedupe_key = $3")) return { rows: [] };
      if (sql.includes("SELECT EXISTS (SELECT 1 FROM ai_automation_runs")) return { rows: [{ active: true }] };
      if (sql.includes("INSERT INTO ai_automation_runs")) return { rows: [{ id: "run-throttled" }] };
      return { rows: [], rowCount: 1 };
    });

    const claimed = await fireEventAutomations("biz-1", {
      eventId: "event-1", kind: "day_close", locationId: "loc-1", occurredAt: now,
    });
    expect(claimed).toBe(0);
    const insert = calls.find((call) => call.sql.includes("INSERT INTO ai_automation_runs"));
    expect(insert?.args).toContain("cooldown_active");
    expect(insert?.sql).toContain("finished_at");
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.executor).not.toHaveBeenCalled();
    expect(mocks.unattended).not.toHaveBeenCalled();
    expect(mocks.notification).not.toHaveBeenCalled();
  });

  it("returns cooldown_active to a manual caller without spending its retry key", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM ai_automations WHERE business_id = $1 AND id = $2")) {
        return { rows: [row({
          trigger_kind: "schedule", schedule_hour: 9, conditions: { cooldownMinutes: 5 },
        })] };
      }
      if (sql.includes("FOR UPDATE")) return { rows: [locked()] };
      if (sql.includes("FROM ai_automation_runs") && sql.includes("dedupe_key = $3")) return { rows: [] };
      if (sql.includes("SELECT EXISTS (SELECT 1 FROM ai_automation_runs")) return { rows: [{ active: true }] };
      return { rows: [], rowCount: 0 };
    });
    const result = await runAutomationForMember({
      businessId: "biz-1", automationId: "automation-1", actorUserId: "owner-1",
      isOwner: true, requestKey: "4c88d2f5-7aa4-4a10-8fc3-6d254989eef7",
    });
    expect(result).toEqual({ ok: false, error: "cooldown_active" });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO ai_automation_runs"))).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
