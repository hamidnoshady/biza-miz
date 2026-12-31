/**
 * Issue #1590 — the persisted Template Studio uses the V18/V19/V20 platform
 * primitives and shared step-up, not legacy page chrome or fake "soon" buttons.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(process.cwd(), "src/app/platform/template-studio");
const read = (name: string) => readFileSync(join(dir, name), "utf8");

describe("Template Studio design-system compliance", () => {
  it("uses V18 primitives, platform tokens and shared step-up", () => {
    const page = read("page.tsx");
    for (const token of [
      "V18Panel",
      "V18Button",
      "V18Field",
      "V18Alert",
      "V18Kpi",
      "V18Pill",
      "V18Skeleton",
      "v18-input",
      "v18-select",
      "platform-table",
      "platform-box",
      "PlatformStepUpPanel",
      "isRecentAuthRequired",
      "تاریخچهٔ نسخه‌ها",
      "پیش‌نمایش هدف‌گیری مصنوعی",
    ]) {
      expect(page).toContain(token);
    }
    expect(page).not.toContain("به‌زودی");
    expect(page).not.toContain("<Button");
    expect(page).not.toContain("ErrorBox");
    expect(page).not.toContain("text-muted-foreground");
    expect(page).not.toContain("bg-card");
    expect(page).not.toContain("border-border");
  });

  it("maps recent-auth and domain refusals in Persian", () => {
    const errors = read("errors.ts");
    expect(errors).toContain("recent_auth_required");
    expect(errors).toContain("version_not_bumped");
    expect(errors).toContain("not_publishable");
    expect(errors).toContain("isRecentAuthRequired");
  });
});
