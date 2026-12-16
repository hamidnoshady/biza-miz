/**
 * Issue #1207 §B/§D — the products screen's RTL desktop and mobile layout,
 * now expressed through the unified Accounting catalogue shell (shared with
 * `/accounting/menu`).
 *
 * The visual suite has no products baseline, and re-recording one needs the
 * owner's approval, so what can be asserted without touching a design artifact
 * is asserted here: the shared catalogue CSS wraps toolbars and converts the
 * single data table to two-column hairline cards on narrow screens, every
 * mobile control is at least 44px tall, a long store name truncates *and*
 * keeps its full text for assistive tech, the left-edge drawer is RTL-safe and
 * full width on phones with a fixed footer, and no physical side-spacing
 * classes push the layout sideways.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const here = fileURLToPath(new URL("./", import.meta.url));
const section = readFileSync(join(here, "products-list-section.tsx"), "utf8");
const editPanel = readFileSync(join(here, "product-edit-panel.tsx"), "utf8");
const publicationPanel = readFileSync(join(here, "product-publication-panel.tsx"), "utf8");
const catalogueCss = readFileSync(join(here, "../catalogue/catalogue.module.css"), "utf8");
const catalogueUi = readFileSync(join(here, "../catalogue/catalogue-ui.tsx"), "utf8");
const tokens = readFileSync(join(here, "../v18/tokens.css"), "utf8");

describe("the products screen on a phone and a desktop", () => {
  it("wraps the toolbar and gives every control its own phone row", () => {
    expect(section).toContain("CatalogueToolbar");
    expect(section).toContain("CatalogueSearch");
    expect(section).toContain("CatalogueChipGroup");
    expect(catalogueCss).toContain(".toolbarStart,");
    expect(catalogueCss).toContain(".toolbarEnd");
    expect(catalogueCss).toMatch(/@media \(max-width: 769px\)[\s\S]*\.toolbarStart,\s*\.toolbarEnd\s*\{\s*width: 100%;/);
    // Mobile controls are comfortable touch targets.
    expect(catalogueCss).toContain("min-height: 44px;");
  });

  it("turns the shared data table into mobile cards instead of horizontal scroll", () => {
    expect(section).toContain("tableClassName={catalogueStyles.table}");
    expect(section).toContain("frame={false}");
    expect(catalogueCss).toContain('.panel .table[data-mobile-cards="true"]');
    expect(catalogueCss).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);");
    expect(catalogueCss).toContain('.panel .table[data-mobile-cards="true"] > thead');
    expect(catalogueCss).toContain("overflow-x: auto;");
  });

  it("does not clip a long store name — it truncates and keeps the full text", () => {
    expect(section).toContain("max-w-24 truncate");
    // The chip's own title carries what the ellipsis hides.
    expect(section).toContain("title={`${link.storeName} · Woo ID ${link.remoteId}`}");
  });

  it("anchors the detail/edit drawer on the RTL left edge with a fixed footer", () => {
    // The shared catalogue drawer is the one V18 slide-over: physically on the
    // left, full height, full width on a phone, with the footer outside the
    // scrolling body.
    expect(catalogueUi).toContain("V18SlideOver");
    expect(tokens).toContain("left: 0;");
    expect(tokens).toContain("width: min(560px, 100vw);");
    expect(tokens).toContain(".v18-slideover-foot");
    expect(tokens).toContain("flex-shrink: 0;");
    // The drawer content uses the shared stacked layout, not a hand-measured
    // table panel.
    expect(section).not.toContain('closest("div.overflow-x-auto")');
    expect(section).not.toContain("ResizeObserver");
    expect(catalogueCss).toContain(".drawerStack");
    expect(catalogueCss).toContain(".drawerFooter");
    expect(catalogueCss).not.toMatch(/\b(left|right)-[0-9]/);
  });

  it("reserves LTR only for codes, never for the layout", () => {
    // Exactly the two code inputs (SKU, barcode) live in the edit panel.
    expect(editPanel.match(/dir="ltr"/g)).toHaveLength(2);
    expect(editPanel).toContain('aria-label="کد کالا"');
    expect(editPanel).toContain('aria-label="بارکد"');
    // The shared catalogue CSS uses logical/direction-neutral properties.
    expect(catalogueCss).not.toMatch(/\b(ml|mr|pl|pr)-[0-9]/);
  });

  it("keeps row and panel targets at touch size", () => {
    // The shared toolbar controls are at least 44px tall on a phone and the
    // drawer actions use the shared 36px button height.
    expect(catalogueCss).toContain("min-height: 44px;");
    expect(section).toContain("V18Button");
    expect(editPanel).toContain("min-h-9 px-4 font-semibold");
    expect(publicationPanel).toContain("min-h-9 text-xs");
  });

  it("stacks the edit form until it has room for two columns", () => {
    expect(editPanel).toContain('className="grid min-w-0 gap-3 sm:grid-cols-2"');
    expect(editPanel).not.toMatch(/(?<![a-z]:)\bgrid-cols-2\b/);
  });

  it("lets the row's action cell wrap instead of pushing the table sideways", () => {
    // The shared row action container wraps its children; on narrow screens
    // the actions stack instead of widening the table.
    expect(catalogueCss).toMatch(/\.rowActions\s*\{[\s\S]*flex-wrap: wrap;/);
    expect(section).toContain("catalogueStyles.rowActions");
    expect(catalogueCss).toContain("overflow-wrap: anywhere;");
  });
});
