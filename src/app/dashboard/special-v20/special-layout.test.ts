import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

it("provides V18 tokens to the shared assistant sibling, not only the special page", () => {
  const workspace = source("../workspace-shell.tsx");
  const special = workspace.slice(workspace.indexOf("const specialV20Chrome"), workspace.indexOf("const standardChrome"));
  expect(special).toMatch(/<div className="v18-surface-root">\s*<TenantAssistantFrame[^>]*skin="v18"[^>]*>\s*<SpecialV20Shell/);
  expect(special).toMatch(/<\/SpecialV20Shell>\s*<\/TenantAssistantFrame>\s*<\/div>/);
});

it("places mobile navigation above the dock but below the detail drawer", () => {
  const shell = source("./special-shell.module.css");
  const dock = Number(source("../v18/tokens.css").match(/\.v18-ai-dock\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
  const shade = Number(shell.match(/\.mobileShade\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
  const sidebar = Number([...shell.matchAll(/\.sidebar\s*\{[^}]*z-index:\s*(\d+)/g)].at(-1)?.[1]);
  expect(shade).toBeGreaterThan(dock);
  expect(sidebar).toBeGreaterThan(shade);
  expect(sidebar).toBeLessThan(155);
  expect(shell).toContain("scroll-padding-block-end: calc(88px + env(safe-area-inset-bottom");
});
