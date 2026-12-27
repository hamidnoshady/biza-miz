import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, groupWidgetCatalogue } from "@/app/platform/ai/widgets/widget-catalogue";
import {
  syntheticWidgetContent, widgetPreviewBlockers, type PreviewTemplate, type WidgetPreviewAudience,
} from "@/app/platform/ai/widgets/widget-preview-model";
import type { AiWidgetTemplate } from "./ai-widget-admin";
import { PERMISSIONS } from "./permissions";

const preview: PreviewTemplate = {
  name: "ویجت نمونه", industry: "all", sourceApp: "all", requiredPermissions: [], outputFormat: "summary",
  width: 1, height: 1, enabled: true,
};
const audience: WidgetPreviewAudience = {
  industry: "architecture_construction", role: "owner", appEnabled: true, assistantEnabled: true,
  workspaceEnabled: true, assumeActive: false,
};

describe("simulated widget preview", () => {
  it("renders three distinct views from static sample data", () => {
    expect(syntheticWidgetContent("summary")).toEqual({ format: "summary", text: expect.any(String) });
    const list = syntheticWidgetContent("bullets");
    expect(list.format).toBe("bullets");
    if (list.format === "bullets") expect(list.items).toHaveLength(3);
    expect(syntheticWidgetContent("metric")).toEqual({ format: "metric", value: 2, label: expect.any(String) });
  });

  it("intersects industry, status, app, feature and permission prerequisites", () => {
    const template = { ...preview, enabled: false, industry: "food_service", sourceApp: "accounting", requiredPermissions: ["workspace.approve"] };
    const result = widgetPreviewBlockers(template, { ...audience, role: "kitchen", appEnabled: false, workspaceEnabled: false, assistantEnabled: false });
    expect(result).toEqual(expect.arrayContaining([
      { kind: "inactive" }, { kind: "industry", industry: "food_service" },
      { kind: "app", app: "accounting", reason: "disabled" },
      { kind: "feature", feature: "ai_assistant", reason: "disabled" },
      { kind: "feature", feature: "workspace", reason: "disabled" },
      { kind: "permission", permission: "workspace.approve", unknown: false },
      { kind: "permission", permission: PERMISSIONS.workspaceView, unknown: false },
    ]));
    expect(widgetPreviewBlockers(template, { ...audience, assumeActive: true })).toEqual([{ kind: "industry", industry: "food_service" }]);
    expect(widgetPreviewBlockers({ ...template, enabled: true, industry: "all" }, audience)).toEqual([]);
  });

  it("never treats workspace as a universally available fifth app or a prompt as a permission grant", () => {
    const template = { ...preview, sourceApp: "workspace" };
    expect(widgetPreviewBlockers(template, { ...audience, industry: "food_service" })).toEqual([
      { kind: "feature", feature: "workspace", reason: "industry" },
    ]);
    expect(widgetPreviewBlockers(template, audience)).toEqual([]);
    expect(widgetPreviewBlockers({ ...template, sourceApp: "not.a.real.app", requiredPermissions: ["not.a.permission"] }, audience))
      .toEqual([{ kind: "unknown_app", app: "not.a.real.app" }, { kind: "permission", permission: "not.a.permission", unknown: true }]);
  });
});

const first: AiWidgetTemplate = {
  id: "first", name: "فهرست پیگیری", description: "پاسخ‌های نمونه", prompt: "پرسش", industry: "food_service",
  sourceApp: "crm", requiredPermissions: ["crm.view"], defaultWidth: 1, defaultHeight: 2, outputFormat: "bullets",
  enabled: true, version: 1, createdAt: "", updatedAt: "", createdBy: null,
};
const second: AiWidgetTemplate = { ...first, id: "second", name: "تحلیل هفتگی", description: "", industry: "all",
  sourceApp: "reports", outputFormat: "metric", enabled: false, requiredPermissions: ["reports.view"] };

describe("platform widget catalogue", () => {
  it("groups by every audience and display dimension and intersects all filters", () => {
    for (const by of ["industry", "app", "format", "status"] as const) {
      const groups = groupWidgetCatalogue([first, second], EMPTY_FILTERS, by);
      expect(groups).toHaveLength(2);
      expect(groups.flatMap((group) => group.templates)).toEqual(expect.arrayContaining([first, second]));
    }
    const filters = { search: "پيگيري", industry: "food_service", app: "crm", format: "bullets", status: "active" };
    expect(groupWidgetCatalogue([first, second], filters, "status")).toEqual([
      { key: "active", label: expect.any(String), templates: [first] },
    ]);
    expect(groupWidgetCatalogue([first, second], { ...filters, status: "retired" }, "industry")).toEqual([]);
    expect(groupWidgetCatalogue([first, second], { ...EMPTY_FILTERS, search: "reports.view", app: "accounting" }, "app"))
      .toEqual([{ key: "accounting", label: expect.any(String), templates: [second] }]);
  });
});
