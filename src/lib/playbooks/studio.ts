/**
 * Superadmin Template Studio — governance half (issue #1590 §9, Wave 5).
 *
 * Pure, no DB, no UI. The catalog templates live in typed code; this module is
 * the contract the Studio UI/API will use for:
 *   - validating a draft before it may be published (never offer an invalid
 *     template as executable);
 *   - immutable published versions + a diff;
 *   - server-side targeting/eligibility across synthetic scenarios;
 *   - rollback eligibility.
 *
 * No arbitrary JavaScript/SQL, no unsandboxed execution, no privileged
 * executor. "Simulation" only runs `evaluateEligibility` against synthetic
 * contexts and writes nothing.
 */
import {
  resolveAdaptiveContext,
  DEFAULT_USER_PREFERENCES,
  EMPTY_AUTHORIZATION,
  EMPTY_READINESS,
  type AdaptiveContext,
} from "../adaptive-context";
import { PERMISSIONS } from "../permissions";
import { INDUSTRIES, type Industry } from "../industries";
import { validatePlaybook, type PlaybookTemplate } from "./types";
import { evaluateEligibility } from "./eligibility";

export interface StudioDraft {
  template: PlaybookTemplate;
  /** Author identity (platform admin). */
  authorId: string;
  /** Who reviewed it, when review happened. */
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

export interface StudioProblem {
  key: string;
  messageFa: string;
}

/** A publishable template must be valid, published-state, and have Persian copy. */
export function validateForPublish(t: PlaybookTemplate): StudioProblem[] {
  const problems: StudioProblem[] = validatePlaybook(t).map((p) => ({ key: p.key, messageFa: p.message }));
  if (t.publicationState !== "published") {
    problems.push({ key: t.key, messageFa: "قالب باید در وضعیت «منتشرشده» باشد." });
  }
  if (t.availability === "coming_later" && t.publicationState === "published") {
    // Allowed, but surfaced: it can never run.
    problems.push({ key: t.key, messageFa: "قالب «بعداً» منتشر می‌شود ولی هرگز اجرا نمی‌شود؛ متن prereq را روشن کنید." });
  }
  if (t.executionBinding.executor === "crm" && t.executionBinding.action.startsWith("growth.")) {
    problems.push({ key: t.key, messageFa: "اجرای CRM نباید ارسال بازاریابی یا تراکنش مالی انجام دهد." });
  }
  return problems;
}

export function canPublish(t: PlaybookTemplate): boolean {
  return validateForPublish(t).length === 0;
}

/** Semantic version bump helpers; publishing requires a NEW version. */
export function nextVersion(version: string, kind: "patch" | "minor" | "major" = "patch"): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!m) throw new Error("invalid_semver");
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (kind === "major") { major += 1; minor = 0; patch = 0; }
  else if (kind === "minor") { minor += 1; patch = 0; }
  else patch += 1;
  return `${major}.${minor}.${patch}`;
}

export interface VersionDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
}

/** Structural diff of two published versions (no execution, no side effects). */
export function diffVersions(before: PlaybookTemplate, after: PlaybookTemplate): VersionDiffEntry[] {
  const out: VersionDiffEntry[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
      for (const k of keys) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
      return;
    }
    out.push({ path, before: a, after: b });
  };
  walk(before, after, "");
  return out;
}

/** A published launch must never be silently mutated: a key+version pair is immutable. */
export function assertImmutablePublishedVersion(original: PlaybookTemplate, edited: PlaybookTemplate): void {
  if (original.key !== edited.key) throw new Error("key_change_forbidden");
  if (original.version !== edited.version) throw new Error("published_version_immutable");
}

// ---------------------------------------------------------------------------
// Synthetic targeting simulation — writes nothing, sends nothing
// ---------------------------------------------------------------------------

export interface StudioScenario {
  id: string;
  labelFa: string;
  industry: Industry | null;
  activeMembers: number;
  permissions: (typeof PERMISSIONS)[keyof typeof PERMISSIONS][];
  enabledApps: ("crm" | "growth" | "website" | "accounting")[];
  enabledModules: string[];
  readiness: Partial<typeof EMPTY_READINESS>;
}

const ALL_CRM_GROWTH = [
  PERMISSIONS.crmView, PERMISSIONS.crmManage, PERMISSIONS.crmMerge,
  PERMISSIONS.partiesView, PERMISSIONS.partiesManage,
  PERMISSIONS.growthView, PERMISSIONS.campaignsView, PERMISSIONS.campaignsManage,
  PERMISSIONS.marketingAttributionView, PERMISSIONS.loyaltyView,
];

