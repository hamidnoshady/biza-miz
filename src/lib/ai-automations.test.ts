import { describe, expect, it } from "vitest";
import {
  automationErrorMessage,
  evaluateConditions,
  explainAutomationConditions,
  isAutomationBusinessFact,
  selectableAutomationActions,
  validateAutomation,
  validateAutomationConditions,
  type AutomationFacts,
} from "./ai-automations";
import { ACTION_CATALOG } from "./ai";

const facts: AutomationFacts = {
  receivableTotalRial: 6_000_000,
  payableTotalRial: 1_000_000,
  stockValuationRial: 40_000_000,
  weekday: 3,
  hour: 9,
};

describe("Phase D — automation condition evaluator", () => {
  it("an empty document always matches", () => {
    expect(evaluateConditions({}, facts)).toBe(true);
  });

  it("all-of is AND", () => {
    expect(
      evaluateConditions(
        { all: [{ field: "receivableTotalRial", op: "gte", value: 5_000_000 }] },
        facts,
      ),
    ).toBe(true);
    expect(
      evaluateConditions(
        {
          all: [
            { field: "receivableTotalRial", op: "gte", value: 5_000_000 },
            { field: "payableTotalRial", op: "gte", value: 5_000_000 },
          ],
        },
        facts,
      ),
    ).toBe(false);
  });

  it("any-of is OR", () => {
    expect(
      evaluateConditions(
        {
          any: [
            { field: "payableTotalRial", op: "gte", value: 5_000_000 },
            { field: "stockValuationRial", op: "gte", value: 5_000_000 },
          ],
        },
        facts,
      ),
    ).toBe(true);
  });

  it("supports gt, lt, neq, in and inclusive between without coercion", () => {
    expect(evaluateConditions({ all: [{ field: "hour", op: "gt", value: 8 }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "hour", op: "lt", value: 9 }] }, facts)).toBe(false);
    expect(evaluateConditions({ all: [{ field: "weekday", op: "neq", value: 4 }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "weekday", op: "in", value: [0, 3, 5] }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "weekday", op: "in", value: [0, 5] }] }, facts)).toBe(false);
    expect(evaluateConditions({ all: [{ field: "hour", op: "between", value: [9, 12] }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "hour", op: "between", value: [6, 8] }] }, facts)).toBe(false);
  });

  it("always fails a referenced fact that was not read and explains every comparison", () => {
    const doc = {
      all: [{ field: "lowStockSkuCount" as const, op: "gt" as const, value: 2 }],
      any: [{ field: "hour" as const, op: "in" as const, value: [9, 10] }],
    };
    expect(evaluateConditions(doc, {})).toBe(false);
    const explained = explainAutomationConditions(doc, { lowStockSkuCount: 4, hour: 9 });
    expect(explained.conditionsMet).toBe(true);
    expect(explained.all[0]).toMatchObject({ actual: 4, matched: true });
    expect(explained.any[0]).toMatchObject({ actual: 9, matched: true });
    expect(isAutomationBusinessFact("receivableTotalRial")).toBe(true);
    expect(isAutomationBusinessFact("hour")).toBe(false);
  });

  it("lets any-of pass when one branch holds even if another fact was not read", () => {
    const doc = {
      any: [
        { field: "lowStockSkuCount" as const, op: "gt" as const, value: 2 },
        { field: "hour" as const, op: "eq" as const, value: 9 },
      ],
    };
    expect(evaluateConditions(doc, { hour: 9 })).toBe(true);
    const explained = explainAutomationConditions(doc, { hour: 9 });
    expect(explained.any[0]).toMatchObject({ actual: null, matched: false });
    expect(explained.any[1]).toMatchObject({ actual: 9, matched: true });
    expect(evaluateConditions({
      all: [{ field: "lowStockSkuCount", op: "gt", value: 2 }],
      any: [{ field: "hour", op: "eq", value: 9 }],
    }, { hour: 9 })).toBe(false);
  });

  it("all-of AND any-of together", () => {
    expect(
      evaluateConditions(
        {
          all: [{ field: "weekday", op: "eq", value: 3 }],
          any: [
            { field: "hour", op: "lte", value: 6 },
            { field: "hour", op: "gte", value: 8 },
          ],
        },
        facts,
      ),
    ).toBe(true);
    // all-of fails => whole doc fails even though any-of holds
    expect(
      evaluateConditions(
        {
          all: [{ field: "weekday", op: "eq", value: 5 }],
          any: [{ field: "hour", op: "gte", value: 8 }],
        },
        facts,
      ),
    ).toBe(false);
  });
});

