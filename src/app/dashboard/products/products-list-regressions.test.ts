import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The wiring invariants of «لیست محصولات» — the seams the pure unit suite
 * (`src/lib/product-list.test.ts`) cannot see. The repo's vitest runs in Node
 * with no jsdom and no `@testing-library` (see accounting-nav-rtl.test.ts),
 * so the interactions are pinned the way product-add-regressions.test.ts and
 * team-manager.test.ts pin theirs: against the section's source, which is the
 * same file the route renders. Every assertion here names a behaviour the
 * redesign was asked to keep or add — search, status filtering, KPI counts,
 * the numbered pager, and the stock/price write path.
 */

const here = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const SECTION = here("./products-list-section.tsx");

const EDIT_PANEL = readFileSync("src/app/dashboard/products/product-edit-panel.tsx", "utf8");
const PAGE = here("../../(app)/accounting/products/page.tsx");

describe("the products list keeps the shared-chrome contract", () => {
  it("renders the V19 catalogue cockpit from the shared counters and status filters", () => {
    for (const marker of ["CatalogMetric", "ProductKpiStripSkeleton", "productKpis(items)", "styles.bar"]) {
      expect(SECTION, `renders ${marker}`).toContain(marker);
    }
    // The four KPIs the board promises, fed by the shared counters.
    for (const label of ['label="کل محصولات"', 'label="موجود"', 'label="ناموجود"', 'label="غیر قابل فروش"']) {
      expect(SECTION).toContain(label);
    }
    // The approved design-system icons, not new glyph choices.
    for (const icon of ["PackageIcon", "CircleCheckIcon", "CircleXIcon", "BanIcon"]) {
      expect(SECTION).toContain(icon);
    }
    // Each tile is also its status filter.
    for (const filter of ['setStatusFilter("all")', 'setStatusFilter(statusFilter === "in_stock"', 'setStatusFilter(statusFilter === "out_of_stock"', 'setStatusFilter(statusFilter === "non_sellable"']) {
      expect(SECTION).toContain(filter);
    }
  });

  it("keeps the table on the shared DataTable primitives, now four compact columns", () => {
    expect(SECTION).toContain('from "@/app/dashboard/data-table"');
    expect(SECTION).toContain("<DataTable caption=");
    // Issue #1207 §B: the eleven-column RTL table became four readable ones —
    // product, one primary stock/price state, source/store chips, actions.
    expect(SECTION).toContain('<SortHeader label="محصول"');
    expect(SECTION).toContain('<SortHeader label="موجودی و قیمت"');
    expect(SECTION).toContain('<SortHeader label="وضعیت و اتصال"');
    expect(SECTION).toContain('<SortHeader label="آخرین تغییر"');
    expect(SECTION).toContain("StatusBadge");
    expect(SECTION).toContain("productStatus(item)");
    // The panel row still spans the whole table, whatever the column count is.
    expect(SECTION).toMatch(/Td colSpan=\{PRODUCT_COLUMNS\}/);
    expect(SECTION).toMatch(/const PRODUCT_COLUMNS = 4/);
    // Mobile is the same markup: the shared table turns itself into cards.
    expect(SECTION).not.toContain("min-w-[52rem]");
  });

  it("keeps the page header user-facing (no architecture phrasing)", () => {
    expect(PAGE).toContain('title="محصولات"');
    expect(PAGE).toContain("نمایش و مدیریت محصولات، موجودی، قیمت و اطلاعات فروش.");
    expect(PAGE).toContain("KnowledgeHelpButton");
    expect(PAGE).not.toContain("همان برد کالای صنف");
    expect(PAGE).toContain("<PageShell>");
    expect(PAGE).toContain("<PageHeader");
    // The empty state promises «افزودن محصول»; the page must actually offer it.
    expect(PAGE).toContain("افزودن محصول");
    expect(PAGE).toContain('accountingProductsHref("new")');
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
    expect(SECTION).toContain('value: "all", label: "همه وضعیت‌ها"');
    expect(SECTION).toContain('value: "in_stock", label: "موجود"');
    expect(SECTION).toContain('value: "out_of_stock", label: "ناموجود"');
    expect(SECTION).toContain('value: "non_sellable", label: "غیر قابل فروش"');
    expect(SECTION).toContain('<FilterChipRow label="فیلتر وضعیت محصول"');
    expect(SECTION).toContain("statusCounts[option.value]");
  });

  it("sorts through the pure helper and exposes aria-sort on the header", () => {
    expect(SECTION).toContain("sortProducts(filtered, sort.key, sort.direction)");
    expect(SECTION).toContain("nextSortState(current, key)");
    expect(SECTION).toContain('aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}');
  });

  it("combines search and status over the already-loaded list", () => {
    // The AND the reference asks for: «Gliss» + «موجود» = only in-stock Gliss.
    expect(SECTION).toContain("(!needle || variantMatchesNeedle(needles, needle)) &&");
    expect(SECTION).toContain("variantMatchesStatusFilter(item, statusFilter)");
    expect(SECTION).toMatch(/\$\{apiBase\}\/items`/);
  });

  it("returns the pager to the first page when the list narrows", () => {
    expect(SECTION).toContain(
      "useEffect(() => setPage(0), [deferredSearch, statusFilter, wooFilter, sourceFilter, storeFilter, pageSize, sort]);",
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
    expect(SECTION).toContain('label="تعداد ورودی"');
    expect(SECTION).toContain("بهای تمام‌شده هر واحد (${money.unitLabel})");
    expect(SECTION).toContain("قیمت فروش هر واحد (${money.unitLabel})");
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

  it("keeps the expanded-row affordances and the busy state", () => {
    // One expandable area per row at a time: details, the store review, the
    // duplicate review, and the stock/price and content editors it opens.
    for (const kind of ['"store"', '"details"', '"stock"', '"content"', '"duplicate"']) {
      expect(SECTION, `has a ${kind} panel`).toContain(kind);
    }
    expect(SECTION).toContain('aria-expanded={panel === "details"}');
    expect(SECTION).toContain("aria-controls={`stock-panel-${item.id}`}");
    expect(SECTION).toContain("aria-controls={`duplicate-panel-${item.id}`}");
    expect(SECTION).toContain("در حال ذخیره…");
    // The panel keeps its measured-width shell — narrow screens stay usable.
    expect(SECTION).toContain('closest("div.overflow-x-auto")');
    expect(SECTION).toContain("ResizeObserver");
  });
});

describe("the empty, filtered and failed states", () => {
  it("keeps the three recovery texts on the shared EmptyState", () => {
    expect(SECTION).toContain("<EmptyState>");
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
    expect(SECTION).toContain('wooLinksState === "unavailable"');
    expect(SECTION).toContain("forbidden");
    // §B: a stale badge must be refreshable without a full page reload.
    expect(SECTION).toContain("تازه‌سازی وضعیت ارسال");
    expect(SECTION).toContain("void loadWooLinks()");
  });
});

describe("issue #1207 — the compact row keeps its three store states apart", () => {
  it("derives the row's store action instead of hard-coding one label", () => {
    expect(SECTION).toContain("ProductStoreActionButton");
    expect(SECTION).toContain("productRowAction({ links: wooLinks, duplicate })");
    // The old universal control is gone from the screen.
    expect(SECTION).not.toContain("انتشار / پیوند فروشگاه");
  });

  it("offers the four-part Woo/duplicate filter over the already-loaded list", () => {
    expect(SECTION).toContain("PRODUCT_WOO_FILTERS");
    expect(SECTION).toContain("matchesWooFilter(linkStateByLocalId.get(item.id) ?? \"unlinked\", isDuplicate(item), wooFilter)");
    expect(SECTION).toContain('aria-label="فیلتر پیوند فروشگاه و تکراری"');
  });

  it("offers «ویرایش» in the row's details area, through the same meta write path", () => {
    expect(SECTION).toContain('type ProductPanelKind = "store" | "details" | "edit" | "stock" | "content" | "duplicate"');
    expect(SECTION).toContain('onOpenPanel("edit")');
    expect(SECTION).toContain("aria-controls={`edit-panel-${item.id}`}");
    expect(SECTION).toContain('panel === "edit"');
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
    expect(SECTION).toContain('status === "family" ? "بدون موجودی مستقل"');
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
    expect(SECTION).toContain("setSourceFilter(\"all\")");
    expect(SECTION).toContain("setStoreFilter(ALL_STORES)");
  });

  it("asks only for the flagged duplicate SKUs, and reviews one row on demand", () => {
    // §C scopes the flags to the active branch — the server resolves it.
    expect(SECTION).toContain("/api/products/duplicates?summary=1");
    expect(SECTION).toContain("normaliseSku(item.sku)");
    expect(SECTION).toContain("ProductDuplicatePanel");
    // A flagged row with no mapping gets the review, never a publication.
    expect(SECTION).toContain('panel === "duplicate"');
  });

  it("keeps the verbose facts in the details area rather than on every row", () => {
    for (const marker of ["ProductDetailsPanel", "جزئیات", "بارکد", "قیمت خرید", "وضعیت انتشار"]) {
      expect(SECTION, `has ${marker}`).toContain(marker);
    }
  });
});

describe("the section stays industry-agnostic", () => {
  it("addresses only the apiBase it was handed", () => {
    expect(SECTION).toContain("ProductsListSection({ apiBase, canEditStock, canEditMeta, canManageStore }");
    expect(SECTION).toContain("apiBase: string;");
    for (const industryPath of ["/api/cosmetics", "/api/accessories", "/api/wholesale", "/api/tools-fittings", "/api/haberdashery", "/api/fashion"]) {
      expect(SECTION, `must not hard-code ${industryPath}`).not.toContain(industryPath);
    }
  });
});
