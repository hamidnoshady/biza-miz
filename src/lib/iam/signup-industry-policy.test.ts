import { describe, expect, it } from "vitest";
import { ENABLED_INDUSTRIES, INDUSTRY_LABELS, type Industry } from "../industries";
import {
  INDUSTRY_FAMILY_LABELS,
  catalogFromRecords,
  filterSignupIndustryEntries,
  industryVisibilityFromRows,
  isVisibleFromRecords,
  parseVisibilityUpdates,
  previewSignupIndustryEntries,
  visibleIndustryKeys,
  type IndustryVisibilityRecord,
} from "./signup-industry-policy";

/**
 * Issue #1578 — the business-type visibility policy.
 *
 * The load-bearing rules: no stored row means visible, a new type is visible
 * without a migration, unknown rows are ignored, search/preview follow the
 * canonical catalogue, and a bulk payload is validated before any write.
 */

function record(visible: boolean): IndustryVisibilityRecord {
  return { visible, updatedAt: "2026-12-14T10:00:00.000Z", updatedByName: "مدیر" };
}

describe("visibility defaults and catalogue", () => {
  it("treats every canonical type as visible when nothing is stored", () => {
    const catalog = catalogFromRecords(new Map(), true);
    expect(catalog.total).toBe(ENABLED_INDUSTRIES.length);
    expect(catalog.visible).toBe(ENABLED_INDUSTRIES.length);
    expect(catalog.industries.every((entry) => entry.ownVisible && entry.effectiveVisible)).toBe(
      true,
    );
    expect(catalog.industries.every((entry) => entry.configured === false)).toBe(true);
    expect(visibleIndustryKeys(new Map())).toEqual(ENABLED_INDUSTRIES);
  });

  it("labels every canonical type with its display family", () => {
    const catalog = catalogFromRecords(new Map(), true);
    for (const entry of catalog.industries) {
      expect(entry.label).toBe(INDUSTRY_LABELS[entry.key]);
      expect(entry.familyLabel).toBe(INDUSTRY_FAMILY_LABELS[entry.family]);
      expect(entry.familyLabel.length).toBeGreaterThan(0);
    }
  });

  it("hides only the type with a false record and keeps the rest visible", () => {
    const records = new Map<Industry, IndustryVisibilityRecord>([["watch", record(false)]]);
    const catalog = catalogFromRecords(records, true);
    const watch = catalog.industries.find((entry) => entry.key === "watch")!;
    expect(watch).toMatchObject({
      ownVisible: false,
      effectiveVisible: false,
      configured: true,
      updatedByName: "مدیر",
    });
    expect(catalog.visible).toBe(ENABLED_INDUSTRIES.length - 1);
    expect(visibleIndustryKeys(records)).not.toContain("watch");
    expect(visibleIndustryKeys(records)).toContain("jewelry");
    expect(isVisibleFromRecords(records, "watch")).toBe(false);
    expect(isVisibleFromRecords(records, "jewelry")).toBe(true);
  });

  it("ignores unknown or malformed stored rows instead of hiding a trade", () => {
    const records = industryVisibilityFromRows([
      { industry: "watch", visible: false, updated_at: new Date("2026-12-14T10:00:00.000Z"), updated_by_name: "مدیر" },
      { industry: "retired_trade", visible: false },
      { industry: "jewelry", visible: "no" },
    ]);
    expect([...records.keys()]).toEqual(["watch"]);
    expect(records.get("watch")?.visible).toBe(false);
    expect(records.get("watch")?.updatedAt).toBe("2026-12-14T10:00:00.000Z");
    expect(isVisibleFromRecords(records, "jewelry")).toBe(true);
  });
});

describe("search and end-user preview", () => {
  it("searches the label, canonical key and family label", () => {
    const entries = catalogFromRecords(new Map(), true).industries;
    expect(filterSignupIndustryEntries(entries, "طلا").map((entry) => entry.key)).toEqual([
      "jewelry",
    ]);
    expect(filterSignupIndustryEntries(entries, "watch").map((entry) => entry.key)).toEqual([
      "watch",
    ]);
    expect(filterSignupIndustryEntries(entries, "پروژه‌محور").map((entry) => entry.key)).toEqual([
      "architecture_construction",
    ]);
    expect(filterSignupIndustryEntries(entries, "  ").length).toBe(entries.length);
    expect(filterSignupIndustryEntries(entries, "ناموجود-xyz")).toEqual([]);
  });

  it("previews only the types the current draft would make visible", () => {
    const entries = catalogFromRecords(new Map(), true).industries;
    const preview = previewSignupIndustryEntries(entries, { watch: false, jewelry: true });
    expect(preview.map((entry) => entry.key)).not.toContain("watch");
    expect(preview.map((entry) => entry.key)).toContain("jewelry");
    expect(preview.length).toBe(entries.length - 1);
  });
});

describe("bulk update validation", () => {
  it("accepts a well-formed batch", () => {
    expect(
      parseVisibilityUpdates([
        { industry: "watch", visible: false },
        { industry: "jewelry", visible: true },
      ]),
    ).toEqual({
      ok: true,
      updates: [
        { industry: "watch", visible: false },
        { industry: "jewelry", visible: true },
      ],
    });
  });

  it("rejects empty, malformed, unknown, non-boolean and duplicate updates", () => {
    expect(parseVisibilityUpdates([])).toEqual({ ok: false, error: "no_updates" });
    expect(parseVisibilityUpdates(null)).toEqual({ ok: false, error: "no_updates" });
    expect(parseVisibilityUpdates([null])).toEqual({ ok: false, error: "unknown_industry" });
    expect(parseVisibilityUpdates([{ industry: "nope", visible: true }])).toEqual({
      ok: false,
      error: "unknown_industry",
    });
    expect(parseVisibilityUpdates([{ industry: "watch", visible: "yes" }])).toEqual({
      ok: false,
      error: "invalid_visibility",
    });
    expect(
      parseVisibilityUpdates([
        { industry: "watch", visible: true },
        { industry: "watch", visible: false },
      ]),
    ).toEqual({ ok: false, error: "duplicate_industry" });
  });
});
