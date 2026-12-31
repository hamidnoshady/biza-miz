import { describe, expect, it } from "vitest";
import {
  MAX_SIMULATOR_SCENARIOS,
  parseSimulatorScenarios,
  upsertSimulatorScenario,
  type SimulatorScenarioInput,
} from "./simulator-scenarios";

const VALID_INPUT: SimulatorScenarioInput = {
  mode: "plan",
  planKey: "pro",
  termMonths: "3",
  policyVersion: "",
  couponCode: "",
  couponMode: "manual",
  couponKind: "percent",
  couponValue: "",
  businessId: "",
  meterKey: "messaging.sms_segment",
  quantity: "100",
  serviceIdentity: "app:accounting",
  seconds: "3600",
};

describe("simulator local scenarios", () => {
  it("tolerates malformed storage and drops invalid entries", () => {
    expect(parseSimulatorScenarios(null)).toEqual([]);
    expect(parseSimulatorScenarios("not-json")).toEqual([]);
    expect(parseSimulatorScenarios(JSON.stringify({ nope: true }))).toEqual([]);
    const parsed = parseSimulatorScenarios(
      JSON.stringify([
        { id: "a", name: "bad-mode", input: { ...VALID_INPUT, mode: "point" } },
        { id: "", name: "missing-id", input: VALID_INPUT },
        { id: "b", name: " valid ", input: VALID_INPUT },
        null,
      ]),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: "b", name: "valid", input: VALID_INPUT });
  });

  it("accepts valid entries and bounds the stored list", () => {
    const raw = JSON.stringify(
      Array.from({ length: MAX_SIMULATOR_SCENARIOS + 5 }, (_, index) => ({
        id: `id-${index}`,
        name: `scenario-${index}`,
        savedAt: "2026-01-10T10:00:00.000Z",
        input: VALID_INPUT,
      })),
    );
    const parsed = parseSimulatorScenarios(raw);
    expect(parsed).toHaveLength(MAX_SIMULATOR_SCENARIOS);
    expect(parsed[0].name).toBe("scenario-0");
  });

  it("replaces an existing same-name scenario and keeps the newest entries bounded", () => {
    const scenarios = Array.from({ length: MAX_SIMULATOR_SCENARIOS }, (_, index) => ({
      id: `id-${index}`,
      name: `scenario-${index}`,
      savedAt: "2026-01-10T10:00:00.000Z",
      input: VALID_INPUT,
    }));
    const replaced = upsertSimulatorScenario(
      scenarios,
      "scenario-3",
      { ...VALID_INPUT, mode: "payg" },
      "2026-01-11T10:00:00.000Z",
    );
    expect(replaced).toHaveLength(MAX_SIMULATOR_SCENARIOS);
    expect(replaced[0]).toMatchObject({ id: "id-3", name: "scenario-3" });
    expect(replaced[0].input.mode).toBe("payg");
    expect(replaced.filter((scenario) => scenario.name === "scenario-3")).toHaveLength(1);

    const added = upsertSimulatorScenario(
      scenarios,
      "newest",
      VALID_INPUT,
      "2026-01-12T10:00:00.000Z",
    );
    expect(added).toHaveLength(MAX_SIMULATOR_SCENARIOS);
    expect(added[0].name).toBe("newest");
    expect(added.some((scenario) => scenario.name === `scenario-${MAX_SIMULATOR_SCENARIOS - 1}`)).toBe(false);
  });
});
