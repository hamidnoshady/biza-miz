import type { AiWidgetTemplate } from "@/lib/ai-widget-admin";
import {
  WIDGET_FORMAT_LABELS, cataloguedWidgetSource, widgetIndustryLabel, widgetPermissionLabel, widgetSourceLabel,
} from "@/lib/ai-widget-template-policy";

export const GROUP_LABELS = {
  industry: "نوع کسب‌وکار",
  app: "برنامه یا قابلیت",
  format: "قالب نمایش",
  status: "وضعیت",
} as const;

export type WidgetGroup = keyof typeof GROUP_LABELS;
export const STATUS_LABELS = { active: "فعال", retired: "غیرفعال / بازنشسته" } as const;

export interface WidgetFilters {
  search: string;
  industry: string;
  app: string;
  format: string;
  status: string;
}

export const EMPTY_FILTERS: WidgetFilters = { search: "", industry: "", app: "", format: "", status: "" };

function catalogueText(value: string) {
  return value.trim().toLowerCase().replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\s\u200c]+/g, " ");
}

function dimensionValue(template: AiWidgetTemplate, by: WidgetGroup) {
  switch (by) {
    case "industry": return template.industry;
    case "app": return cataloguedWidgetSource(template.sourceApp);
    case "format": return template.outputFormat;
    case "status": return template.enabled ? "active" : "retired";
  }
}

function groupLabel(template: AiWidgetTemplate, by: WidgetGroup): string {
  switch (by) {
    case "industry": return widgetIndustryLabel(template.industry);
    case "app": return widgetSourceLabel(template.sourceApp);
    case "format": return WIDGET_FORMAT_LABELS[template.outputFormat];
    case "status": return template.enabled ? STATUS_LABELS.active : STATUS_LABELS.retired;
  }
}

export function groupWidgetCatalogue(templates: readonly AiWidgetTemplate[], filters: WidgetFilters, by: WidgetGroup) {
  const query = catalogueText(filters.search);
  const groups = new Map<string, { key: string; label: string; templates: AiWidgetTemplate[] }>();
  for (const template of templates) {
    if (filters.industry && dimensionValue(template, "industry") !== filters.industry) continue;
    if (filters.app && dimensionValue(template, "app") !== filters.app) continue;
    if (filters.format && dimensionValue(template, "format") !== filters.format) continue;
    if (filters.status && dimensionValue(template, "status") !== filters.status) continue;
    if (query && !catalogueText([
      template.name, template.description, widgetIndustryLabel(template.industry), template.industry,
      widgetSourceLabel(template.sourceApp), template.sourceApp, dimensionValue(template, "app"),
      WIDGET_FORMAT_LABELS[template.outputFormat], template.enabled ? STATUS_LABELS.active : STATUS_LABELS.retired,
      ...template.requiredPermissions.flatMap((permission) => [permission, widgetPermissionLabel(permission)]),
    ].join(" ")).includes(query)) continue;

    const key = dimensionValue(template, by);
    const group = groups.get(key) ?? { key, label: groupLabel(template, by), templates: [] };
    group.templates.push(template);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, "fa-IR"));
}
