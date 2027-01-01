// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { PUBLICATION_RULE_COPY, type ShopProductRow } from "@/lib/torob/publication";
import type { TorobClickPageData, TorobClickRow, TorobPeriodSummary, TorobPriceReportResponse } from "@/lib/torob/workspace";
import { TorobWorkspace } from "./torob-workspace";

vi.mock("@/app/dashboard/ui", async (original) => ({
  ...(await original<typeof import("@/app/dashboard/ui")>()),
  api: vi.fn(),
}));

const hoisted = vi.hoisted(() => ({
  analytics: {} as Record<string, unknown>,
  refreshPeriod: vi.fn(),
  refreshPriceReports: vi.fn(),
  state: {
    products: [] as ShopProductRow[],
    publication: null as unknown,
    status: null as unknown,
    webhook: null as unknown,
    priceReports: null as TorobPriceReportResponse | null,
    searchCalls: [] as string[],
  },
}));

vi.mock("./use-torob-analytics", () => ({
  useTorobAnalytics: () => ({
    ...hoisted.analytics,
    refreshPeriod: hoisted.refreshPeriod,
    refreshPriceReports: hoisted.refreshPriceReports,
  }),
}));

const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, data, aborted: false }) as never;

function clickRow(productId: string, clickedAt: string, newSession = false): TorobClickRow {
  return {
    productId,
    clickedAt,
    newSession,
    clickType: "normal",
    clickPriceRial: 1200,
    productPriceRial: 500000,
    buyboxClickPriceRial: 0,
  };
}

function dayPage(clicks: number, rows: TorobClickRow[] = []): TorobClickPageData {
  return {
    kind: "clicks",
    page: 1,
    pageSize: 500,
    count: clicks,
    hasNext: false,
    results: rows,
    pageTotals: {
      clicks,
      newSessions: rows.filter((row) => row.newSession).length,
      clickCostRial: clicks * 1200,
      buyboxCostRial: 0,
      topProducts: [],
    },
  };
}

function periodSummary(overrides: Partial<TorobPeriodSummary> = {}): TorobPeriodSummary {
  const dates = ["2027-01-01", "2026-12-31", "2026-12-30", "2026-12-29", "2026-12-28", "2026-12-27", "2026-12-26"];
  const rows = [clickRow("p1", "2027-01-01T08:00:00.000Z", true), clickRow("p1", "2026-12-31T08:00:00.000Z"), clickRow("p1", "2026-12-30T08:00:00.000Z")];
  const days = dates.map((date, index) => ({
    date,
    state: "available" as const,
    response: {
      state: "available" as const,
      checkedAt: "2027-01-01T10:00:00.000Z",
      date,
      delayHours: 6,
      data: dayPage(index === 0 ? 3 : index === 1 ? 2 : 0, index === 0 ? rows : []),
    },
  }));
  return {
    period: 7,
    endDate: "2027-01-01",
    startDate: "2026-12-26",
    state: "available",
    days,
    availableDays: 7,
    staleDays: 0,
    unknownDays: 0,
    unavailableDays: 0,
    errorDays: 0,
    complete: true,
    truncatedDays: 0,
    totals: { clicks: 5, newSessions: 1, clickCostRial: 6000, buyboxCostRial: 0 },
    topProducts: [{ productId: "p1", clicks: 3 }],
    rows,
    checkedAt: "2027-01-01T10:00:00.000Z",
    ...overrides,
  };
}

const defaultProducts: ShopProductRow[] = [
  {
    id: "p1",
    name: "Alpha",
    priceToman: 120000,
    priceRial: "1200000",
    categoryName: "دسته",
    imageUrl: null,
    active: true,
    decision: null,
    state: "published",
    skipReason: null,
    reasonCopy: null,
    torobStatus: "page_not_available",
    torobPages: 1,
  },
  {
    id: "p2",
    name: "Beta",
    priceToman: null,
    priceRial: "0",
    categoryName: null,
    imageUrl: null,
    active: false,
    decision: null,
    state: "blocked",
    skipReason: "not_sellable",
    reasonCopy: "این محصول منتشر نشده یا از فروش خارج شده است.",
    torobStatus: null,
    torobPages: 0,
  },
  {
    id: "p3",
    name: "Gamma",
    priceToman: 90000,
    priceRial: "900000",
    categoryName: "دسته",
    imageUrl: null,
    active: true,
    decision: "include",
    state: "unselected",
    skipReason: null,
    reasonCopy: null,
    torobStatus: null,
    torobPages: 0,
  },
];