describe("Phase D — automation validation", () => {
  const base = {
    name: "یادآور مطالبات",
    triggerKind: "schedule",
    scheduleHour: 9,
    actionType: "journal.manual.propose",
  };

  it("accepts a well-formed scheduled automation", () => {
    const result = validateAutomation({
      ...base,
      conditions: { all: [{ field: "receivableTotalRial", op: "gte", value: 5_000_000 }] },
      actionPayload: { note: "بررسی مطالبات" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.triggerKind).toBe("schedule");
    expect(result.value.scheduleHour).toBe(9);
    expect(result.value.conditions.all?.length).toBe(1);
    expect(result.value.approvalMode).toBe("ask");
  });

  it("enforces the trigger shape — a schedule needs an hour, an event needs a kind", () => {
    expect(validateAutomation({ ...base, scheduleHour: undefined }).ok).toBe(false);
    const event = validateAutomation({
      name: "x",
      triggerKind: "event",
      eventKind: "day_close",
      actionType: "journal.manual.propose",
    });
    expect(event.ok).toBe(true);
    const badEvent = validateAutomation({
      name: "x",
      triggerKind: "event",
      eventKind: "not_a_real_event",
      actionType: "journal.manual.propose",
    });
    expect(badEvent.ok).toBe(false);
    if (!badEvent.ok) expect(badEvent.errors).toContain("invalid_event_kind");
  });

  it("rejects an unknown condition field and operator, never ignores them", () => {
    const badField = validateAutomation({
      ...base,
      conditions: { all: [{ field: "totally_made_up", op: "gte", value: 1 }] },
    });
    expect(badField.ok).toBe(false);
    if (!badField.ok) expect(badField.errors.some((e) => e.startsWith("unknown_field:"))).toBe(true);

    const badOp = validateAutomation({
      ...base,
      conditions: { all: [{ field: "hour", op: "near", value: 1 }] },
    });
    expect(badOp.ok).toBe(false);
    if (!badOp.ok) expect(badOp.errors.some((e) => e.startsWith("unknown_operator:"))).toBe(true);
  });

  it("rejects an unknown action and every coworker-only action", () => {
    const bad = validateAutomation({ ...base, actionType: "not.an.action" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toContain("unknown_action:not.an.action");

    const coworkerOnly = Object.keys(ACTION_CATALOG).find(
      (type) => ACTION_CATALOG[type as keyof typeof ACTION_CATALOG].coworkerOnly,
    )!;
    const result = validateAutomation({ ...base, actionType: coworkerOnly });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain(`unknown_action:${coworkerOnly}`);
  });

  it("requires a name and bounds the condition count", () => {
    expect(validateAutomation({ ...base, name: "" }).ok).toBe(false);
    const many = Array.from({ length: 11 }, () => ({
      field: "hour" as const,
      op: "gte" as const,
      value: 1,
    }));
    const result = validateAutomation({ ...base, conditions: { all: many } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain("too_many_conditions");
  });

  it("bounds typed list, range, scalar and nested condition shapes", () => {
    const fields = validateAutomation({
      ...base,
      conditions: {
        all: [{ field: "lowStockSkuCount", op: "in", value: [1, 3, 3] }],
        any: [{ field: "hour", op: "between", value: [8, 12] }],
      },
    });
    expect(fields.ok).toBe(true);
    if (fields.ok) {
      expect(fields.value.conditions.all?.[0]).toEqual({
        field: "lowStockSkuCount", op: "in", value: [1, 3],
      });
    }
    for (const bad of [
      { all: "not-an-array" },
      { all: [{ field: "hour", op: "in", value: [] }] },
      { all: [{ field: "hour", op: "in", value: Array.from({ length: 21 }, (_, i) => i) }] },
      { all: [{ field: "hour", op: "between", value: [12, 8] }] },
      { all: [{ field: "hour", op: "between", value: [8] }] },
      { all: [{ field: "hour", op: "gte", value: 1.5 }] },
      { all: [{ field: "hour", op: "gte", value: "9" }] },
      { all: [{ field: "hour", op: "gte", value: 24 }] },
      { all: [{ field: "weekday", op: "gte", value: -1 }] },
      { all: [{ field: "hour", op: "gte", value: 9, extra: true }] },
      { all: [{ field: "hour", op: "gte", value: 9, nested: { all: [] } }] },
      { not: [] },
    ]) {
      expect(validateAutomationConditions(bad).ok).toBe(false);
    }
  });

  it("validates cooldown defaults per trigger and bounded explicit minutes", () => {
    const schedule = validateAutomation(base);
    expect(schedule.ok && schedule.value.cooldownMinutes).toBe(0);
    const event = validateAutomation({
      name: "x", triggerKind: "event", eventKind: "day_close",
      actionType: "journal.manual.propose",
    });
    expect(event.ok && event.value.cooldownMinutes).toBe(5);
    expect(validateAutomation({ ...base, cooldownMinutes: 12 }).ok).toBe(true);
    expect(validateAutomation({
      ...base, triggerKind: "manual", scheduleHour: undefined, cooldownMinutes: 0,
    }).ok).toBe(true);
    for (const cooldownMinutes of [-1, 1.5, 1_441, "5"]) {
      expect(validateAutomation({ ...base, cooldownMinutes }).ok).toBe(false);
    }
    const manualCooldown = validateAutomation({
      name: "x", triggerKind: "manual", scheduleHour: undefined,
      actionType: "journal.manual.propose", cooldownMinutes: 5,
    });
    expect(manualCooldown.ok).toBe(false);
    if (!manualCooldown.ok) expect(manualCooldown.errors).toContain("invalid_cooldown");
  });

  it("selectable actions exclude coworker-only ones", () => {
    for (const type of selectableAutomationActions()) {
      expect(ACTION_CATALOG[type].coworkerOnly).toBeFalsy();
    }
  });

  it("explains error codes in Persian", () => {
    expect(automationErrorMessage("name_required")).toContain("نام");
    expect(automationErrorMessage("unknown_field:foo")).toContain("فیلد");
    expect(automationErrorMessage("unknown_action:foo")).toContain("عملیات");
    expect(automationErrorMessage("owner_required")).toContain("مالک");
  });
});
