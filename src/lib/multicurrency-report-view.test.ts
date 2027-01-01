/**
 * Issue #1507 (G2/G3) — the shared «ارز و تسعیر» report view.
 *
 * The screen and `/api/reports/export` both read `shapeMulticurrencyReport`,
 * so these tests pin what each of the six report kinds shows: every column
 * (no hidden 5-column fold), separate realized/unrealized sections, API
 * totals, per-currency precision, filter support, drill-down links, and the
 * exported file carrying the same rows with unit-labelled headers.
 */
import { describe, expect, it } from "vitest";
import { formatMoneyText } from "./money";
import { rowsToCsv } from "./report-export";
import {
  EMPTY_MULTICURRENCY_REPORT_FILTERS,
  MULTICURRENCY_REPORT_KINDS,
  applyMulticurrencyFilterSupport,
  buildMulticurrencyReportParams,
  describeMulticurrencyReportFilters,
  formatMulticurrencyCellForScreen,
  multicurrencyAccountLedgerHref,
  multicurrencyEntryHref,
  multicurrencyExportTable,
  multicurrencyPartyHref,
  multicurrencyReportMeta,
  multicurrencyReportRowCount,
  reportColumnLabel,
  sectionTotalsMatchColumns,
  shapeMulticurrencyReport,
} from "./multicurrency-report-view";

const USD = "USD";
const precisionFor = (code: string) => (code === "JPY" ? 0 : 2);
const money = {
  formatText: (rialText: string, options?: { withUnit?: boolean }) =>
    formatMoneyText(rialText, "toman", options),
};

const TRIAL_BALANCE = {
  baseCurrencyCode: "IRR",
  dateFrom: "2026-03-01",
  dateTo: "2026-03-31",
  rows: [
    {
      accountId: "11111111-1111-4111-8111-111111111111",
      code: "1101",
      name: "صندوق دلار",
      type: "asset",
      currencyCode: USD,
      foreignDebit: "1250",
      foreignCredit: "0",
      foreignBalance: "1250",
      baseDebit: "7500000",
      baseCredit: "0",
      baseBalance: "7500000",
    },
    {
      accountId: "22222222-2222-4222-8222-222222222222",
      code: "2101",
      name: "حساب ین",
      type: "liability",
      currencyCode: "JPY",
      foreignDebit: "0",
      foreignCredit: "500",
      foreignBalance: "-500",
      baseDebit: "0",
      baseCredit: "2000000",
      baseBalance: "-2000000",
    },
  ],
  totals: [
    { currencyCode: USD, foreignDebit: "1250", foreignCredit: "0", baseDebit: "7500000", baseCredit: "0" },
    { currencyCode: "JPY", foreignDebit: "0", foreignCredit: "500", baseDebit: "0", baseCredit: "2000000" },
  ],
  baseTotals: { baseDebit: "7500000", baseCredit: "2000000" },
};

const STATEMENT = {
  baseCurrencyCode: "IRR",
  accountId: "11111111-1111-4111-8111-111111111111",
  accountCode: "1101",
  accountName: "صندوق دلار",
  currencyFilter: USD,
  dateFrom: "2026-03-01",
  dateTo: "2026-03-31",
  lines: [
    {
      entryId: "33333333-3333-4333-8333-333333333333",
      entryDate: "2026-03-05",
      memo: "دریافت از مشتری",
      sourceType: "multicurrency",
      currencyCode: USD,
      foreignAmount: "1250",
      exchangeRate: "600000",
      baseAmount: "7500000",
      baseRunning: "7500000",
      foreignRunning: "1250",
    },
  ],
  totals: { baseDebit: "7500000", baseCredit: "0", baseClosing: "7500000" },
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
      currencyCode: USD,
      foreignOpen: "1000",
      baseBooked: "6000000",
      currentRate: "650000",
      baseRestated: "6500000",
      unrealizedDifference: "500000",
    },
  ],
  totals: [{ currencyCode: USD, foreignOpen: "1000", baseBooked: "6000000" }],
};

