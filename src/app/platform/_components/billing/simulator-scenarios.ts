/**
 * #1379 — bounded local-only saved simulator scenarios.
 *
 * Scenarios live only in the browser's localStorage: there is no server route,
 * database table or schema change. Reads tolerate malformed/old storage and the
 * list is capped so saved drafts cannot grow without bound.
 */
export type SimulatorScenarioMode = "plan" | "payg" | "hybrid";

export interface SimulatorScenarioInput {
  mode: SimulatorScenarioMode;
  planKey: string;
  termMonths: string;
  policyVersion: string;
  couponCode: string;
  couponMode: "manual" | "live";
  couponKind: "percent" | "fixed";
  couponValue: string;
  businessId: string;
  meterKey: string;
  quantity: string;
  serviceIdentity: string;
  seconds: string;
}

export interface SavedSimulatorScenario {
  id: string;
  name: string;
  savedAt: string;
  input: SimulatorScenarioInput;
}

export const SIMULATOR_SCENARIOS_STORAGE_KEY = "bimiz:billing:simulator-scenarios:v1";
export const MAX_SIMULATOR_SCENARIOS = 20;
export const MAX_SIMULATOR_SCENARIO_NAME = 60;

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseInput(raw: unknown): SimulatorScenarioInput | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const mode = value.mode;
  if (mode !== "plan" && mode !== "payg" && mode !== "hybrid") return null;
  return {
    mode,
    planKey: text(value.planKey, "pro"),
    termMonths: text(value.termMonths, "3"),
    policyVersion: text(value.policyVersion),
    couponCode: text(value.couponCode),
    couponMode: value.couponMode === "live" ? "live" : "manual",
    couponKind: value.couponKind === "fixed" ? "fixed" : "percent",
    couponValue: text(value.couponValue),
    businessId: text(value.businessId),
    meterKey: text(value.meterKey, "messaging.sms_segment"),
    quantity: text(value.quantity, "100"),
    serviceIdentity: text(value.serviceIdentity, "app:accounting"),
    seconds: text(value.seconds, "3600"),
  };
}

export function parseSimulatorScenarios(raw: string | null): SavedSimulatorScenario[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const scenarios: SavedSimulatorScenario[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const id = text(entry.id).trim();
      const name = text(entry.name).trim().slice(0, MAX_SIMULATOR_SCENARIO_NAME);
      const input = parseInput(entry.input);
      if (!id || !name || !input) continue;
      scenarios.push({
        id,
        name,
        savedAt: text(entry.savedAt),
        input,
      });
      if (scenarios.length >= MAX_SIMULATOR_SCENARIOS) break;
    }
    return scenarios;
  } catch {
    return [];
  }
}

export function readSimulatorScenarios(): SavedSimulatorScenario[] {
  if (typeof window === "undefined") return [];
  try {
    return parseSimulatorScenarios(window.localStorage.getItem(SIMULATOR_SCENARIOS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function writeSimulatorScenarios(scenarios: SavedSimulatorScenario[]): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(
      SIMULATOR_SCENARIOS_STORAGE_KEY,
      JSON.stringify(scenarios.slice(0, MAX_SIMULATOR_SCENARIOS)),
    );
    return true;
  } catch {
    return false;
  }
}

function newScenarioId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `scenario-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Save a snapshot under `name`, replacing an earlier local scenario with the
 * same name and keeping the newest entries bounded.
 */
export function upsertSimulatorScenario(
  existing: SavedSimulatorScenario[],
  name: string,
  input: SimulatorScenarioInput,
  savedAt = new Date().toISOString(),
): SavedSimulatorScenario[] {
  const trimmed = name.trim().slice(0, MAX_SIMULATOR_SCENARIO_NAME);
  const previous = existing.find((scenario) => scenario.name === trimmed);
  const entry: SavedSimulatorScenario = {
    id: previous?.id ?? newScenarioId(),
    name: trimmed,
    savedAt,
    input,
  };
  return [entry, ...existing.filter((scenario) => scenario.id !== entry.id)].slice(
    0,
    MAX_SIMULATOR_SCENARIOS,
  );
}