const priceReports: TorobPriceReportResponse = {
  state: "available",
  checkedAt: "2027-01-01T10:00:00.000Z",
  data: {
    kind: "price-reports",
    page: 1,
    pageSize: 500,
    count: 1,
    hasNext: false,
    unansweredCount: 1,
    results: [
      {
        reportId: 9,
        productId: "p3",
        productName: "Gamma",
        reportType: "price",
        status: "received",
        isOpen: true,
        reportCount: 2,
        firstReportedAt: "2026-12-31T10:00:00.000Z",
        reportedAt: "2027-01-01T09:00:00.000Z",
        priceAtReportTimeRial: 900000,
        currentPriceRial: 950000,
      },
    ],
  },
};

const statusPayload = {
  shop: {
    id: "shop-1",
    domain: "shop.example",
    kind: "woocommerce",
    authorizationState: "authorized",
    authMode: "partner",
    enabled: true,
  },
  observation: {
    shopStatus: "active",
    observedAt: "2027-01-01T09:00:00.000Z",
    error: null,
    summary: {
      calculatedAt: "2027-01-01T08:00:00.000Z",
      total: 12,
      available: 9,
      notAvailable: 1,
      notAccessible: 1,
      notActive: 1,
      deleted: 0,
      notAccessibleErrors: [],
    },
  },
  states: { total: 10, withProblem: 3, byStatus: [] },
  latestRun: { outcome: "observed", shopStatus: "active", productsSeen: 10, productsWithProblem: 3, truncated: false, error: null, finishedAt: "2027-01-01T09:00:00.000Z" },
  webhook: { sent: true, pending: 1, dead: 0 },
  capabilities: { feed: true, sent: true, listing: true },
  problems: [],
};

const webhookPayload = {
  counts: { pending: 1, sent: 2, dead: 0 },
  oldestPendingAt: null,
  dead: [],
  batches: [],
};

