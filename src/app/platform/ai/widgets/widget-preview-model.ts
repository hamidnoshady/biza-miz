import { APP_KEYS } from "@/lib/apps";
import type { Industry } from "@/lib/industries";
import { PERMISSIONS, effectivePermissions } from "@/lib/permissions";
import type { Role } from "@/lib/auth-edge";
import { widgetEligibilityBlockers } from "@/lib/ai-widget-eligibility";
import type { AiWidgetOutputFormat } from "@/lib/ai-widget-template-policy";

export interface PreviewTemplate {
  name: string;
  industry: string;
  sourceApp: string;
  requiredPermissions: readonly string[];
  outputFormat: AiWidgetOutputFormat;
  width: number;
  height: number;
  enabled: boolean;
}

export interface WidgetPreviewAudience {
  industry: Industry;
  role: Role;
  appEnabled: boolean;
  workspaceEnabled: boolean;
  assistantEnabled: boolean;
  assumeActive: boolean;
}

/** Same offer rules, but all inputs come from presets or controls instead of a tenant. */
export function widgetPreviewBlockers(template: PreviewTemplate, audience: WidgetPreviewAudience) {
  const { industry, role, appEnabled, workspaceEnabled, assistantEnabled, assumeActive } = audience;
  return widgetEligibilityBlockers({
    ...template,
    enabled: template.enabled || assumeActive,
    requiredPermissions: [PERMISSIONS.aiUse, ...template.requiredPermissions],
  }, {
    industry,
    permissions: effectivePermissions(role, null),
    enabledApps: new Set(appEnabled ? APP_KEYS : []),
    workspaceEnabled,
    assistantEnabled,
  });
}

export type SyntheticWidgetContent =
  | { format: "summary"; text: string }
  | { format: "bullets"; items: readonly string[] }
  | { format: "metric"; value: number; label: string };

const SAMPLE_QUEUE = [
  { title: "درخواست نمونهٔ الف", stage: "آمادهٔ بررسی" },
  { title: "پیگیری نمونهٔ ب", stage: "در انتظار پاسخ" },
  { title: "گزارش نمونهٔ پ", stage: "آمادهٔ بررسی" },
] as const;

/** No prompt evaluation or network calls; all three views render these same fictional records. */
export function syntheticWidgetContent(format: AiWidgetOutputFormat): SyntheticWidgetContent {
  switch (format) {
    case "summary": return { format, text: "در صف آزمایشی، دو مورد آمادهٔ بررسی است و یک پیگیری در انتظار پاسخ مانده است." };
    case "bullets": return { format, items: SAMPLE_QUEUE.map(({ title, stage }) => `${title} — ${stage}`) };
    case "metric": return { format, value: SAMPLE_QUEUE.filter(({ stage }) => stage === "آمادهٔ بررسی").length, label: "مورد نمونه آمادهٔ بررسی" };
  }
}
