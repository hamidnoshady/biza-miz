import { describe, expect, it } from "vitest";
import { playbookByKey, PLAYBOOK_CATALOG } from "./catalog";
import {
  applyPublishedOverrides,
  parseStudioTemplateInput,
  previewStudioTemplate,
  sameCanonicalBinding,
} from "./studio-persistence";
import type { PlaybookTemplate } from "./types";

const lead = playbookByKey("crm.follow_up_new_lead")!;

describe("Template Studio persistence contracts", () => {
  it("accepts a canonical template and rejects unknown/forbidden fields", () => {
    const parsed = parseStudioTemplateInput({ template: lead });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.input.templateKey).toBe(lead.key);
      expect(parsed.input.template.localized.titleFa).toBe(lead.localized.titleFa);
    }

    expect(parseStudioTemplateInput({ template: { ...lead, script: "alert(1)" } })).toMatchObject({
      ok: false,
      error: "invalid_template",
    });
    expect(parseStudioTemplateInput({ template: { ...lead, key: "crm.not_in_catalog" } })).toMatchObject({
      ok: false,
      error: "unknown_template_key",
    });
    expect(parseStudioTemplateInput({ template: { ...lead, version: "1" } })).toMatchObject({
      ok: false,
      error: "invalid_template",
    });
  });

  it("rejects oversized or malformed payloads and nested SQL/JS keys", () => {
    const huge = { ...lead, localized: { ...lead.localized, summaryFa: "x".repeat(70 * 1024) } };
    expect(parseStudioTemplateInput({ template: huge })).toMatchObject({ ok: false, error: "template_too_large" });
    expect(parseStudioTemplateInput({ template: { ...lead, quickInputSchema: { fields: "bad" } } })).toMatchObject({
      ok: false,
      error: "invalid_template",
    });
    expect(parseStudioTemplateInput({ template: { ...lead, safetyNoteFa: { sql: "drop table" } } })).toMatchObject({
      ok: false,
      error: "invalid_template",
    });
  });

  it("preview runs synthetic targeting and blocks non-publishable definitions", () => {
    const good = previewStudioTemplate(lead);
    expect(good.publishable).toBe(true);
    expect(good.rows.length).toBeGreaterThan(8);
    expect(good.problems).toEqual([]);

    const draft = { ...lead, publicationState: "draft" as const };
    const blocked = previewStudioTemplate(draft);
    expect(blocked.publishable).toBe(false);
    expect(blocked.problems.some((p) => p.messageFa.includes("منتشرشده"))).toBe(true);
  });

  it("keeps execution bindings immutable against the canonical seed", () => {
    expect(sameCanonicalBinding(lead, { ...lead, localized: { ...lead.localized, titleFa: "جدید" } })).toBe(true);
    const hijacked: PlaybookTemplate = {
      ...lead,
      executionBinding: { ...lead.executionBinding, action: "crm.duplicate_review_queue" },
    };
    expect(sameCanonicalBinding(lead, hijacked)).toBe(false);
    expect(applyPublishedOverrides(PLAYBOOK_CATALOG, [hijacked])).toEqual(PLAYBOOK_CATALOG);
  });

  it("merges validated published overrides over the typed catalogue", () => {
    const override: PlaybookTemplate = {
      ...lead,
      version: "1.0.1",
      localized: { ...lead.localized, titleFa: "پیگیری سریع سرنخ‌های تازه" },
    };
    const merged = applyPublishedOverrides(PLAYBOOK_CATALOG, [override]);
    expect(merged.find((entry) => entry.key === lead.key)?.localized.titleFa).toBe(
      "پیگیری سریع سرنخ‌های تازه",
    );
    expect(applyPublishedOverrides(PLAYBOOK_CATALOG, [{ ...override, publicationState: "draft" }])).toEqual(
      PLAYBOOK_CATALOG,
    );
  });
});