function publicationFor(products: ShopProductRow[]) {
  return {
    shop: {
      id: "shop-1",
      businessId: "biz-1",
      kind: "woocommerce" as const,
      domain: "shop.example",
      authorizationState: "authorized" as const,
      enabled: true,
      publicationRule: "all" as const,
      includeOutOfStock: false,
    },
    counts: { total: products.length, published: 1, excluded: 0, unselected: 1, blocked: 0 },
    page: { page: 1, pageSize: 20, totalPages: 1, matching: products.length },
    products,
    ruleCopy: PUBLICATION_RULE_COPY,
    capabilities: { feed: true, sent: true, listing: true },
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/growth/torob/shop-1");
  hoisted.state.products = defaultProducts.map((product) => ({ ...product }));
  hoisted.state.priceReports = priceReports;
  hoisted.analytics = {
    periodSummary: periodSummary(),
    periodLoading: false,
    periodDenied: false,
    periodRequestError: null,
    dayProgress: null,
    priceReports,
    priceReportsLoading: false,
    priceReportsDenied: false,
    priceReportsRequestError: null,
  };
  vi.mocked(api).mockImplementation(async (url, options) => {
    const value = String(url);
    if (value.includes("/publication?")) {
      const params = new URL(value, "http://localhost").searchParams;
      const search = (params.get("search") ?? "").trim().toLowerCase();
      hoisted.state.searchCalls.push(value);
      const products = hoisted.state.products.filter((product) =>
        !search || product.name.toLowerCase().includes(search) || product.id.toLowerCase().includes(search),
      );
      const body = publicationFor(products);
      body.page.matching = products.length;
      return ok(body);
    }
    if (value.endsWith("/status")) {
      return ok(options?.method === "POST" ? statusPayload : hoisted.state.status ?? statusPayload);
    }
    if (value.endsWith("/webhook")) return ok(webhookPayload);
    if (value.endsWith("/repair") || value.endsWith("/feed") || value.endsWith("/publication") || value.endsWith("/pages")) {
      return ok({ status: "built", builtAt: "2027-01-01T10:00:00.000Z", blocked: null, summary: { total: 2, pageCount: 1, inStock: 2, outOfStock: 0, skippedTotal: 0, skippedByReason: [] }, page: null, skipped: [] });
    }
    return ok({});
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TorobWorkspace overview", () => {
  it("shows verified click and Torob numbers while keeping unverified rating and balance explicitly unknown", async () => {
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    expect(await screen.findByText("روند کلیک‌ها")).toBeTruthy();
    expect(screen.getByText("امتیاز فروشگاه")).toBeTruthy();
    expect(screen.getByText("موجودی حساب")).toBeTruthy();
    expect(screen.getAllByText("نامشخص").length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(/۱۲ محصول در ترب/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "وضعیت در ترب" })).toBeTruthy();
  });
});

describe("TorobWorkspace products", () => {
  it("searches, filters evidence, and keeps filtered-empty distinct from empty catalogue and search-empty", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "محصولات ترب" }));
    await screen.findByText("Alpha");

    expect(screen.getByText("فقط خواندنی")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "انتشار در ترب" })).toBeNull();
    expect(screen.queryByRole("button", { name: "کنار گذاشتن" })).toBeNull();

    const filter = screen.getByLabelText("فیلتر شواهد") as HTMLSelectElement;
    await user.selectOptions(filter, "reported");
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("Gamma")).toBeNull();

    await user.selectOptions(filter, "price_report");
    expect(screen.getByText("Gamma")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();

    await user.selectOptions(filter, "no_evidence");
    expect(screen.getByText("Beta")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();

    await user.selectOptions(filter, "all");
    await user.type(screen.getByLabelText("جست‌وجوی نام یا شناسهٔ محصول"), "zzz");
    expect(await screen.findByText("محصولی با این جست‌وجو پیدا نشد")).toBeTruthy();
    expect(screen.queryByText("این فروشگاه هنوز محصولی ندارد")).toBeNull();
    expect(hoisted.state.searchCalls.some((url) => url.includes("search=zzz"))).toBe(true);

    await user.click(screen.getAllByRole("button", { name: "پاک کردن جست‌وجو" })[0]);
    await screen.findAllByText("Alpha");
    expect(hoisted.state.searchCalls.some((url) => url.includes("search=zzz") && url.includes("page=1"))).toBe(true);
  });

  it("distinguishes an empty catalogue from a filter that matches nothing", async () => {
    const user = userEvent.setup();
    hoisted.state.products = [{ ...defaultProducts[1], id: "p2" }];
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "محصولات ترب" }));
    await screen.findByText("Beta");
    await user.selectOptions(screen.getByLabelText("فیلتر شواهد"), "reported");
    expect(screen.getByText("با این فیلتر شواهدی پیدا نشد")).toBeTruthy();
    expect(screen.queryByText("این فروشگاه هنوز محصولی ندارد")).toBeNull();
    cleanup();
    window.history.replaceState(null, "", "/growth/torob/shop-1");

    hoisted.state.products = [];
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "محصولات ترب" }));
    expect(await screen.findByText("این فروشگاه هنوز محصولی ندارد")).toBeTruthy();
  });

  it("keeps product mutations available only to a configurator and preserves the publication write contract", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "محصولات ترب" }));
    await screen.findByText("Alpha");
    expect(screen.queryByText("فقط خواندنی")).toBeNull();
    const writeButtons = screen.getAllByRole("button", { name: "کنار گذاشتن" });
    expect(writeButtons.length).toBeGreaterThan(0);
    await user.click(writeButtons[0]);
    await waitFor(() => expect(vi.mocked(api).mock.calls.some(([url, init]) =>
      url === "/api/growth/torob/shops/shop-1/publication" && init?.method === "POST" &&
      JSON.stringify(JSON.parse(String(init.body))) === JSON.stringify({ productId: "p1", decision: "exclude" }))).toBe(true));
  });
});

