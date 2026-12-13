/**
 * Phase 45 — what a Hybrid desktop reads from the cloud and does not own: the
 * branch's own settings (the business-day start that decides which day a
 * night's bills belong to) and the switches the super-admin console flips
 * (features, app availability). Pairing copied these once; this keeps them
 * current. Pure: shape validation, a stable hash, and the state transitions.
 */
import { createHash } from "node:crypto";
import { isAppAvailabilityState, type AppAvailabilityRecord } from "./app-availability";
import { APP_KEYS, type AppKey } from "./apps";
import { DEFAULT_ORDER_CONTROL_POLICY, normalizeOrderControlPolicy } from "./order-controls";
import { TIMEZONE_RE, timezoneIsResolvable } from "./platform-backup";
import { parsePrintPolicy } from "./printing/behavior";
import { nextAttemptAt } from "./sync-backoff";
import { normalizeUiInteractionSettings } from "./ui-interaction-settings";
import { isUuid } from "./uuid";

export interface SiteProfileLocation {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  businessDayStartMinutes: number | null;
  isActive: boolean;
}

/**
 * The business settings the cloud owns and the till must not drift from while
 * it sells offline. They travel as the stored JSON objects, not as re-derived
 * values, so the same rate/control the cloud's screens show is what an offline
 * bill uses. `null` clears the local copy; an absent field is left alone (an
 * older cloud that does not send it yet).
 */
export const SITE_PROFILE_SETTING_FIELDS = [
  "tax",
  "pricing",
  "orderControls",
  /*
   * `orders.controls` has the same two scopes as `printing.behavior`: the
   * branch's own override (`orderControlsBranch`, `location_id = <branch>`)
   * wins, and the business row (`orderControls`, `location_id IS NULL`) is the
   * fallback. They travel separately so the till resolves the policy the same
   * way the cloud's own order-control screen does — including clearing a stale
   * local branch row when the cloud has no override.
   */
  "orderControlsBranch",
  "uiInteraction",
  /*
   * `printing.behavior` is two scopes, not one: the cloud's print screen edits
   * the business defaults (`location_id IS NULL`) and this branch's overrides
   * (`location_id = <branch>`), and the till's own screen shows the same
   * inheritance. They travel separately so an edit at either scope lands on the
   * till that prints the bills; a single merged copy would make the till's
   * "reset to default" meaningless.
   */
  "printDefaults",
  "printBranch",
] as const;
export type SiteProfileSettingField = (typeof SITE_PROFILE_SETTING_FIELDS)[number];

/** Settings whose JSON is a `PrintPolicy` (src/lib/printing/behavior.ts), not free-form. */
const PRINT_POLICY_SETTING_FIELDS: ReadonlySet<SiteProfileSettingField> = new Set(["printDefaults", "printBranch"]);

/** Settings whose JSON is a `UiInteractionSettings` (src/lib/ui-interaction-settings.ts). */
const UI_INTERACTION_SETTING_FIELDS: ReadonlySet<SiteProfileSettingField> = new Set(["uiInteraction"]);

/** Settings whose JSON is an `OrderControlPolicy` (src/lib/order-controls.ts). */
const ORDER_CONTROL_SETTING_FIELDS: ReadonlySet<SiteProfileSettingField> = new Set([
  "orderControls",
  "orderControlsBranch",
]);
const ORDER_CONTROL_KEYS = new Set([
  "cashierDiscountLimitPercent",
  "wholeOrderVoidRequiresManager",
  "postKitchenChangeRequiresManager",
]);

/**
 * A stored policy may predate a field (the till's own parse fills the missing
 * ones with the installed defaults), but a value the order-control engine
 * cannot read is not a policy: refuse it rather than land it.
 */
function validOrderControlPolicy(value: Record<string, unknown>): boolean {
  if (Object.keys(value).some((key) => !ORDER_CONTROL_KEYS.has(key))) return false;
  return normalizeOrderControlPolicy({ ...DEFAULT_ORDER_CONTROL_POLICY, ...value }) !== null;
}

export type SiteProfileSettings = Partial<
  Record<SiteProfileSettingField, Record<string, unknown> | null>
>;

/** One setting's JSON may not be larger than this; a broken cloud cannot bloat the till. */
export const MAX_SITE_PROFILE_SETTING_BYTES = 16_384;

