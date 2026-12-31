/**
 * Issue #903 review fix — the new backup console controls follow the V18/V19/V20
 * platform design system rather than the legacy page-chrome primitives.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(process.cwd(), "src/app/platform/businesses/[id]/backups");
const read = (name: string) => readFileSync(join(dir, name), "utf8");

const newSurfaces = ["controls.tsx", "artifact-actions.tsx"] as const;

describe("backup console design-system compliance", () => {
  it.each(newSurfaces)("%s does not use legacy page-chrome or platform UI controls", (file) => {
    const source = read(file);
    expect(source).not.toMatch(/@\/app\/dashboard\/page-chrome/);
    expect(source).not.toMatch(/\bSectionCard\b|\bLoadingSkeleton\b|\bEmptyState\b/);
    expect(source).not.toMatch(/\bErrorBox\b|\bInfoBox\b|\binputClass\b|\bselectClass\b/);
    expect(source).not.toMatch(/<Button\b|<Field\b/);
    expect(source).not.toMatch(/text-muted-foreground|bg-card|border-border/);
  });

  it("uses the V18 primitives and platform table/input tokens for the new controls", () => {
    const controls = read("controls.tsx");
    for (const token of [
      "V18Panel",
      "V18Button",
      "V18Field",
      "V18Alert",
      "V18Skeleton",
      "v18-input",
      "platform-table",
      "platform-box",
    ]) {
      expect(controls).toContain(token);
    }

    const stepUp = readFileSync(join(process.cwd(), "src/app/platform/_components/platform-step-up.tsx"), "utf8");
    for (const token of ["V18Panel", "V18Button", "V18Field", "V18Alert", "v18-input"]) {
      expect(stepUp).toContain(token);
    }

    const actions = read("artifact-actions.tsx");
    for (const token of ["V18Button", "V18Alert", "PlatformStepUpPanel", "v18-btn"]) {
      expect(actions).toContain(token);
    }
  });
});