const GAIN_LOSS = {
  baseCurrencyCode: "IRR",
  dateFrom: "2026-03-01",
  dateTo: "2026-03-31",
  realized: [
    {
      settlementEntryId: "55555555-5555-4555-8555-555555555555",
      entryDate: "2026-03-10",
      direction: "receivable",
      currencyCode: USD,
      partyId: "44444444-4444-4444-8444-444444444444",
      partyName: "مشتری نمونه",
      foreignApplied: "5000",
      baseAtBooking: "30000000",
      settlementRate: "650000",
      baseAtSettlement: "32500000",
      difference: "2500000",
    },
    {
      settlementEntryId: "66666666-6666-4666-8666-666666666666",
      entryDate: "2026-03-12",
      direction: "payable",
      currencyCode: USD,
      partyId: null,
      partyName: null,
      foreignApplied: "1000",
      baseAtBooking: "6000000",
      settlementRate: "550000",
      baseAtSettlement: "5500000",
      difference: "-500000",
    },
  ],
  realizedTotals: [{ currencyCode: USD, gain: "2500000", loss: "500000", net: "2000000" }],
  revaluations: [
    {
      revaluationId: "77777777-7777-4777-8777-777777777777",
      entryId: "88888888-8888-4888-8888-888888888888",
      entryDate: "2026-03-31",
      currencyCode: USD,
      rate: "650000",
      totalGain: "100000",
      totalLoss: "40000",
    },
  ],
  revaluationTotals: [{ currencyCode: USD, gain: "100000", loss: "40000" }],
};

const EXPOSURE = {
  baseCurrencyCode: "IRR",
  currencies: [
    {
      currencyCode: USD,
      currentRate: "650000",
      accountForeign: "1250",
      accountBookBase: "7500000",
      receivableForeign: "1000",
      receivableBookBase: "6000000",
      payableForeign: "0",
      payableBookBase: "0",
      netForeign: "2250",
      baseRestated: "14625000",
      unrealizedDifference: "1125000",
    },
    {
      currencyCode: "EUR",
      currentRate: null,
      accountForeign: "0",
      accountBookBase: "0",
      receivableForeign: "0",
      receivableBookBase: "0",
      payableForeign: "0",
      payableBookBase: "0",
      netForeign: "0",
      baseRestated: null,
      unrealizedDifference: null,
    },
  ],
  foreignAccounts: [],
};

const FOREIGN_BANKS = {
  baseCurrencyCode: "IRR",
  accounts: [
    {
      accountId: "11111111-1111-4111-8111-111111111111",
      code: "1101",
      name: "صندوق دلار",
      type: "asset",
      currencyCode: USD,
      foreignBalance: "1250",
      bookBase: "7500000",
      currentRate: "650000",
      restatedBase: "8125000",
      unrealizedDifference: "625000",
    },
  ],
};

describe("multicurrency report metadata and filter support", () => {
  it("declares API-backed filters per kind", () => {
    expect(MULTICURRENCY_REPORT_KINDS).toEqual([
      "trial_balance",
      "statement",
      "party_balances",
      "gain_loss",
      "exposure",
      "foreign_banks",
    ]);
    expect(multicurrencyReportMeta("trial_balance").filters).toEqual({
      dateRange: true, currency: false, direction: false, account: false,
    });
    expect(multicurrencyReportMeta("statement").filters).toEqual({
      dateRange: true, currency: true, direction: false, account: true,
    });
    expect(multicurrencyReportMeta("party_balances").filters).toEqual({
      dateRange: false, currency: true, direction: true, account: false,
    });
    expect(multicurrencyReportMeta("gain_loss").filters).toEqual({
      dateRange: true, currency: false, direction: false, account: false,
    });
    expect(multicurrencyReportMeta("exposure").filters).toEqual({
      dateRange: false, currency: false, direction: false, account: false,
    });
    expect(multicurrencyReportMeta("foreign_banks").filters).toEqual({
      dateRange: false, currency: false, direction: false, account: false,
    });
    for (const kind of MULTICURRENCY_REPORT_KINDS) {
      const meta = multicurrencyReportMeta(kind);
      expect(meta.title.length).toBeGreaterThan(0);
      expect(meta.definition.length).toBeGreaterThan(0);
      expect(meta.footnote.length).toBeGreaterThan(0);
    }
  });

  it("drops filters a kind does not accept and sends only accepted query params", () => {
    const filters = {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      currency: "usd",
      direction: "payable" as const,
      accountId: "11111111-1111-4111-8111-111111111111",
    };
    expect(applyMulticurrencyFilterSupport("trial_balance", filters)).toEqual({
      ...EMPTY_MULTICURRENCY_REPORT_FILTERS,
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
    });
    expect(buildMulticurrencyReportParams("trial_balance", filters).toString()).toBe(
      "kind=trial_balance&dateFrom=2026-03-01&dateTo=2026-03-31",
    );
    expect(buildMulticurrencyReportParams("party_balances", filters).toString()).toBe(
      "kind=party_balances&currency=USD&direction=payable",
    );
    expect(buildMulticurrencyReportParams("statement", filters).toString()).toBe(
      "kind=statement&dateFrom=2026-03-01&dateTo=2026-03-31&currency=USD&accountId=11111111-1111-4111-8111-111111111111",
    );
    expect(buildMulticurrencyReportParams("exposure", filters).toString()).toBe("kind=exposure");
    expect(buildMulticurrencyReportParams("gain_loss", filters).toString()).toBe(
      "kind=gain_loss&dateFrom=2026-03-01&dateTo=2026-03-31",
    );
  });

  it("describes active filters in Persian, including the missing-account state", () => {
    expect(
      describeMulticurrencyReportFilters("party_balances", {
        ...EMPTY_MULTICURRENCY_REPORT_FILTERS,
        currency: USD,
        direction: "receivable",
      }),
    ).toBe("ارز: USD · جهت: دریافتنی");
    expect(
      describeMulticurrencyReportFilters("exposure", EMPTY_MULTICURRENCY_REPORT_FILTERS),
    ).toBe("بدون فیلتر");
    expect(
      describeMulticurrencyReportFilters("statement", EMPTY_MULTICURRENCY_REPORT_FILTERS),
    ).toContain("حساب: انتخاب نشده");
  });
});

