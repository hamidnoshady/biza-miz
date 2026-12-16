/**
 * Source guard across BOTH inventory surfaces (hospitality + retail): no
 * native <select>, no Radix Dialog/TabBar, and no legacy CSS module import.
 *
 * The V20 workspace composes SearchableSelect, V18SlideOver and the shared
 * V20 panel/print styles only. A new screen that hand-rolls a control or pulls
 * back the retired `inventory-workspace.module.css` fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = join(__dirname, "..", "..", "..", "..", "src");
const DIRS = [
  join(SRC_ROOT, "app", "dashboard", "inventory"),
  join(SRC_ROOT, "app", "dashboard", "stock"),
];

const ALLOWED_CSS = new Set([
  "inventory-v20.module.css",
  "inventory-shell.module.css",
  "warehouse-documents-print.module.css",
  "returns-print.module.css",
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    if (/\.test\.(ts|tsx)$/.test(name)) continue;
    out.push(full);
  }
  return out;
}

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...cssFiles(full));
      continue;
    }
    if (name.endsWith(".css")) out.push(full);
  }
  return out;
}

const FILES = DIRS.flatMap(sourceFiles);

describe("inventory + stock V20 source guard", () => {
  it("walks both folders and finds source files", () => {
    expect(FILES.length).toBeGreaterThan(20);
  });

  it("renders no native <select> — every picker is SearchableSelect or a V20 control", () => {
    for (const file of FILES) {
      const source = readFileSync(file, "utf8");
      expect(source, `${relative(SRC_ROOT, file)} renders a native <select>`).not.toMatch(
        /<select[\s>]/,
      );
    }
  });

  it("uses V18SlideOver/V20 primitives instead of Radix Dialog or TabBar", () => {
    for (const file of FILES) {
      const source = readFileSync(file, "utf8");
      expect(source, `${relative(SRC_ROOT, file)} imports Radix Dialog`).not.toMatch(
        /from\s+["']@\/components\/ui\/dialog["']/,
      );
      expect(source, `${relative(SRC_ROOT, file)} renders <Dialog>`).not.toMatch(
        /<Dialog(?:Content|Header|Title|Description)?\b/,
      );
      expect(source, `${relative(SRC_ROOT, file)} imports TabBar from page-chrome`).not.toMatch(
        /\bTabBar\b/,
      );
    }
  });

  it("imports only the approved V20/print CSS modules and keeps the retired stylesheet deleted", () => {
    const modules = DIRS.flatMap(cssFiles).map((file) => relative(SRC_ROOT, file));
    expect(modules.every((rel) => !rel.includes("inventory-workspace.module.css"))).toBe(true);
    for (const rel of modules) {
      const cssName = basename(rel);
      expect(ALLOWED_CSS.has(cssName), `${rel} is not an approved CSS module`).toBe(true);
    }
    for (const file of FILES) {
      const source = readFileSync(file, "utf8");
      const imports = [...source.matchAll(/from\s+["']([^"']+\.css)["']/g)].map((m) => m[1]);
      for (const cssImport of imports) {
        const cssName = basename(cssImport);
        expect(ALLOWED_CSS.has(cssName), `${relative(SRC_ROOT, file)} imports ${cssImport}`).toBe(
          true,
        );
      }
    }
  });
});
