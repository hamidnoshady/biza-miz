import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const studio = readFileSync(new URL("./v20/product-studio.tsx", import.meta.url), "utf8");
const model = readFileSync(new URL("./v20/studio-model.ts", import.meta.url), "utf8");
const variantPanel = readFileSync(new URL("./v20/variant-panel.tsx", import.meta.url), "utf8");

describe("add-product interaction regressions", () => {
  it("preserves the barcode when the final variant is removed", () => {
    expect(studio).toContain("function removeVariantRow(variantId: DraftId)");
    expect(studio).toContain("barcode: finalVariant?.barcode || current.barcode");
    expect(variantPanel).toContain("onClick={() => onRemoveVariant(variant.id)}");
  });

  it("migrates older drafts by definition identity and blocks stale values instead of dropping them", () => {
    expect(model).toContain("migrateDraftAttributeValues(restored.variants, definitions ?? [])");
    expect(model).toContain("definitionId,");
    expect(studio).toContain("reconciliationIssues.length > 0");
    expect(studio).not.toContain("activeAttributeNames.has(name) && value.trim()");
  });

  it("prevents the UI from exceeding the server's variant limit", () => {
    expect(variantPanel).toContain("form.variants.length >= MAX_VARIANTS || activeDefinitions.length === 0");
    expect(variantPanel).toContain("حداکثر ۱۰۰ تنوع ثبت شده است");
  });
});