describe("TorobWorkspace keyboard navigation", () => {
  it("moves tab selection with RTL arrow keys and keeps the websites link outside the tablist", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");

    const tablist = screen.getByRole("tablist", { name: "بخش‌های کارگاه فروشگاه ترب" });
    expect(within(tablist).queryByRole("link")).toBeNull();
    expect(screen.getByRole("link", { name: "وب‌سایت‌ها و اتصال" })).toBeTruthy();

    screen.getByRole("tab", { name: "نمای کلی" }).focus();
    await user.keyboard("{ArrowLeft}");
    const productsTab = screen.getByRole("tab", { name: "محصولات ترب" });
    await waitFor(() => expect(productsTab.getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(productsTab));

    await user.keyboard("{ArrowRight}");
    const overviewTab = screen.getByRole("tab", { name: "نمای کلی" });
    await waitFor(() => expect(overviewTab.getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(overviewTab));
  });

  it("scrolls a deep-linked active tab into view on a narrow strip", async () => {
    const scrollIntoView = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView as typeof HTMLElement.prototype.scrollIntoView;
    window.history.replaceState(null, "", "/growth/torob/shop-1?tab=capabilities");
    try {
      render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
      const active = document.getElementById("torob-tab-capabilities");
      await waitFor(() => expect(active?.getAttribute("aria-selected")).toBe("true"));
      await waitFor(() => expect(scrollIntoView.mock.instances).toContain(active));
      expect(scrollIntoView).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
    } finally {
      if (original) HTMLElement.prototype.scrollIntoView = original;
      else delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe("TorobWorkspace product evidence detail", () => {
  it("opens from overview, states unavailable offer position, shows price reports and returns focus after switching tabs", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    const dialog = await screen.findByRole("dialog");
    const body = dialog.querySelector(".v18-slideover-body");
    expect(body?.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(body);
    expect(within(dialog).getByText("شواهد محصول")).toBeTruthy();
    expect(within(dialog).getByText("جایگاه مشاهده‌شده: نامشخص")).toBeTruthy();
    expect(within(dialog).getAllByText(/پیشنهادهای رقیب/).length).toBeGreaterThan(0);
    expect(within(dialog).queryByText(/رتبهٔ ۱/)).toBeNull();
    expect(within(dialog).getByRole("heading", { level: 2, name: "Alpha" })).toBeTruthy();
    expect(within(dialog).getByText("۳ کلیک")).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const heading = screen.getByRole("heading", { level: 2, name: "محصولات ترب" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("shows an open price report with its status, source fields and timestamps for a report-backed product", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "محصولات ترب" }));
    await screen.findByText("Gamma");
    const gammaRow = screen.getByText("Gamma").closest("tr")!;
    await user.click(within(gammaRow).getByRole("button", { name: "جزئیات" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/گزارش‌های قیمت باز/)).toBeTruthy();
    expect(within(dialog).getByText("دریافت‌شده")).toBeTruthy();
    expect(within(dialog).getByText(/۹۵۰٬۰۰۰|۹۵۰,۰۰۰/)).toBeTruthy();
    expect(within(dialog).getByText("جایگاه مشاهده‌شده: نامشخص")).toBeTruthy();
  });
});

describe("TorobWorkspace clicks, capabilities and insights", () => {
  it("renders unknown clicks without zeros, and distinguishes a loaded zero from missing data", async () => {
    const user = userEvent.setup();
    const dates = periodSummary().days.map((day) => day.date);
    const unknownDays = dates.map((date) => ({
      date,
      state: "unknown" as const,
      response: { state: "unknown" as const, checkedAt: "2027-01-01T10:00:00.000Z", date, data: null, error: "not_ready" },
    }));
    hoisted.analytics.periodSummary = periodSummary({
      state: "unknown",
      days: unknownDays,
      availableDays: 0,
      unknownDays: 7,
      complete: false,
      totals: null,
      topProducts: [],
      rows: [],
      errorCode: "not_ready",
    });
    const view = render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "آمار کلیک‌ها" }));
    expect(await screen.findByText("دادهٔ کلیک هنوز معلوم نیست")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("در این بازه کلیکی ثبت نشده است")).toBeNull();
    expect(screen.getByText("جدول کلیک‌ها در دسترس نیست")).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/growth/torob/shop-1");

    hoisted.analytics.periodSummary = periodSummary({
      totals: { clicks: 0, newSessions: 0, clickCostRial: 0, buyboxCostRial: 0 },
      topProducts: [],
      rows: [],
      days: periodSummary().days.map((day) => ({
        ...day,
        response: day.response ? { ...day.response, data: dayPage(0, []) } : null,
      })),
    });
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "آمار کلیک‌ها" }));
    expect((await screen.findAllByText("در این بازه کلیکی ثبت نشده است")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("۰").length).toBeGreaterThanOrEqual(1);
    view.unmount();
  });

  it("shows unsupported capabilities as explained cards and opens the filtered product sample from a review card", async () => {
    const user = userEvent.setup();
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "بررسی و امکانات" }));
    expect(screen.getByText("تعهد اصالت محصولات")).toBeTruthy();
    expect(screen.getByText("صف ادغام محصولات")).toBeTruthy();
    expect(screen.getByText("سفارش‌ها")).toBeTruthy();
    expect(screen.getAllByText("پشتیبانی داده تأیید نشده").length).toBeGreaterThanOrEqual(10);
    const authenticity = screen.getByText("تعهد اصالت محصولات").closest("article")!;
    expect(within(authenticity).queryByRole("button")).toBeNull();
    expect(within(authenticity).getByText("بدون منبع تأییدشده")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "دیدن نمونهٔ بررسی" }));
    await screen.findByText("Alpha");
    expect((screen.getByLabelText("فیلتر شواهد") as HTMLSelectElement).value).toBe("reported");
    expect(screen.queryByText("Beta")).toBeNull();
  });

  it("presents read-only insights with sources, check times, unavailable evidence and no chat or mutation controls", async () => {
    const user = userEvent.setup();
    const before = vi.mocked(api).mock.calls.length;
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "بینش‌ها" }));
    expect(await screen.findByText("یافته‌های تأییدشده")).toBeTruthy();
    expect(screen.getByText(/۵ کلیک در ۷ روز/)).toBeTruthy();
    expect(screen.getAllByText(/گزارش کلیک‌های ترب/).length).toBeGreaterThan(0);
    expect(screen.getByText(/گزارش قیمت‌های ترب/)).toBeTruthy();
    expect(screen.getByText(/وضعیت فروشگاه در ترب/)).toBeTruthy();
    expect(screen.getByText("فرضیه‌ها")).toBeTruthy();
    expect(screen.getAllByText(/جایگاه مشاهده‌شده و پیشنهادهای رقیب/).length).toBeGreaterThan(0);
    expect(screen.getByText(/امتیاز فروشگاه و موجودی حساب/)).toBeTruthy();
    expect(screen.getAllByText(/مدل بیرونی/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /ارسال|پاسخ|اجرا|ذخیره/ })).toBeNull();
    const postCalls = vi.mocked(api).mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
    expect(postCalls).toHaveLength(0);
    expect(vi.mocked(api).mock.calls.length).toBeGreaterThanOrEqual(before);

    await user.click(screen.getByRole("button", { name: "مشاهدهٔ گزارش کلیک‌ها" }));
    expect(await screen.findByText("پوشش روزانه")).toBeTruthy();
  });

  it("fails closed for insights when permission is denied", async () => {
    const user = userEvent.setup();
    hoisted.analytics.periodDenied = true;
    hoisted.analytics.priceReportsDenied = true;
    hoisted.analytics.periodSummary = null;
    render(<TorobWorkspace shopId="shop-1" canConfigure={false} />);
    await screen.findByText("روند کلیک‌ها");
    await user.click(screen.getByRole("tab", { name: "بینش‌ها" }));
    expect(await screen.findByText("دسترسی مشاهدهٔ بینش‌ها ندارید")).toBeTruthy();
    expect(screen.queryByText("یافته‌های تأییدشده")).toBeNull();
  });
});
