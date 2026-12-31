/** Source-level regressions for the V20 add-product studio's phone/tablet layout. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const here = fileURLToPath(new URL("./", import.meta.url));
const studio = readFileSync(join(here, "v20/product-studio.tsx"), "utf8");
const css = readFileSync(join(here, "v20/products-v20.module.css"), "utf8");

describe("add-product V20 responsive layout", () => {
  it("stacks the studio and side rail until the desktop breakpoint", () => {
    expect(css).toMatch(/@media \(min-width: 1280px\)/);
    expect(studio).toContain("<aside className={styles.studioSide}");
  });

  it("keeps the save and draft actions reachable on phones", () => {
    expect(studio).toContain('className={styles.mobileSave}');
    expect(studio).toContain("در حال ثبت…");
    expect(css).toMatch(/@media \(min-width: 1080px\)\s*{\s*\.mobileSave\s*{\s*display: none;/);
  });

  it("stacks save and draft in one flexible column on narrow phones", () => {
    expect(css).toMatch(/@media \(max-width: 420px\)\s*\{\s*\.mobileSave\s*\{\s*grid-template-columns: minmax\(0, 1fr\);/);
    expect(css).toMatch(/\.mobileSave button\s*\{[^}]*height: auto;[^}]*white-space: normal;/);
  });

  it("shows only the sticky mobile submit below 1080px, hiding both header and panel-footer submits", () => {
    expect(studio).toContain("styles.footSubmit");
    expect(studio).toContain("styles.topSubmit");
    const mobileBlock = css.slice(css.indexOf("@media (max-width: 1079.98px)"));
    expect(mobileBlock).toContain(".topSubmit");
    expect(mobileBlock).toMatch(/\.topSubmit\s*{\s*display: none;/);
    expect(mobileBlock).toMatch(/\.panelFoot \.footSubmit\s*{\s*display: none;/);
  });

  it("keeps one desktop primary submit by removing the header copy on the final step", () => {
    expect(studio).toMatch(/step !== "attributes" \? \(\s*<button[\s\S]*?styles\.topSubmit/);
    expect(studio).toMatch(/styles\.footSubmit[\s\S]*?\{submitLabel\}/);
  });

  it("reserves the compact assistant band above the sticky mobile save footer", () => {
    expect(css).toMatch(
      /:global\(body:has\(\.v18-ai-dock\)\) \.mobileSave\s*\{\s*padding-bottom:\s*calc\(72px \+ env\(safe-area-inset-bottom, 0px\)\);/,
    );
  });

  it("stacks base grids and only adds columns at breakpoints", () => {
    expect(css).toMatch(/\.grid2\s*{\s*display: grid;\s*grid-template-columns: repeat\(2/);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.grid2,[\s\S]*?grid-template-columns: 1fr;/);
  });

  it("keeps destructive and action controls at touch size on phones", () => {
    expect(css).toMatch(/\.vdelBtn\s*{\s*width: 34px;\s*height: 34px;/);
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.btn\s*{\s*min-height: 44px;/);
  });
});
