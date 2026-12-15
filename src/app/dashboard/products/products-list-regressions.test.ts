import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The wiring invariants of «لیست محصولات» — the seams the pure unit suite
 * (`src/lib/product-list.test.ts`) cannot see.
 *
 * The screen uses the unified Accounting catalogue shell shared with
 * `/accounting/menu`: one page header and action group, a dark KPI strip,
 * a compact contained list toolbar, a four-column shared DataTable that turns
 * into mobile cards, and a physical left-edge detail/edit drawer with a fixed
 * footer. These assertions pin the behaviour that survived that redesign —
 * search, status/source/store/duplicate filtering, KPI counts, the numbered
 * pager, the stock/price/stock-label write paths, real store state and the
 * separation of stock state from publication state.
 */

const here = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const SECTION = here("./products-list-section.tsx");
const CATALOGUE_UI = readFileSync("src/app/dashboard/catalogue/catalogue-ui.tsx", "utf8");
const CATALOGUE_CSS = readFileSync("src/app/dashboard/catalogue/catalogue.module.css", "utf8");
const EDIT_PANEL = readFileSync("src/app/dashboard/products/product-edit-panel.tsx", "utf8");
const PAGE = here("../../(app)/accounting/products/page.tsx");
const SPECIALIST = readFileSync("src/app/dashboard/products/specialist-catalogue.tsx", "utf8");
const AUTOMOTIVE = readFileSync("src/app/dashboard/products/automotive-catalogue.tsx", "utf8");

describe("the products list keeps the shared-chrome contract", () => {
  it("renders the unified catalogue cockpit from the shared counters and status filters", () => {
    for (const marker of ["CatalogueKpiStrip", "CatalogueMetricTile", "productKpis(items)", "CatalogueHeader"]) {
      expect(SECTION, `renders ${marker}`).toContain(marker);
    }
    // The four tiles the board promises, fed by the shared counters. The
    // fourth is the real linked-to-store count, kept separate from stock.
    for (const label of ['label: "کل محصولات"', 'label: "موجود در انبار"', 'label: "ناموجود"', 'label: "متصل به فروشگاه"']) {
      expect(SECTION).toContain(label);
    }
    // The approved design-system icons, not new glyph choices.
    for (const icon of ["PackageIcon", "CheckCircle2Icon", "XCircleIcon", "GlobeIcon"]) {
      expect(SECTION).toContain(icon);
    }
    // Each tile is also its status filter.
    for (const filter of [
      'onClick: () => setStatusFilter("all")',
      'setStatusFilter(statusFilter === "in_stock" ? "all" : "in_stock")',
      'setStatusFilter(statusFilter === "out_of_stock" ? "all" : "out_of_stock")',
      'setWooFilter(wooFilter === "linked" ? "all" : "linked")',
    ]) {
      expect(SECTION).toContain(filter);
    }
    // Stock filters and publication state stay distinct: the non-sellable
    // status still has its own filter chip.
    expect(SECTION).toContain('value: "non_sellable"');
    expect(SECTION).toContain("CatalogueKpiStrip");
  });

  it("keeps the table on the shared DataTable primitives, now four compact columns", () => {
    expect(SECTION).toContain('from "@/app/dashboard/data-table"');
    expect(SECTION).toContain("<DataTable");
    expect(SECTION).toContain('caption="فهرست کالاها، موجودی و قیمت‌ها"');
    // Issue #1207 §B: the eleven-column RTL table became four readable ones —
    // product, one primary stock/price state, source/store chips, actions.
    expect(SECTION).toContain('<SortHeader label="محصول"');
    expect(SECTION).toContain('<SortHeader label="موجودی و قیمت"');
    expect(SECTION).toContain('<SortHeader label="وضعیت و اتصال"');
    expect(SECTION).toContain('<SortHeader label="آخرین تغییر"');
    expect(SECTION).toContain("CataloguePill");
    expect(SECTION).toContain("productStatus(item)");
    // Mobile is the same shared table rendered as two-column cards.
    expect(SECTION).toContain("tableClassName={catalogueStyles.table}");
    expect(SECTION).not.toContain("min-w-[52rem]");
    expect(CATALOGUE_CSS).toContain(".panel .table[data-mobile-cards=\"true\"]");
  });

  it("keeps the page header user-facing (no architecture phrasing)", () => {
    expect(SECTION).toContain('title="محصولات"');
    expect(SECTION).toContain("مدیریت محصولات، موجودی، قیمت و اتصال به فروشگاه آنلاین.");
    expect(PAGE).toContain("KnowledgeHelpButton");
    expect(PAGE).not.toContain("همان برد کالای صنف");
    // The page hands every trade the shared board, with the server-derived
    // cost permission — never a hard-coded true.
    expect(PAGE).toContain("<AutomotiveCatalogue");
    expect(PAGE).toContain("<SpecialistCatalogue");
    expect(PAGE).toContain("<ProductsListSection");
    expect(PAGE).toContain("canSeeCost={canSeeCost}");
    expect(PAGE).toContain("canViewIntegrations={canViewIntegrations}");
    expect(PAGE).toContain("specialistCatalogueForPage()");
    // The empty state promises «افزودن محصول»; the board offers it.
    expect(SECTION).toContain("افزودن محصول");
    expect(SECTION).toContain('accountingProductsHref("new")');
    // Each trade's own screen renders the same shared header, KPI strip and
    // left-edge drawer instead of its own shell.
    for (const file of [SECTION, SPECIALIST, AUTOMOTIVE]) {
      expect(file).toContain("CatalogueHeader");
      expect(file).toContain("CatalogueKpiStrip");
      expect(file).toContain("CatalogueDrawer");
    }
  });
});

