import { getSetting, SETTING_KEYS } from "./settings";
import type { Industry } from "./industries";

/**
 * The POS screen's three configurable behaviours (issue: unified POS V19).
 *
 * They are business-level settings, not props a cashier can flip: the POS
 * itself renders no settings button or drawer. `requireCustomer` makes the
 * checkout walk through the customer step (a one-tap «مهمان» still satisfies
 * it), `requireTable` gates a café's dine-in sale on a table, and `defaultMode`
 * picks which of the two selling modes opens first. A future Settings section
 * writes the same row; until then the server resolves the industry default.
 */
export interface PosUiSettings {
  requireCustomer: boolean;
  requireTable: boolean;
  defaultMode: "easy" | "normal";
}

export const DEFAULT_POS_UI_SETTINGS: PosUiSettings = {
  requireCustomer: true,
  requireTable: true,
  defaultMode: "easy",
};

/** The mode a trade opens in before anybody configures it. */
export function defaultPosModeFor(industry: Industry): "easy" | "normal" {
  return industry === "food_service" ? "easy" : "normal";
}

export function resolvePosUiSettings(
  industry: Industry,
  stored: Partial<PosUiSettings> | null | undefined,
): PosUiSettings {
  return {
    requireCustomer:
      typeof stored?.requireCustomer === "boolean"
        ? stored.requireCustomer
        : DEFAULT_POS_UI_SETTINGS.requireCustomer,
    requireTable:
      typeof stored?.requireTable === "boolean" ? stored.requireTable : DEFAULT_POS_UI_SETTINGS.requireTable,
    defaultMode:
      stored?.defaultMode === "easy" || stored?.defaultMode === "normal"
        ? stored.defaultMode
        : defaultPosModeFor(industry),
  };
}

export async function readPosUiSettings(businessId: string, industry: Industry): Promise<PosUiSettings> {
  const stored = await getSetting<Partial<PosUiSettings>>(businessId, SETTING_KEYS.posUi);
  return resolvePosUiSettings(industry, stored);
}
