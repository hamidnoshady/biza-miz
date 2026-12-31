/**
 * Issue #981 — the Desktop update control center follows the V18/V19/V20
 * platform design system instead of the legacy page-chrome primitives.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(process.cwd(), "src/app/platform/updates");
const read = (name: string) => readFileSync(join(dir, name), "utf8");

const surfaces = ["page.tsx", "policy-editor.tsx"] as const;

describe("desktop updates console design-system compliance", () => {
  it.each(surfaces)("%s does not use legacy page-chrome or platform UI controls", (file) => {
    const source = read(file);
    expect(source).not.toMatch(/@\/app\/dashboard\/page-chrome/);
    expect(source).not.toMatch(/\bSectionCard\b|\bLoadingSkeleton\b|\bEmptyState\b|\bStatCard\b/);
    expect(source).not.toMatch(/\bErrorBox\b|\bInfoBox\b|\binputClass\b|\bselectClass\b/);
    expect(source).not.toMatch(/<Button\b|<Field\b/);
    expect(source).not.toMatch(/components\/ui\/dialog/);
    expect(source).not.toMatch(/text-muted-foreground|bg-card|border-border/);
  });

  it("maps recent-auth step-up errors in the updates error helper", () => {
    const errors = read("errors.ts");
    expect(errors).toContain("recent_auth_required");
    expect(errors).toContain("isRecentAuthRequired");
  });

  it("uses the V18 primitives, platform tokens and shared step-up on both surfaces", () => {
    const page = read("page.tsx");
    for (const token of [
      "V18Panel",
      "V18Button",
      "V18Field",
      "V18Alert",
      "V18Kpi",
      "V18Skeleton",
      "V18Modal",
      "V18SlideOver",
      "v18-input",
      "v18-select",
      "platform-table",
      "platform-box",
      "PlatformStepUpPanel",
      "isRecentAuthRequired",
    ]) {
      expect(page).toContain(token);
    }

    const editor = read("policy-editor.tsx");
    for (const token of [
      "V18Panel",
      "V18Button",
      "V18Field",
      "V18Alert",
      "V18Skeleton",
      "V18SlideOver",
      "V18Pill",
      "v18-input",
      "v18-select",
      "platform-box",
      "PlatformStepUpPanel",
      "isRecentAuthRequired",
      "تاریخچهٔ تغییرات سیاست",
    ]) {
      expect(editor).toContain(token);
    }
  });
});
