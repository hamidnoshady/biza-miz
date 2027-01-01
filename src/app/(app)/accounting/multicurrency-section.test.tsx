// @vitest-environment jsdom

/**
 * Issue #1507 (G1/G2/G3/G8) — the «ارز و تسعیر» screen contract:
 *
 * - G1: a viewer (`ledger.view` only) sees read-only history/previews and no
 *   post/void/reverse/toggle or export controls; the export buttons follow
 *   `reports.export`.
 * - G2/G3: reports render every returned column, totals, per-kind title and
 *   definition, API-backed filters only, active-filter summary, stale-response
 *   cancellation and canonical drill-down links; the export request carries
 *   exactly the filters the report was loaded with.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MulticurrencySection } from "./multicurrency-section";
import type { AccountRow } from "./accounting-manager";
import type { MulticurrencyCapabilities } from "./multicurrency-capabilities";

beforeEach(() => {
  window.history.replaceState(null, "", "/accounting?section=multicurrency");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ACCOUNT: AccountRow = {
  id: "11111111-1111-4111-8111-111111111111",
  code: "1101",
  name: "صندوق دلار",
  type: "asset",
  parent_code: null,
  is_postable: true,
};

const CATALOGUE = {
  currencies: [
    { code: "USD", name: "دلار امریکا", symbol: "$", precision: 2, isActive: true },
    { code: "JPY", name: "ین ژاپن", symbol: "¥", precision: 0, isActive: true },
  ],
  config: {
    baseCurrencyCode: "IRR",
    baseCurrency: { code: "IRR", name: "ریال", symbol: null, precision: 0, isActive: true },
    transactionCurrencies: [
      { code: "USD", name: "دلار امریکا", symbol: "$", precision: 2, isActive: true, allowed: true },
      { code: "JPY", name: "ین ژاپن", symbol: "¥", precision: 0, isActive: true, allowed: false },
    ],
  },
};

const TRIAL_BALANCE = {
  baseCurrencyCode: "IRR",
  dateFrom: "2026-03-01",
  dateTo: "2026-03-31",
  rows: [
    {
      accountId: ACCOUNT.id,
      code: "1101",
      name: "صندوق دلار",
      type: "asset",
      currencyCode: "USD",
      foreignDebit: "1250",
      foreignCredit: "0",
      foreignBalance: "1250",
      baseDebit: "7500000",
      baseCredit: "0",
      baseBalance: "7500000",
    },
  ],
  totals: [
    { currencyCode: "USD", foreignDebit: "1250", foreignCredit: "0", baseDebit: "7500000", baseCredit: "0" },
  ],
  baseTotals: { baseDebit: "7500000", baseCredit: "0" },
};

const PARTY_BALANCES = {
  baseCurrencyCode: "IRR",
  direction: "both",
  balances: [
    {
      partyId: "44444444-4444-4444-8444-444444444444",
      partyName: "مشتری نمونه",
      partyCode: "C-1",
      direction: "receivable",
      currencyCode: "USD",
      foreignOpen: "1000",
      baseBooked: "6000000",
      currentRate: "650000",
      baseRestated: "6500000",
      unrealizedDifference: "500000",
    },
  ],
  totals: [{ currencyCode: "USD", foreignOpen: "1000", baseBooked: "6000000" }],
};

function capabilities(overrides: Partial<MulticurrencyCapabilities> = {}): MulticurrencyCapabilities {
  return { view: true, post: false, manageSettings: false, exportReports: false, ...overrides };
}

type FetchCall = { url: string; init?: RequestInit };

function renderSection(
  caps: MulticurrencyCapabilities,
  respond: (url: string, init?: RequestInit) => unknown | Promise<unknown>,
) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "/api/currencies") return Response.json(CATALOGUE);
    if (url.startsWith("/api/currencies/rates")) return Response.json({ rates: [] });
    const payload = await respond(url, init);
    return payload instanceof Response ? payload : Response.json(payload);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <MulticurrencySection
      accounts={[ACCOUNT]}
      busy={false}
      run={async () => true}
      capabilities={caps}
    />,
  );
  return { calls, fetchMock };
}

async function openTab(name: string) {
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
    fireEvent.click(screen.getByRole("tab", { name }));
  });
}

describe("MulticurrencySection view-only gating", () => {
  it("hides settings toggles and rate posting for a viewer with neither ledger.post nor settings.manage", async () => {
    renderSection(capabilities(), () => ({}));
    expect(await screen.findByText("ارز پایه")).toBeTruthy();
    expect(screen.getByText("دسترسی فقط مشاهده")).toBeTruthy();
    expect(screen.getByText(/شما فقط اجازهٔ مشاهدهٔ ارزها و نرخ‌ها را دارید/)).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "فعال بودن USD" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ثبت نرخ" })).toBeNull();
    expect(screen.queryByLabelText("نرخ جدید")).toBeNull();
  });

  it("keeps previews and history but removes post/void/reverse controls and report export", async () => {
    renderSection(capabilities(), () => ({}));
    await screen.findByText("ارز پایه");

    await openTab("سند ارزی");
    expect(await screen.findByText(/ثبت سند ارزی و برگشت سند برای شما مجاز نیست/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ثبت سند ارزی" })).toBeNull();
    expect(screen.queryByRole("button", { name: "افزودن سطر" })).toBeNull();
    // The preview area stays available to a viewer.
    expect(
      await screen.findByText(/نرخ فعالی ثبت نشده است|ارز، نرخ و سطرها را کامل کنید/),
    ).toBeTruthy();

    await openTab("تسویه ارزی");
    expect(await screen.findByText(/ثبت تسویه و برگشت آن برای شما مجاز نیست/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ثبت تسویه" })).toBeNull();
    expect(screen.getByText(/طرف حساب و ارز را انتخاب کنید تا اقلام باز بیاید/)).toBeTruthy();

    await openTab("تجدید ارزیابی");
    expect(await screen.findByText(/ثبت تجدید ارزیابی برای شما مجاز نیست/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ثبت تجدید ارزیابی" })).toBeNull();

    await openTab("گزارش‌های ارزی");
    expect(await screen.findByText("خروجی گزارش برای شما مجاز نیست.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "خروجی CSV" })).toBeNull();
  });
});

describe("MulticurrencySection reports", () => {
  it("renders all trial-balance columns, totals, drill-down link and active filter summary", async () => {
    const { calls } = renderSection(capabilities({ post: true, manageSettings: true, exportReports: true }), (url) =>
      url.startsWith("/api/ledger/multicurrency/reports") ? TRIAL_BALANCE : {},
    );
    await screen.findByText("ارز پایه");
    await openTab("گزارش‌های ارزی");

    expect(await screen.findByRole("heading", { level: 3, name: "تراز آزمایشی ارزی" })).toBeTruthy();
    expect(screen.getByText("گردش و ماندهٔ ارزی و معادل پایهٔ هر حساب، به تفکیک ارز.")).toBeTruthy();
    expect(
      screen.getAllByText("ارقام پایه بر پایهٔ نرخ ثبت‌شدهٔ همان سند است؛ نرخ روز در این گزارش اعمال نمی‌شود.")
        .length,
    ).toBeGreaterThan(0);

    const reportHeaders = [
      "کد",
      "حساب",
      "ارز",
      "بدهکار ارزی",
      "بستانکار ارزی",
      "مانده ارزی",
      "بدهکار پایه (تومان)",
      "بستانکار پایه (تومان)",
      "مانده پایه (تومان)",
    ];
    for (const header of reportHeaders) {
      expect(screen.getAllByRole("columnheader", { name: header }).length).toBeGreaterThan(0);
    }

    // The phone card layout must retain every localized column label and value,
    // including the three base-currency columns that used to be clipped.
    const reportTable = screen.getByRole("table", { name: "تراز آزمایشی ارزی" });
    const accountRow = within(reportTable).getAllByRole("row")[1];
    const accountCells = within(accountRow).getAllByRole("cell");
    expect(accountCells).toHaveLength(reportHeaders.length);
    expect(accountCells.map((cell) => cell.getAttribute("data-label"))).toEqual(reportHeaders);
    expect(accountCells.slice(6).every((cell) => cell.textContent?.trim())).toBe(true);

    const reportCalls = calls.filter((call) => call.url.startsWith("/api/ledger/multicurrency/reports"));
    expect(reportCalls).toHaveLength(1);
    expect(reportCalls[0].url).toBe("/api/ledger/multicurrency/reports?kind=trial_balance");

    // Account drill-down uses the canonical journal-entries destination.
    const accountLink = screen.getByRole("link", { name: "صندوق دلار" }) as HTMLAnchorElement;
    expect(accountLink.getAttribute("href")).toBe(`/accounting/entries?account=${ACCOUNT.id}`);

    // Persian precision on foreign amounts and Persian digits on base values.
    expect(screen.getAllByText("۱۲٫۵۰ USD").length).toBeGreaterThan(0);
    expect(screen.getAllByText("جمع پایه (همهٔ ارزها)").length).toBeGreaterThan(0);
    expect(screen.getByText(/فیلتر فعال/).textContent).toContain("همهٔ دوره‌ها");
    expect(screen.getByRole("button", { name: "خروجی CSV" })).toBeTruthy();
  });

  it("sends only the API-backed filters of the chosen kind and ignores stale in-flight responses", async () => {
    let resolveFirstParty: ((value: unknown) => void) | null = null;
    const { calls } = renderSection(
      capabilities({ post: true, manageSettings: true, exportReports: true }),
      (url) => {
        if (url.includes("kind=party_balances") && !url.includes("currency=")) {
          return new Promise((resolve) => {
            resolveFirstParty = resolve;
          });
        }
        if (url.includes("kind=party_balances")) {
          return {
            ...PARTY_BALANCES,
            balances: [{ ...PARTY_BALANCES.balances[0], partyName: "مشتری تازه" }],
          };
        }
        return url.includes("kind=trial_balance") ? TRIAL_BALANCE : PARTY_BALANCES;
      },
    );
    await screen.findByText("ارز پایه");
    await openTab("گزارش‌های ارزی");
    await screen.findByRole("heading", { level: 3, name: "تراز آزمایشی ارزی" });
    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/ledger/multicurrency/reports?kind=trial_balance")).toBe(true),
    );

    // Switch report kind through the shared searchable select.
    fireEvent.click(screen.getByRole("button", { name: "گزارش ارزی" }));
    const kindList = await screen.findByRole("listbox");
    fireEvent.click(within(kindList).getByRole("option", { name: "مانده اشخاص ارزی" }));

    expect(await screen.findByRole("heading", { level: 3, name: "مانده اشخاص ارزی" })).toBeTruthy();
    expect(screen.getByText("ماندهٔ باز دریافتنی‌ها و پرداختنی‌های ارزی هر شخص، به تفکیک ارز.")).toBeTruthy();
    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/ledger/multicurrency/reports?kind=party_balances")).toBe(true),
    );
    const firstPartyCall = calls.find(
      (call) => call.url === "/api/ledger/multicurrency/reports?kind=party_balances",
    )!;

    // Choose a currency filter while the first party request is still in flight.
    fireEvent.click(screen.getByRole("button", { name: "ارز گزارش" }));
    const currencyList = await screen.findByRole("listbox");
    fireEvent.click(within(currencyList).getByRole("option", { name: "USD — دلار امریکا" }));

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url === "/api/ledger/multicurrency/reports?kind=party_balances&currency=USD",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.getByText("مشتری تازه")).toBeTruthy());
    expect(screen.getByText(/فیلتر فعال/).textContent).toContain("USD");

    // The superseded request was aborted and its late answer cannot overwrite the screen.
    expect((firstPartyCall.init?.signal as AbortSignal | undefined)?.aborted).toBe(true);
    await act(async () => {
      resolveFirstParty?.({
        ...PARTY_BALANCES,
        balances: [{ ...PARTY_BALANCES.balances[0], partyName: "مشتری قدیمی" }],
      });
    });
    expect(screen.queryByText("مشتری قدیمی")).toBeNull();
    expect(screen.getByText("مشتری تازه")).toBeTruthy();

    // Party rows link to the canonical party directory entry.
    const partyLink = screen.getByRole("link", { name: "مشتری تازه" }) as HTMLAnchorElement;
    expect(partyLink.getAttribute("href")).toBe(
      `/accounting/directory?view=customers&party=${PARTY_BALANCES.balances[0].partyId}`,
    );
  });

  it("exports the displayed filters and blocks export when the report has no rows", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:fx-export"),
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    let exportBody: Record<string, unknown> | null = null;
    renderSection(
      capabilities({ post: true, manageSettings: true, exportReports: true }),
      (url, init) => {
        if (url === "/api/reports/export") {
          exportBody = JSON.parse(String(init?.body));
          return new Response("code,name\n1101,صندوق دلار", {
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": "attachment; filename*=UTF-8''fx.csv",
            },
          });
        }
        if (url.includes("kind=party_balances")) {
          return { ...PARTY_BALANCES, balances: [], totals: [] };
        }
        return url.includes("kind=trial_balance") ? TRIAL_BALANCE : {};
      },
    );
    try {
      await screen.findByText("ارز پایه");
      await openTab("گزارش‌های ارزی");
      await screen.findByRole("heading", { level: 3, name: "تراز آزمایشی ارزی" });
      await screen.findByRole("link", { name: "صندوق دلار" });

      const csv = screen.getByRole("button", { name: "خروجی CSV" }) as HTMLButtonElement;
      expect(csv.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(csv);
      });
      await waitFor(() => expect(anchorClick).toHaveBeenCalled());
      expect(exportBody).toMatchObject({
        kind: "multicurrency_report",
        format: "csv",
        reportKind: "trial_balance",
        title: "تراز آزمایشی ارزی",
      });

      // An empty report keeps the export disabled instead of writing a bare header.
      fireEvent.click(screen.getByRole("button", { name: "گزارش ارزی" }));
      const kindList = await screen.findByRole("listbox");
      fireEvent.click(within(kindList).getByRole("option", { name: "مانده اشخاص ارزی" }));
      await screen.findByRole("heading", { level: 3, name: "مانده اشخاص ارزی" });
      await waitFor(() => expect(screen.getByText(/فیلتر فعال/).textContent).toContain("دریافتنی و پرداختنی"));
      expect((screen.getByRole("button", { name: "خروجی CSV" }) as HTMLButtonElement).disabled).toBe(true);
    } finally {
      anchorClick.mockRestore();
      if (originalCreateObjectURL) {
        Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreateObjectURL });
      } else {
        delete (URL as unknown as Record<string, unknown>).createObjectURL;
      }
      if (originalRevokeObjectURL) {
        Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevokeObjectURL });
      } else {
        delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
      }
    }
  });
});
