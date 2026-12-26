import { describe, expect, it } from "vitest";
import { APPS } from "./apps";
import { INDUSTRIES } from "./industries";
import { PERMISSION_METADATA } from "./permission-registry";
import {
  AI_WIDGET_OUTPUT_FORMATS, WIDGET_APP_OPTIONS, WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, WIDGET_TEXT_LIMITS,
  cataloguedWidgetSource, validateWidgetTemplateInput, widgetTemplateIndustryOptions,
} from "./ai-widget-template-policy";

const base = { name: "  نمونه  ", prompt: "  پرسش  " };

describe("recommended widget template validation", () => {
  it("uses the complete live registries, explicit general scope and the shared workspace feature", () => {
    expect(widgetTemplateIndustryOptions().map(({ value }) => value)).toEqual(["all", ...INDUSTRIES]);
    expect(WIDGET_APP_OPTIONS.map(({ value }) => value)).toEqual(["all", ...APPS.map(({ key }) => key)]);
    expect(Object.keys(WIDGET_FORMAT_LABELS)).toEqual([...AI_WIDGET_OUTPUT_FORMATS]);
    for (const industry of ["all", ...INDUSTRIES]) {
      expect(validateWidgetTemplateInput({ ...base, industry })).toMatchObject({ ok: true, input: { industry } });
    }
    for (const sourceApp of ["all", "workspace", ...APPS.map((app) => app.key)]) {
      expect(validateWidgetTemplateInput({ ...base, sourceApp })).toMatchObject({ ok: true, input: { sourceApp } });
    }
    const requiredPermissions = Object.keys(PERMISSION_METADATA);
    expect(validateWidgetTemplateInput({ ...base, requiredPermissions })).toMatchObject({ ok: true, input: { requiredPermissions } });
  });

  it("normalizes text and duplicates without losing restrictions or re-enabling a retired draft", () => {
    const result = validateWidgetTemplateInput({ ...base, enabled: false, requiredPermissions: ["workspace.view", "workspace.view"] });
    expect(result).toMatchObject({ ok: true, input: { name: "نمونه", prompt: "پرسش", enabled: false,
      industry: "all", sourceApp: "all", outputFormat: "summary", width: 1, height: 1, requiredPermissions: ["workspace.view"] } });
  });

  it("never accepts a work-area key for a new app but resolves old seed values for inspection", () => {
    for (const key of ["reports", "inventory"]) {
      expect(cataloguedWidgetSource(key)).toBe("accounting");
      expect(validateWidgetTemplateInput({ ...base, sourceApp: key })).toMatchObject({ ok: false, error: "unknown_app" });
    }
  });

  it("rejects malformed or unknown audience keys instead of replacing them with unrestricted defaults", () => {
    for (const industry of ["unknown", "", " all", null, 2, {}]) {
      expect(validateWidgetTemplateInput({ ...base, industry })).toMatchObject({ ok: false, error: "unknown_industry", fields: { industry: expect.any(String) } });
    }
    for (const sourceApp of ["assistant", "not-real", "", "toString", "__proto__", null, ["accounting"]]) {
      expect(validateWidgetTemplateInput({ ...base, sourceApp })).toMatchObject({ ok: false, error: "unknown_app", fields: { sourceApp: expect.any(String) } });
    }
    for (const requiredPermissions of [["workspace.view", "missing.view"], ["constructor"], ["__proto__"], [null], [[]], "ai.use", null, {}]) {
      expect(validateWidgetTemplateInput({ ...base, requiredPermissions })).toMatchObject({
        ok: false, error: "unknown_permission", fields: { requiredPermissions: expect.any(String) },
      });
    }
  });

  it("returns all field failures together and does not coerce invalid status, dimensions or format", () => {
    const result = validateWidgetTemplateInput({ name: "  ", description: "x".repeat(WIDGET_TEXT_LIMITS.description + 1), prompt: "\0",
      industry: false, sourceApp: 55, requiredPermissions: [{}], width: "2", height: 3, enabled: "true", outputFormat: "toString" });
    expect(result).toEqual({ ok: false, error: "unknown_industry", fields: {
      name: expect.any(String), description: expect.any(String), prompt: expect.any(String), industry: expect.any(String),
      sourceApp: expect.any(String), requiredPermissions: expect.any(String), width: expect.any(String), height: expect.any(String),
      enabled: expect.any(String), outputFormat: expect.any(String),
    } });
    for (const key of ["name", "prompt", "description"] as const) {
      expect(validateWidgetTemplateInput({ ...base, [key]: "x".repeat(WIDGET_TEXT_LIMITS[key] + 1) }))
        .toMatchObject({ ok: false, fields: { [key]: expect.any(String) } });
    }
  });

  it("accepts every allowed 1/2 span pair, but does not coerce invalid ids to creates", () => {
    for (const { value: width } of WIDGET_LAYOUT_PRESETS.width) {
      for (const { value: height } of WIDGET_LAYOUT_PRESETS.height) {
        expect(validateWidgetTemplateInput({ ...base, width, height })).toMatchObject({ ok: true, input: { width, height } });
      }
    }
    for (const id of ["", 0, true, ["11111111-1111-1111-1111-111111111111"]]) {
      expect(validateWidgetTemplateInput({ ...base, id })).toMatchObject({ ok: false, error: "template_not_found" });
    }
  });
});
