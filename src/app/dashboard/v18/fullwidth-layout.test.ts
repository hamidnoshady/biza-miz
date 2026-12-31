import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const TOKENS = read("./tokens.css");
const PAGE_CHROME = read("../page-chrome.tsx");
const SHELLS = {
  products: read("../products/v20/products-shell.module.css"),
  special: read("../special-v20/special-shell.module.css"),
  inventory: read("../inventory/v20/inventory-shell.module.css"),
};
const POS = read("../../../app/(app)/accounting/pos/pos-v19.module.css");
const DASHBOARD_HOME = read("../dashboard-home.module.css");

function ruleBlock(css: string, selectorPattern: string): string {
  const escaped = selectorPattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing rule ${selectorPattern}`).not.toBeNull();
  return match![1];
}

function expectFullWidthColumn(block: string, label: string) {
  expect(block, `${label} must fill the shell column`).toMatch(/width:\s*100%/);
  expect(block, `${label} must not cap its width`).not.toMatch(/max-width:\s*\d/);
  expect(block, `${label} must not center a capped column`).not.toMatch(/margin:\s*0\s+auto/);
  expect(block, `${label} must keep AI dock clearance`).toMatch(/144px/);
}

describe("full-width shell column regression guard", () => {
  it("keeps .v18-page-content full width with AI dock clearance and mobile clearance", () => {
    const block = ruleBlock(TOKENS, ".v18-page-content");
    expectFullWidthColumn(block, ".v18-page-content");
    expect(block).toMatch(/max-width:\s*none/);

    const mobileBlocks = [...TOKENS.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]);
    expect(
      mobileBlocks.some((block) => /\.v18-page-content\s*\{[^}]*128px/.test(block)),
      "mobile .v18-page-content keeps the 128px dock clearance",
    ).toBe(true);
  });

  it("keeps every V20 shell .pageContent full width with no nested double padding", () => {
    for (const [name, css] of Object.entries(SHELLS)) {
      const block = ruleBlock(css, ".pageContent");
      expectFullWidthColumn(block, `${name} .pageContent`);
      expect(block).toMatch(/max-width:\s*none/);

      const nested = ruleBlock(css, ".pageContent :global(.v18-page-content)");
      expect(nested, `${name} nested .v18-page-content reset`).toMatch(/padding:\s*0/);
      expect(nested).toMatch(/max-width:\s*none/);
    }
  });

  it("keeps the POS page full width while preserving fullscreen rules", () => {
    const block = ruleBlock(POS, ".page:global(.v18-page-content)");
    expectFullWidthColumn(block, "POS page");
    expect(block).toMatch(/max-width:\s*none/);
    expect(block).toMatch(/padding-bottom:\s*144px/);

    const fullscreen = ruleBlock(POS, ".page.pageFullscreen");
    expect(fullscreen).toMatch(/max-width:\s*none/);
  });

  it("keeps the dashboard home canvas full width", () => {
    const block = ruleBlock(DASHBOARD_HOME, ".canvas");
    expect(block).toMatch(/width:\s*100%/);
    expect(block).toMatch(/max-width:\s*none/);
    expect(block).not.toMatch(/margin:\s*0\s+auto/);
    expect(block).toMatch(/170px/);
  });

  it("keeps PageShell full width without a centered max-width cap", () => {
    const shell = PAGE_CHROME.match(/export function PageShell[\s\S]*?\n\}/)?.[0] ?? "";
    expect(shell).toContain("w-full");
    expect(shell).not.toMatch(/max-w-\[/);
    expect(shell).not.toContain("mx-auto");
  });
});
