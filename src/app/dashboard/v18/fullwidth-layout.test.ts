import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const GLOBALS = read("../../globals.css");
const TOKENS = read("./tokens.css");
const PAGE_CHROME = read("../page-chrome.tsx");
const DASHBOARD_HOME = read("../dashboard-home.module.css");
const SHELLS = {
  products: read("../products/v20/products-shell.module.css"),
  special: read("../special-v20/special-shell.module.css"),
  inventory: read("../inventory/v20/inventory-shell.module.css"),
};
const POS = read("../../../app/(app)/accounting/pos/pos-v19.module.css");

function ruleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing rule ${selector}`).not.toBeNull();
  return match![1];
}

function expectSharedCenteredFrame(block: string, label: string) {
  expect(block, `${label} must fill narrow shell columns`).toMatch(/width:\s*100%/);
  expect(block, `${label} must center at wide widths`).toMatch(/margin(?:-inline)?:\s*0\s+auto/);
  expect(block, `${label} must use the shared 1280px token`).toMatch(/max-width:\s*var\(--app-page-content-max(?:,\s*1280px)?\)/);
  expect(block, `${label} must not carry a competing numeric cap`).not.toMatch(/max-width:\s*\d/);
}

describe("shared centered page-frame regression guard", () => {
  it("defines one 1280px content-width token globally", () => {
    expect(GLOBALS).toMatch(/--app-page-content-max:\s*1280px/);
  });

  it("keeps the V18/V19 shared frame centered at 1280px and fluid on narrow screens", () => {
    const block = ruleBlock(TOKENS, ".v18-page-content");
    expectSharedCenteredFrame(block, ".v18-page-content");
    expect(block).toMatch(/box-sizing:\s*border-box/);
    expect(block).toMatch(/144px/);

    const mobileBlocks = [...TOKENS.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]);
    expect(
      mobileBlocks.some((mobile) => /\.v18-page-content\s*\{[^}]*128px/.test(mobile)),
      "mobile .v18-page-content keeps 128px dock clearance and its narrow gutters",
    ).toBe(true);
  });

  it("keeps all V20 shells on the same centered frame with nested-frame resets", () => {
    for (const [name, css] of Object.entries(SHELLS)) {
      const block = ruleBlock(css, ".pageContent");
      expectSharedCenteredFrame(block, `${name} .pageContent`);
      expect(block).toMatch(/144px/);

      const nested = ruleBlock(css, ".pageContent :global(.v18-page-content)");
      expect(nested).toMatch(/width:\s*100%/);
      expect(nested).toMatch(/max-width:\s*none/);
      expect(nested).toMatch(/margin:\s*0/);
      expect(nested).toMatch(/padding:\s*0/);
    }
  });

  it("keeps PageShell, dashboard home, and POS on the shared 1280px frame", () => {
    const pageShell = PAGE_CHROME.match(/export function PageShell[\s\S]*?\n\}/)?.[0] ?? "";
    expect(pageShell).toContain("mx-auto");
    expect(pageShell).toContain("max-w-[var(--app-page-content-max)]");

    expectSharedCenteredFrame(ruleBlock(DASHBOARD_HOME, ".canvas"), "dashboard home canvas");

    const pos = ruleBlock(POS, ".page:global(.v18-page-content)");
    expect(pos).toMatch(/max-width:\s*var\(--app-page-content-max,\s*1280px\)/);
    expect(pos).toMatch(/margin-inline:\s*auto/);
    expect(pos).toMatch(/padding-bottom:\s*144px/);
  });
});
