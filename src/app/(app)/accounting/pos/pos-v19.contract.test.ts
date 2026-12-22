import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const PAGE = read("./page.tsx");
const SCREEN = read("./pos-v19.tsx");
const CATALOG = read("./pos-catalog.ts");

/**
 * The POS V19 contract, pinned at the source boundary: every sale, catalogue,
 * customer, table, courier and payment read is a real API, the two modes and
 * the touch viewport are the same component, and no native date input or
 * placeholder data can slip back in.
 */
describe("unified POS V19", () => {
  it("reads and writes the real backend only", () => {
    expect(CATALOG).toContain('"/api/menu"');
    expect(CATALOG).toContain('"/api/jewelry/items"');
    expect(CATALOG).toContain('"/api/watch/units"');
    expect(CATALOG).toContain('"/api/automotive/vehicles');
    expect(SCREEN).toContain('"/api/orders"');
    expect(SCREEN).toContain("`/api/orders/${created.data.id}/pay`");
    expect(SCREEN).toContain('"/api/sales/invoices"');
    expect(SCREEN).toContain("withBalance=1&role=Customer&q=");
    expect(SCREEN).toContain('"/api/tables"');
    expect(SCREEN).toContain('"/api/couriers"');
    expect(SCREEN).toContain("usePaymentMethods");
    expect(SCREEN).not.toMatch(/mock|fixture|sampleProduct|fake/i);
  });

  it("keeps the industry in the catalogue/line payload, not in a second screen", () => {
    expect(PAGE).toContain("<PosV19");
    expect(PAGE).not.toContain("PosScreen");
    expect(PAGE).not.toContain("RetailInvoiceScreen");
    expect(SCREEN).toContain("buildRetailLines");
    expect(SCREEN).toContain('case "gold"');
    expect(SCREEN).toContain('case "watch"');
    expect(SCREEN).toContain('case "cosmetic"');
    expect(SCREEN).toContain('case "vehicle"');
    expect(SCREEN).toContain('case "service"');
  });

  it("uses the shared left-edge inspector and a viewport fullscreen flag", () => {
    expect(SCREEN).toContain("V18SlideOver");
    expect(SCREEN).toContain('document.documentElement.dataset.posFullscreen = "1"');
    expect(SCREEN).not.toContain("requestFullscreen");
    expect(SCREEN).not.toContain('type="date"');
  });

  it("keeps the cart across modes and offers both selling modes for every trade", () => {
    expect(SCREEN).toContain("ساده (کارت محصول)");
    expect(SCREEN).toContain("عادی (فرم فاکتور)");
    expect(SCREEN).toContain("افزودن به فاکتور");
    expect(SCREEN).toContain("تقسیم روش");
    expect(SCREEN).toContain("سفارش باز");
  });

  it("keeps the product picker popover on the V18 token surface and bounded to the viewport", () => {
    const CSS = read("./pos-v19.module.css");
    expect(SCREEN).toContain("v18-popover ${styles.productPickerPopover}");
    expect(CSS).toContain(".productPickerPopover.productPickerPopover");
    expect(CSS).toContain("max-width: min(440px, calc(100vw - 24px))");
  });

  it("shows a thumbnail only when the row really has one", () => {
    expect(SCREEN).toContain("const showImage = Boolean(src) && !imageFailed");
    expect(SCREEN).toContain("showImage ? (");
    expect(SCREEN).not.toMatch(/\bplaceholder box\b/i);
  });
});