describe("search and status filtering", () => {
  it("keeps the normalized search path and its placeholder", () => {
    for (const marker of [
      "normalizeListSearch(deferredSearch)",
      "variantSearchNeedles(item)",
      "variantMatchesNeedle(needles, needle)",
      "useDeferredValue(search)",
    ]) {
      expect(SECTION, `keeps ${marker}`).toContain(marker);
    }
    expect(SECTION).toContain('placeholder="جستجو در نام محصول، کد کالا یا بارکد…"');
    expect(SECTION).toContain('label="جستجوی محصول"');
  });

  it("offers the four status filters as chips with counts", () => {
    expect(SECTION).toContain('value: "all", label: "همه"');
    expect(SECTION).toContain('value: "in_stock", label: "موجود"');
    expect(SECTION).toContain('value: "out_of_stock", label: "ناموجود"');
    expect(SECTION).toContain('value: "non_sellable", label: "غیر قابل فروش"');
    expect(SECTION).toContain('label="فیلتر وضعیت محصول"');
    expect(SECTION).toContain("CatalogueChip");
    expect(SECTION).toContain("statusCounts[option.value]");
  });

  it("sorts through the pure helper and exposes aria-sort on the header", () => {
    expect(SECTION).toContain("sortProducts(filtered, sort.key, sort.direction)");
    expect(SECTION).toContain("nextSortState(current, key)");
    expect(SECTION).toContain("CatalogueSortHeader");
    expect(CATALOGUE_UI).toContain('aria-sort={ariaSort}');
    expect(CATALOGUE_UI).toContain('direction === "asc" ? "ascending" : "descending"');
  });

  it("combines search and status over the already-loaded list", () => {
    // The AND the reference asks for: «Gliss» + «موجود» = only in-stock Gliss.
    expect(SECTION).toContain("(!needle || variantMatchesNeedle(needles, needle)) &&");
    expect(SECTION).toContain("variantMatchesStatusFilter(item, statusFilter)");
    expect(SECTION).toMatch(/\$\{apiBase\}\/items`/);
  });

  it("returns the pager to the first page when the list narrows", () => {
    expect(SECTION).toContain("setPage(0)");
    expect(SECTION).toContain(
      "[deferredSearch, statusFilter, wooFilter, sourceFilter, storeFilter, pageSize, sort]",
    );
  });

  it("exports the current filtered result through the shared CSV builder", () => {
    // …in the business's selected unit, like every other export.
    expect(SECTION).toContain("buildProductsCsv(sorted, money.unit)");
    expect(SECTION).toContain("دانلود CSV");
    expect(SECTION).toContain("const PAGE_SIZES = [10, 20, 50] as const;");
    expect(SECTION).toContain("ردیف در صفحه");
  });
});

describe("the numbered pager", () => {
  it("draws its window through the shared pageWindow helper", () => {
    expect(SECTION).toContain("pageWindow(safePage + 1, pageCount)");
  });

  it("keeps prev/next, the result summary and the active-page semantics", () => {
    expect(SECTION).toContain('aria-label="صفحه‌بندی لیست محصولات"');
    expect(SECTION).toContain('aria-label="صفحهٔ قبل"');
    expect(SECTION).toContain('aria-label="صفحهٔ بعد"');
    expect(SECTION).toContain('aria-current={active ? "page" : undefined}');
    expect(SECTION).toContain("نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)}");
  });
});

describe("the stock/price write path survives the restyle", () => {
  it("still posts the receipt to the trade's own stock route", () => {
    expect(SECTION).toContain("${apiBase}/items/${item.id}/stock");
    expect(SECTION).toContain("quantity: quantityText || undefined");
    expect(SECTION).toContain("unitPrice: unitPriceText ? money.fromInput(Math.round(unitPriceValue ?? 0)) : undefined");
  });

  it("keeps the three fields on PersianNumberInput with the money unit", () => {
    expect(SECTION).toContain("<PersianNumberInput");
    expect(SECTION).toContain("تعداد ورودی");
    expect(SECTION).toContain("بهای تمام‌شده هر واحد (");
    expect(SECTION).toContain("قیمت فروش هر واحد (");
    expect(SECTION).toContain("{money.unitLabel}");
  });

  it("keeps the client-side copies of the server's rules", () => {
    for (const message of [
      "تعداد ورودی یا قیمت فروش را وارد کنید.",
      "تعداد ورودی باید بزرگ‌تر از صفر باشد.",
      "بهای تمام‌شده برای ورود کالا لازم است.",
      "قیمت فروش نامعتبر است.",
    ]) {
      expect(SECTION).toContain(message);
    }
  });

  it("still surfaces the server's own validation text and coded failures", () => {
    expect(SECTION).toContain("data.message?.trim() || errorMessage(data.error)");
    expect(SECTION).toContain('role="alert"');
  });

  it("keeps the detail panels in the left-edge drawer and the busy state", () => {
    // The redraw moved the old inline expansion into one shared drawer with
    // explicit tabs: details/edit, stock and publication/duplicate.
    expect(SECTION).toContain("CatalogueDrawer");
    expect(SECTION).toContain('{ key: "detail", label: "جزئیات و ویرایش" }');
    expect(SECTION).toContain('{ key: "stock", label: "موجودی و بارکد" }');
    expect(SECTION).toContain('{ key: "publish", label: "انتشار در فروشگاه" }');
    expect(SECTION).toContain("ProductDetailsPanel");
    expect(SECTION).toContain("ProductEditPanel");
    expect(SECTION).toContain("StockPanel");
    expect(SECTION).toContain("ContentPanel");
    expect(SECTION).toContain("ProductDuplicatePanel");
    expect(SECTION).toContain('tab === "detail"');
    expect(SECTION).toContain('tab === "stock"');
    expect(SECTION).toContain('tab === "publish"');
    expect(SECTION).toContain("در حال ذخیره…");
    // The drawer is the shared V18 slide-over, which is physically anchored
    // to the LEFT edge and is full width on mobile.
    expect(CATALOGUE_UI).toContain("V18SlideOver");
    const tokens = readFileSync("src/app/dashboard/v18/tokens.css", "utf8");
    expect(tokens).toContain("left: 0;");
    expect(tokens).toContain("width: min(560px, 100vw);");
    expect(tokens).toContain("v18-slideover-foot");
  });

  it("never sends the purchase cost to the browser unless the server allowed it", () => {
    expect(SECTION).toContain("canSeeCost");
    expect(SECTION).toContain("unitCost: null");
    expect(SECTION).toContain("canSeeCost ? (");
    for (const marker of ["canSeeCost", "canSeeCatalogueCost", "vehicles.cost_view"]) {
      expect(SPECIALIST + AUTOMOTIVE + readFileSync("src/app/dashboard/products/workspace-context.ts", "utf8")).toContain(marker);
    }
  });
});

describe("the empty, filtered and failed states", () => {
  it("keeps the three recovery texts on the shared catalogue state", () => {
    expect(SECTION).toContain("<CatalogueState");
    expect(SECTION).toContain("کالایی ثبت نشده است؛ از «افزودن محصول» اولین کالا را ثبت کنید.");
    expect(SECTION).toContain('title="محصولی با این فیلتر پیدا نشد"');
    expect(SECTION).toContain("پاک کردن فیلترها");
    expect(SECTION).toContain("کالاها خوانده نشد؛ اتصال را بررسی کنید.");
    expect(SECTION).toContain("تلاش دوباره");
  });
});

describe("Accounting product rows expose per-store Woo link and delivery status", () => {
  it("shows store-specific remote IDs and distinguishes pending from acknowledged and failed work", () => {
    for (const marker of [
      '"/api/products/woo-links"',
      "wooLinksByLocalId.get(item.id)",
      "link.storeName",
      "link.remoteId",
      "مدیریت این فروشگاه",
      "/websites/wp/products?store=${encodeURIComponent(link.connectionId)}",
      // The badge vocabulary moved into the pure module and is asserted here
      // through the row's own use of it.
      "STORE_LINK_STATE_LABEL[state]",
      "STORE_LINK_STATE_TONE[state]",
      "storeLinkState(link)",
      "آخرین دریافت کاتالوگ",
      "آخرین تأیید ارسال",
      "بدون پیوند ووکامرس",
    ]) {
      expect(SECTION, `shows ${marker}`).toContain(marker);
    }
    expect(SECTION).toContain('linksState === "unavailable"');
    expect(SECTION).toContain("forbidden");
    // §B: a stale badge must be refreshable without a full page reload.
    expect(SECTION).toContain("تازه‌سازی وضعیت ارسال");
    expect(SECTION).toContain("void loadWooLinks()");
    // The link/count reads are only attempted when the integration view
    // permission was granted, so unauthorized publication data never flows.
    expect(SECTION).toContain("if (!canViewIntegrations)");
    expect(SECTION).toContain("duplicateState !== \"ready\"");
  });
});

describe("issue #1207 — the compact row keeps its three store states apart", () => {
  it("derives the row's store action instead of hard-coding one label", () => {
    expect(SECTION).toContain("ProductStoreActionButton");
    expect(SECTION).toContain("productRowAction({ links, duplicate })");
    // The old universal control is gone from the screen.
    expect(SECTION).not.toContain("انتشار / پیوند فروشگاه");
  });

  it("offers the four-part Woo/duplicate filter over the already-loaded list", () => {
    expect(SECTION).toContain("PRODUCT_WOO_FILTERS");
    expect(SECTION).toContain("matchesWooFilter(linkStateByLocalId.get(item.id) ?? \"unlinked\", isDuplicate(item), wooFilter)");
    expect(SECTION).toContain('aria-label="فیلتر پیوند فروشگاه و تکراری"');
  });

  it("offers «ویرایش» in the row's details area, through the same meta write path", () => {
    expect(SECTION).toContain('onInline("edit")');
    expect(SECTION).toContain('inlineMode === "edit"');
    expect(SECTION).toContain("<ProductEditPanel item={item}");
    // The panel owns the identity fields only; stock/price and descriptions keep
    // their own panels, and no edit path touches a store.
    expect(EDIT_PANEL).toContain("/api/products/items/${item.id}/meta");
    expect(EDIT_PANEL).toContain("PATCH");
    expect(EDIT_PANEL).not.toContain("/api/products/publications");
  });

  it("separates «محصول اصلی» from «تنوع»", () => {
    expect(SECTION).toContain("محصول اصلی");
    expect(SECTION).toContain("تنوع");
    expect(SECTION).toContain("از «{item.parentName}»");
    // The family's own stock state is "none of its own", not a fabricated zero.
    expect(SECTION).toContain('"بدون موجودی مستقل"');
    expect(SECTION).toContain("موجودی در تنوع‌ها");
  });

  it("offers the source filter and the per-store filter when more than one store exists", () => {
    expect(SECTION).toContain("PRODUCT_SOURCE_FILTERS");
    expect(SECTION).toContain("matchesSourceFilter(item.source, sourceFilter)");
    expect(SECTION).toContain('aria-label="فیلتر منبع محصول"');
    expect(SECTION).toContain("matchesStoreFilter(wooLinksByLocalId.get(item.id) ?? [], storeFilter)");
    expect(SECTION).toContain("storesInLinks(wooLinks)");
    expect(SECTION).toContain("stores.length > 1");
    expect(SECTION).toContain('aria-label="فیلتر فروشگاه مشخص"');
    // Every filter participates in "is the list narrowed?" and in the reset.
    expect(SECTION).toContain('sourceFilter !== "all"');
    expect(SECTION).toContain("storeFilter !== ALL_STORES");
    expect(SECTION).toContain('setSourceFilter("all")');
    expect(SECTION).toContain("setStoreFilter(ALL_STORES)");
  });

  it("asks only for the flagged duplicate SKUs, and reviews one row on demand", () => {
    // §C scopes the flags to the active branch — the server resolves it.
    expect(SECTION).toContain("/api/products/duplicates?summary=1");
    expect(SECTION).toContain("normaliseSku(item.sku)");
    expect(SECTION).toContain("ProductDuplicatePanel");
    // A flagged row with no mapping gets the review, never a publication.
    expect(SECTION).toContain("duplicate ?");
    expect(SECTION).toContain('onOpen("publish")');
  });

  it("keeps the verbose facts in the details drawer rather than on every row", () => {
    for (const marker of ["ProductDetailsPanel", "جزئیات", "بارکد", "قیمت خرید", "وضعیت انتشار"]) {
      expect(SECTION, `has ${marker}`).toContain(marker);
    }
  });
});

describe("the section stays industry-agnostic", () => {
  it("addresses only the apiBase it was handed", () => {
    expect(SECTION).toContain("apiBase: string;");
    expect(SECTION).toContain("`${apiBase}/items`");
    for (const industryPath of ["/api/cosmetics", "/api/accessories", "/api/wholesale", "/api/tools-fittings", "/api/haberdashery", "/api/fashion"]) {
      expect(SECTION, `must not hard-code ${industryPath}`).not.toContain(industryPath);
    }
  });
});