/** The standard synthetic matrix the Studio runs: solo/small/large × industry × capability × role. */
export function standardScenarios(): StudioScenario[] {
  const base = {
    permissions: ALL_CRM_GROWTH,
    enabledApps: ["crm", "growth"] as StudioScenario["enabledApps"],
    enabledModules: ["customers", "promotions"],
    readiness: { hasCustomers: true, hasTransactions: true, hasDeals: true, hasCases: true, hasConsentData: true, messagingConfigured: true, smsReady: true, hasBirthdays: true, hasCampaignExecutor: true },
  };
  const scenarios: StudioScenario[] = [];
  for (const [size, members] of [["solo", 1], ["small", 4], ["large", 40]] as const) {
    for (const industry of ["food_service", "wholesale", "service_saas", "automotive"] as Industry[]) {
      scenarios.push({ id: `${size}:${industry}`, labelFa: `${size} / ${industry}`, industry, activeMembers: members, ...base });
    }
  }
  // capability/role restrictions
  scenarios.push({ id: "restricted:crm_view_only", labelFa: "عضو محدود (فقط مشاهده CRM)", industry: "food_service", activeMembers: 3, permissions: [PERMISSIONS.crmView], enabledApps: ["crm", "growth"], enabledModules: ["customers"], readiness: base.readiness });
  scenarios.push({ id: "no:messaging", labelFa: "بدون کانال پیام", industry: "food_service", activeMembers: 2, ...base, readiness: { ...base.readiness, messagingConfigured: false, smsReady: false } });
  scenarios.push({ id: "no:customers", labelFa: "کسب‌وکار بدون مشتری", industry: "food_service", activeMembers: 1, ...base, readiness: { ...EMPTY_READINESS } });
  scenarios.push({ id: "crm:disabled", labelFa: "اپ CRM غیرفعال", industry: "food_service", activeMembers: 1, ...base, enabledApps: ["growth"] });
  return scenarios;
}

export function scenarioContext(s: StudioScenario): AdaptiveContext {
  return resolveAdaptiveContext({
    authorization: {
      ...EMPTY_AUTHORIZATION,
      permissions: new Set(s.permissions),
      enabledApps: new Set(s.enabledApps),
      enabledModules: new Set(s.enabledModules as never),
      capabilities: new Set(s.readiness.messagingConfigured ? ["messaging"] : []),
      locationScope: "all",
    },
    industry: s.industry && (INDUSTRIES as readonly string[]).includes(s.industry) ? s.industry : null,
    activeMembers: s.activeMembers,
    readiness: { ...EMPTY_READINESS, ...s.readiness },
    preferences: { ...DEFAULT_USER_PREFERENCES },
    detectedGoals: [],
  });
}

export interface SimulationRow {
  scenarioId: string;
  labelFa: string;
  visible: boolean;
  launchable: boolean;
  state: string;
  reasonsFa: string[];
}

/** Validate a draft's eligibility across the synthetic matrix. No production writes. */
export function simulateTemplate(t: PlaybookTemplate, scenarios = standardScenarios()): SimulationRow[] {
  return scenarios.map((s) => {
    const e = evaluateEligibility(t, scenarioContext(s));
    return { scenarioId: s.id, labelFa: s.labelFa, visible: e.visible, launchable: e.launchable, state: e.state, reasonsFa: e.reasons.map((r) => r.code) };
  });
}

/** A template that is invisible or unlaunchable everywhere is a publish blocker. */
export function simulationProblems(rows: readonly SimulationRow[]): StudioProblem[] {
  if (rows.length === 0) return [{ key: "simulation", messageFa: "شبیه‌سازی هیچ سناریویی ندارد." }];
  if (rows.every((r) => !r.visible)) return [{ key: "simulation", messageFa: "قالب در هیچ سناریویی قابل مشاهده نیست." }];
  if (rows.every((r) => !r.launchable)) return [{ key: "simulation", messageFa: "قالب در هیچ سناریویی قابل اجرا نیست؛ وضعیت prereq را روشن کنید." }];
  return [];
}

/**
 * Rollback is allowed only to an earlier, previously-published version.
 * `history` is newest-first, so the current version is index 0 and "earlier"
 * means index > 0.
 */
export function canRollback(history: readonly { version: string; publishedAt: string | null }[], targetVersion: string): boolean {
  const index = history.findIndex((h) => h.version === targetVersion);
  return index > 0 && history[index]?.publishedAt !== null;
}
