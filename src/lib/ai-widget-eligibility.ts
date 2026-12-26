import { appForKey, canOpenApp, isAppKey, type AppKey } from "./apps";
import { hasModule } from "./industry-profile";
import { isIndustry } from "./industries";
import { PERMISSION_METADATA } from "./permission-registry";
import { PERMISSIONS, type Permission } from "./permissions";
import { isWorkspaceEligibleIndustry } from "./workspace-eligibility";
import { cataloguedWidgetSource, isWidgetPermission, isWidgetSource } from "./ai-widget-template-policy";

interface Offer {
  industry: string;
  sourceApp: string;
  requiredPermissions: readonly string[];
  enabled: boolean;
}

export interface WidgetAudience {
  industry: string | null;
  permissions: ReadonlySet<Permission>;
  enabledApps: ReadonlySet<AppKey>;
  workspaceEnabled: boolean;
  assistantEnabled: boolean;
}

export type WidgetEligibilityBlocker =
  | { kind: "inactive" }
  | { kind: "industry"; industry: string }
  | { kind: "unknown_app"; app: string }
  | { kind: "app"; app: AppKey; reason: "disabled" | "industry" | "permission" }
  | { kind: "feature"; feature: "ai_assistant" | "workspace"; reason: "disabled" | "industry" }
  | { kind: "permission"; permission: string; unknown: boolean };

export function needsWidgetWorkspace(template: Pick<Offer, "sourceApp" | "requiredPermissions">): boolean {
  return template.sourceApp === "workspace" || template.requiredPermissions.some((key) =>
    isWidgetPermission(key) && PERMISSION_METADATA[key].group === "workspace");
}

/** Shared by the recommendation query and the synthetic preview. No I/O. */
export function widgetEligibilityBlockers(template: Offer, audience: WidgetAudience): WidgetEligibilityBlocker[] {
  const reasons: WidgetEligibilityBlocker[] = [];
  const required = new Set(template.requiredPermissions);
  const app = cataloguedWidgetSource(template.sourceApp);
  if (!template.enabled) reasons.push({ kind: "inactive" });
  if (template.industry !== "all" && (!isIndustry(template.industry) || template.industry !== audience.industry)) {
    reasons.push({ kind: "industry", industry: template.industry });
  }
  if (!isWidgetSource(app)) reasons.push({ kind: "unknown_app", app });
  else if (isAppKey(app)) {
    const industry = audience.industry;
    if (!industry || !isIndustry(industry) || !appForKey(app).modules.some((module) => hasModule(industry, module))) {
      reasons.push({ kind: "app", app, reason: "industry" });
    } else if (!audience.enabledApps.has(app)) {
      reasons.push({ kind: "app", app, reason: "disabled" });
    } else if (!canOpenApp(app, audience.permissions)) {
      reasons.push({ kind: "app", app, reason: "permission" });
    }
  }
  if (!audience.assistantEnabled) reasons.push({ kind: "feature", feature: "ai_assistant", reason: "disabled" });
  if (needsWidgetWorkspace(template)) {
    required.add(PERMISSIONS.workspaceView);
    if (!isWorkspaceEligibleIndustry(audience.industry)) reasons.push({ kind: "feature", feature: "workspace", reason: "industry" });
    else if (!audience.workspaceEnabled) reasons.push({ kind: "feature", feature: "workspace", reason: "disabled" });
  }
  for (const permission of required) {
    const known = isWidgetPermission(permission);
    if (!known || !audience.permissions.has(permission)) reasons.push({ kind: "permission", permission, unknown: !known });
  }
  return reasons;
}