export interface SiteProfile {
  schemaVersion: 1;
  location: SiteProfileLocation;
  features: Record<string, boolean>;
  apps: Partial<Record<AppKey, AppAvailabilityRecord>>;
  /** Absent when the cloud predates settings replication; every field is optional. */
  settings?: SiteProfileSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function validLocation(raw: unknown): SiteProfileLocation | null {
  if (!isRecord(raw)) return null;
  const start = raw.businessDayStartMinutes;
  if (
    !isUuid(raw.id) ||
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    !nullableText(raw.address) ||
    !nullableText(raw.phone) ||
    typeof raw.timezone !== "string" ||
    !raw.timezone.trim() ||
    // It lands in locations.timezone, where a bad zone breaks app_business_date.
    // The name shape refuses a bare offset: Intl resolves "+03:30", but
    // Postgres reads it as a POSIX zone with the sign inverted.
    !TIMEZONE_RE.test(raw.timezone) ||
    !timezoneIsResolvable(raw.timezone) ||
    !(start === null || (Number.isInteger(start) && (start as number) >= 0 && (start as number) < 1440)) ||
    typeof raw.isActive !== "boolean"
  ) {
    return null;
  }
  return {
    id: raw.id,
    name: raw.name,
    address: raw.address,
    phone: raw.phone,
    timezone: raw.timezone,
    businessDayStartMinutes: start as number | null,
    isActive: raw.isActive,
  };
}

export function validateSiteProfile(raw: unknown): SiteProfile | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return null;
  const location = validLocation(raw.location);
  if (!location || !isRecord(raw.features) || !isRecord(raw.apps)) return null;
  const features: Record<string, boolean> = {};
  for (const [key, enabled] of Object.entries(raw.features)) {
    if (typeof enabled !== "boolean") return null;
    features[key] = enabled;
  }
  const apps: Partial<Record<AppKey, AppAvailabilityRecord>> = {};
  for (const [key, record] of Object.entries(raw.apps)) {
    if (!isRecord(record) || typeof record.state !== "string" || !nullableText(record.note)) return null;
    const from = record.availableFrom;
    if (!(from === null || (typeof from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(from) && from.startsWith("20")))) return null;
    // A desktop runs older than the cloud: an app or a state it does not know yet
    // is dropped, so the rest of the profile (business day, switches) still lands.
    if (!(APP_KEYS as readonly string[]).includes(key) || !isAppAvailabilityState(record.state)) continue;
    apps[key as AppKey] = { state: record.state, note: record.note, availableFrom: from };
  }

  let settings: SiteProfileSettings | undefined;
  if (raw.settings !== undefined) {
    if (!isRecord(raw.settings)) return null;
    settings = {};
    for (const field of SITE_PROFILE_SETTING_FIELDS) {
      // A field this profile version does not carry is left alone, which is
      // what lets a newer cloud add a fourth setting without an older till
      // clearing it.
      if (!(field in raw.settings)) continue;
      const value = raw.settings[field];
      if (value === null) {
        settings[field] = null;
        continue;
      }
      if (!isRecord(value)) return null;
      // A policy the printer cannot read is not a policy: refuse it instead of
      // landing a row that silently turns automatic printing off.
      if (PRINT_POLICY_SETTING_FIELDS.has(field) && !parsePrintPolicy(value)) return null;
      // Same rule for the operational gesture policy and the order controls.
      if (UI_INTERACTION_SETTING_FIELDS.has(field) && !normalizeUiInteractionSettings(value)) return null;
      if (ORDER_CONTROL_SETTING_FIELDS.has(field) && !validOrderControlPolicy(value)) return null;
      if (JSON.stringify(value).length > MAX_SITE_PROFILE_SETTING_BYTES) return null;
      settings[field] = value;
    }
  }

  return {
    schemaVersion: 1,
    location,
    features,
    apps,
    ...(settings ? { settings } : {}),
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function siteProfileHash(profile: SiteProfile): string {
  return createHash("sha256").update(JSON.stringify(canonical(profile))).digest("hex");
}

export interface SiteProfileState {
  /** Hash of the last profile applied; unchanged profiles are not re-applied. */
  hash: string | null;
  appliedAt: string | null;
  checkedAt: string | null;
  lastError: string | null;
  failures: number;
  nextAttemptAt: string | null;
}

export const EMPTY_SITE_PROFILE_STATE: SiteProfileState = {
  hash: null,
  appliedAt: null,
  checkedAt: null,
  lastError: null,
  failures: 0,
  nextAttemptAt: null,
};

export function siteProfileSucceeded(previous: SiteProfileState, hash: string, applied: boolean, now: Date): SiteProfileState {
  return {
    hash,
    appliedAt: applied ? now.toISOString() : previous.appliedAt,
    checkedAt: now.toISOString(),
    lastError: null,
    failures: 0,
    nextAttemptAt: null,
  };
}

/** The last applied copy stays in force; only the error and the backoff move. */
export function siteProfileFailed(
  previous: SiteProfileState,
  error: string,
  now: Date,
  random: () => number = Math.random,
): SiteProfileState {
  const failures = previous.failures + 1;
  return {
    ...previous,
    checkedAt: now.toISOString(),
    lastError: error.slice(0, 300),
    failures,
    nextAttemptAt: nextAttemptAt(failures, now, random),
  };
}