describe("shapeMulticurrencyReport — full columns, totals and drill-downs", () => {
  it("shapes every trial-balance column (no fold), API totals and grand base totals", () => {
    const view = shapeMulticurrencyReport("trial_balance", TRIAL_BALANCE);
    expect(view.sections).toHaveLength(1);
    const section = view.sections[0];
    expect(section.columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "code", "name", "currencyCode", "foreignDebit", "foreignCredit", "foreignBalance",
      "baseDebit", "baseCredit", "baseBalance",
    ]);
    expect(section.rows[0].__accountHref).toBe(
      multicurrencyAccountLedgerHref("11111111-1111-4111-8111-111111111111"),
    );
    expect(sectionTotalsMatchColumns(section)).toBe(true);
    expect(section.totals).toHaveLength(3);
    expect(section.totals.map((row) => row.name)).toEqual(["جمع", "جمع", "جمع پایه (همهٔ ارزها)"]);
  });

  it("shapes every statement column, display memo, labeled totals and entry links", () => {
    const view = shapeMulticurrencyReport("statement", STATEMENT);
    const section = view.sections[0];
    expect(section.columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "entryDate", "memo", "currencyCode", "foreignAmount", "exchangeRate",
      "baseAmount", "foreignRunning", "baseRunning",
    ]);
    expect(section.rows[0].memo).toBe("دریافت از مشتری");
    expect(section.rows[0].__entryHref).toBe(
      multicurrencyEntryHref("33333333-3333-4333-8333-333333333333"),
    );
    expect(section.totals.map((row) => row.memo)).toEqual([
      "جمع بدهکار دوره", "جمع بستانکار دوره", "مانده پایانی",
    ]);
    expect(section.totals[2].baseRunning).toBe("7500000");
  });

  it("shapes party balances with current-rate columns, totals and party links", () => {
    const view = shapeMulticurrencyReport("party_balances", PARTY_BALANCES);
    const section = view.sections[0];
    expect(section.columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "partyName", "direction", "currencyCode", "foreignOpen", "baseBooked",
      "currentRate", "baseRestated", "unrealizedDifference",
    ]);
    expect(section.rows[0].__partyHref).toBe(
      multicurrencyPartyHref("receivable", "44444444-4444-4444-8444-444444444444"),
    );
    expect(section.totals).toHaveLength(1);
    expect(section.totals[0]).toMatchObject({
      partyName: "جمع", currencyCode: USD, foreignOpen: "1000", baseBooked: "6000000",
    });
  });

  it("keeps realized settlements and unrealized revaluations separate with their own totals", () => {
    const view = shapeMulticurrencyReport("gain_loss", GAIN_LOSS);
    expect(view.sections.map((section) => section.key)).toEqual(["realized", "revaluations"]);
    const [realized, revaluations] = view.sections;
    expect(realized.title).toContain("تحقق‌یافته");
    expect(realized.columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "entryDate", "direction", "currencyCode", "partyName", "foreignApplied",
      "baseAtBooking", "settlementRate", "baseAtSettlement", "difference",
    ]);
    expect(realized.rows).toHaveLength(2);
    expect(realized.rows[0].__entryHref).toBe(
      multicurrencyEntryHref("55555555-5555-4555-8555-555555555555"),
    );
    expect(realized.rows[0].__partyHref).toBe(
      multicurrencyPartyHref("receivable", "44444444-4444-4444-8444-444444444444"),
    );
    expect(sectionTotalsMatchColumns(realized)).toBe(false);
    expect(realized.totalsColumns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "currencyCode", "realizedGain", "realizedLoss", "realizedNet",
    ]);
    expect(realized.totals[0]).toEqual({
      currencyCode: USD, realizedGain: "2500000", realizedLoss: "500000", realizedNet: "2000000",
    });

    expect(revaluations.title).toContain("تحقق‌نیافته");
    expect(revaluations.columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "entryDate", "currencyCode", "rate", "totalGain", "totalLoss",
    ]);
    expect(revaluations.rows).toHaveLength(1);
    expect(revaluations.rows[0].__entryHref).toBe(
      multicurrencyEntryHref("88888888-8888-4888-8888-888888888888"),
    );
    expect(revaluations.totals).toEqual([
      { currencyCode: USD, unrealizedGain: "100000", unrealizedLoss: "40000" },
    ]);
  });

  it("computes labelled base totals for exposure and foreign banks from the displayed rows", () => {
    const exposure = shapeMulticurrencyReport("exposure", EXPOSURE);
    expect(exposure.sections[0].columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "currencyCode", "currentRate", "netForeign", "baseRestated", "unrealizedDifference",
    ]);
    expect(exposure.sections[0].totals).toEqual([
      {
        currencyCode: "جمع ارقام پایه",
        baseRestated: "14625000",
        unrealizedDifference: "1125000",
      },
    ]);

    const banks = shapeMulticurrencyReport("foreign_banks", FOREIGN_BANKS);
    expect(banks.sections[0].columns.map((columnDescriptor) => columnDescriptor.key)).toEqual([
      "code", "name", "currencyCode", "foreignBalance", "bookBase",
      "restatedBase", "unrealizedDifference",
    ]);
    expect(banks.sections[0].rows[0].__accountHref).toBe(
      multicurrencyAccountLedgerHref("11111111-1111-4111-8111-111111111111"),
    );
    expect(banks.sections[0].totals).toEqual([
      {
        code: "",
        name: "جمع ارقام پایه",
        bookBase: "7500000",
        restatedBase: "8125000",
        unrealizedDifference: "625000",
      },
    ]);
  });
});

