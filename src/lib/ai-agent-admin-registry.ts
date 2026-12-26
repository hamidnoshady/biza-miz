import { ACTION_CATALOG, toolDefinitions } from "./ai";
import { aiActionPermission } from "./ai-capabilities";
import { resolveTenantTaskFeatures, type AiTaskFeatureKey } from "./ai-tasks";
import { toolMetadata } from "./ai-tool-metadata";
import type { ToolGroup } from "./ai-tool-routing";
import { appForApiPath } from "./app-availability";
import { APPS, appForKey } from "./apps";
import { INDUSTRIES, INDUSTRY_LABELS } from "./industries";
import { PERMISSION_METADATA, permissionGroupLabel } from "./permission-registry";

export interface AgentRegistryOption {
  key: string;
  label: string;
  group: string;
  description: string;
  risk?: string;
  apps?: string[];
  permissions?: string[];
}

const TOOL_GROUP_LABELS: Record<ToolGroup, string> = {
  shared: "مشترک",
  settings: "تنظیمات",
  "accounting:sales": "حسابداری · فروش",
  "accounting:inventory": "حسابداری · انبار",
  "accounting:ledger": "حسابداری · دفتر کل",
  "accounting:payroll": "حسابداری · حقوق و دستمزد",
  "accounting:projects": "حسابداری · پروژه‌ها",
  "accounting:workspace": "حسابداری · میز کار",
  "crm:records": "مشتریان و CRM",
  "growth:campaigns": "رشد و بازاریابی",
  "website:content": "مدیریت وب‌سایت",
};

// Native dashboard tools only. These options enumerate context-dependent tools
// without running any of them or changing their runtime checks. MCP is separate.
const tools: AgentRegistryOption[] = toolDefinitions("dashboard", {
  browserNavigation: true,
  hasAttachment: true,
  retrieval: true,
}).map(({ function: tool }) => {
  const metadata = toolMetadata(tool.name);
  const permission = metadata.permission ? PERMISSION_METADATA[metadata.permission] : null;
  return {
    key: tool.name,
    label: tool.name,
    description: tool.description,
    group: metadata.group ? TOOL_GROUP_LABELS[metadata.group] : "مشترک",
    risk: tool.name === "propose_action" ? "high" : permission?.risk ?? "low",
    apps: metadata.app ? [appForKey(metadata.app).label] : [],
    permissions: permission ? [permission.label] : [],
  };
});

const actions: AgentRegistryOption[] = Object.values(ACTION_CATALOG).map((action) => {
  const permissionKey = aiActionPermission(action.type);
  const permission = permissionKey ? PERMISSION_METADATA[permissionKey] : null;
  const app = appForApiPath(action.endpoint);
  return {
    key: action.type,
    label: action.label,
    group: permission ? permissionGroupLabel(permission.group) : "عملیات مشترک",
    description: action.coworkerOnly
      ? "این عملیات فقط در جریان همکار هوشمند در دسترس است."
      : action.projectScoped
        ? "این عملیات فقط در یک پروژه و پس از تأیید کاربر اجرا می‌شود."
        : "این عملیات داده‌ای را تغییر می‌دهد و در گفتگو باید تأیید شود.",
    risk: permission?.risk === "critical" ? "critical" : "high",
    apps: app ? [appForKey(app).label] : [],
    permissions: permission ? [permission.label] : [],
  };
});

const FEATURE_LABELS: Record<AiTaskFeatureKey, string> = {
  inventory: "انبار", stock: "موجودی کالا", ledger: "دفتر کل", accounting: "حسابداری",
  reporting: "گزارش‌ها", reservations: "رزروها", delivery: "ارسال", crm: "مدیریت مشتریان",
  growth: "رشد و بازاریابی", website: "مدیریت وب‌سایت", integrations: "اتصال‌های فنی", workspace: "میز کار",
};

export const agentAdminRegistry = {
  tools,
  actions,
  permissions: Object.values(PERMISSION_METADATA).map(({ key, label, description, group, risk }) => ({
    key, label, description, group: permissionGroupLabel(group), risk,
  })),
  apps: APPS.map(({ key, label, description }) => ({ key, label, description, group: "برنامه‌ها" })),
  industries: INDUSTRIES.map((key) => ({
    key, label: INDUSTRY_LABELS[key], description: "", group: "نوع کسب‌وکار",
  })),
  features: (Object.keys(resolveTenantTaskFeatures()) as AiTaskFeatureKey[]).map((key) => ({
    key, label: FEATURE_LABELS[key], description: "", group: "قابلیت‌ها",
  })),
};

function registryKeySet(options: readonly { key: string }[]): ReadonlySet<string> {
  return new Set(options.map(({ key }) => key));
}

export const agentRegistryKeys: Record<keyof typeof agentAdminRegistry, ReadonlySet<string>> = {
  tools: registryKeySet(agentAdminRegistry.tools),
  actions: registryKeySet(agentAdminRegistry.actions),
  permissions: registryKeySet(agentAdminRegistry.permissions),
  apps: registryKeySet(agentAdminRegistry.apps),
  industries: registryKeySet(agentAdminRegistry.industries),
  features: registryKeySet(agentAdminRegistry.features),
};