describe("screen formatting and report export parity", () => {
  it("formats foreign cells with per-currency precision and base cells in the display unit", () => {
    const view = shapeMulticurrencyReport("trial_balance", TRIAL_BALANCE);
    const section = view.sections[0];
    const [usdRow, jpyRow] = section.rows;
    const byKey = new Map(section.columns.map((columnDescriptor) => [columnDescriptor.key, columnDescriptor]));
    const screen = (key: string, row: Record<string, unknown>) =>
      formatMulticurrencyCellForScreen(byKey.get(key)!, row, money, precisionFor);

    // 1250 minor units at precision 2 → 12.50 USD; base 7,500,000 Rial → 750,000 Toman.
    expect(screen("foreignDebit", usdRow)).toBe("۱۲٫۵۰ USD");
    expect(screen("baseDebit", usdRow)).toBe(formatMoneyText("7500000", "toman", { withUnit: false }));
    expect(screen("baseDebit", usdRow)).not.toContain("تومان");
    // JPY has precision 0 → 500 JPY (never 5.00).
    expect(screen("foreignCredit", jpyRow)).toBe("۵۰۰ JPY");
    // Signed negative base gets accounting parentheses, not a minus sign.
    expect(screen("baseBalance", jpyRow)).toBe(`(${formatMoneyText("2000000", "toman", { withUnit: false })})`);
    expect(screen("foreignBalance", jpyRow)).toBe("-۵۰۰ JPY");
    // Column headers carry the display unit once.
    expect(reportColumnLabel(byKey.get("baseDebit")!, "تومان")).toBe("بدهکار پایه (تومان)");
    expect(reportColumnLabel(byKey.get("foreignDebit")!, "تومان", "export")).toBe(
      "بدهکار ارزی (واحد ارز هر ردیف)",
    );
  });

  it("exports the same rows as the screen with unit-labelled headers and precision", () => {
    const view = shapeMulticurrencyReport("trial_balance", TRIAL_BALANCE);
    const table = multicurrencyExportTable(view, {
      unit: "toman",
      format: "csv",
      precisionFor,
    });
    const labels = table.columns.map((columnDescriptor) => columnDescriptor.label);
    expect(labels).toEqual([
      "کد",
      "حساب",
      "ارز",
      "بدهکار ارزی (واحد ارز هر ردیف)",
      "بستانکار ارزی (واحد ارز هر ردیف)",
      "مانده ارزی (واحد ارز هر ردیف)",
      "بدهکار پایه (تومان)",
      "بستانکار پایه (تومان)",
      "مانده پایه (تومان)",
    ]);
    // 2 data rows + 3 totals rows (2 per-currency + grand base).
    expect(table.rows).toHaveLength(view.sections[0].rows.length + view.sections[0].totals.length);
    expect(multicurrencyReportRowCount(view)).toBe(5);
    expect(table.rows[0]).toMatchObject({
      currencyCode: USD,
      foreignDebit: "12.50 USD",
      baseDebit: "750000",
    });
    expect(table.rows[1]).toMatchObject({
      currencyCode: "JPY",
      foreignCredit: "500 JPY",
      baseBalance: "-200000",
    });
    const csv = rowsToCsv(table);
    expect(csv).toContain("بدهکار پایه (تومان)");
    expect(csv).toContain("12.50 USD");
    expect(csv).toContain("500 JPY");
    expect(csv).toContain("جمع پایه (همهٔ ارزها)");
  });

  it("keeps both gain/loss sections and separate totals in the exported file", () => {
    const view = shapeMulticurrencyReport("gain_loss", GAIN_LOSS);
    const table = multicurrencyExportTable(view, {
      unit: "rial",
      format: "csv",
      precisionFor,
    });
    expect(table.columns[0]).toEqual({ key: "__section", label: "بخش" });
    expect(table.columns.map((columnDescriptor) => columnDescriptor.label)).toEqual(
      expect.arrayContaining([
        "بخش",
        "ارز تسویه‌شده (واحد ارز هر ردیف)",
        "سود / (زیان) (ریال)",
        "سود تحقق‌نیافته (ریال)",
        "جمع سود (ریال)",
        "جمع زیان (ریال)",
        "خالص (ریال)",
      ]),
    );
    const sections = table.rows.map((row) => row.__section);
    expect(sections).toContain("سود و زیان تحقق‌یافته (تسویه‌ها)");
    expect(sections).toContain("سود و زیان تحقق‌یافته (تسویه‌ها) — جمع");
    expect(sections).toContain("سود و زیان تحقق‌نیافته (تجدید ارزیابی‌ها)");
    expect(sections).toContain("سود و زیان تحقق‌نیافته (تجدید ارزیابی‌ها) — جمع");
    // Realized data, loss and both totals survive; nothing is dropped.
    const values = table.rows.flatMap((row) => Object.values(row));
    expect(values).toContain("50.00 USD");
    expect(values).toContain("-500000");
    expect(values).toContain("2500000");
    expect(values).toContain("2000000");
    expect(values).toContain("100000");
    expect(values).toContain("40000");
  });

  it("keeps the shared CSV formula guard for hostile cells", () => {
    const view = shapeMulticurrencyReport("statement", {
      ...STATEMENT,
      lines: [{ ...STATEMENT.lines[0], memo: "=HYPERLINK(\"https://example.test\")" }],
    });
    const table = multicurrencyExportTable(view, {
      unit: "toman",
      format: "csv",
      precisionFor,
    });
    const csv = rowsToCsv(table);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/);
  });
});
