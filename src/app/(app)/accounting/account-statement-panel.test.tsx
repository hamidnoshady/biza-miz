// @vitest-environment jsdom

/**
 * Issue #824 §12 / review item 3 — stale statement responses.
 *
 * The original guard only inspected `api()`'s `aborted` flag, and `api()`
 * swallowed a body-stream failure into `{}` with `aborted: false`. An abort
 * that landed *after the headers arrived* therefore looked like a successful
 * empty statement and could overwrite a newer response.
 *
 * These are behavioural tests: they drive real out-of-order completions, an
 * abort before headers, an abort during JSON consumption, an invalid range and
 * unmount, and assert what the user ends up seeing. A source assertion that an
 * AbortController exists would pass against the broken version and is not used.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { MoneyProvider } from "@/components/money/money-context";
import { AccountStatementPanel } from "./account-statement-panel";

afterEach(cleanup);

function statement(name: string, closing = 1000) {
  return {
    accountCode: "6130",
    accountName: name,
    normalBalance: "debit" as const,
    openingBalance: "0",
    periodDebit: "10",
    periodCredit: "0",
    // A distinguishing memo is a far more stable assertion target than a
    // formatted money string.
    lines: [
      {
        lineId: "1",
        entryId: `e-${name}`,
        date: "2026-01-02",
        memo: `memo-${name}`,
        sourceType: null,
        debit: "10",
        credit: "0",
        balance: String(closing),
      },
    ],
    closingBalance: String(closing),
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPanel(accountId = "a-1") {
  return render(
    <AccountStatementPanel
      accountId={accountId}
      accountCode="6130"
      accountName="اجاره"
      onClose={() => {}}
    />,
  );
}

describe("api() abort semantics", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("reports an abort that fires after the headers arrive, instead of an empty success", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // Headers arrive, then the caller cancels before the body is read.
        controller.abort();
        return jsonResponse(statement("stale"));
      }),
    );
    const result = await api("/api/x", { signal: controller.signal });
    expect(result.aborted).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.data).toEqual({});
  });

  it("reports an abort that fires while the response body is being consumed", async () => {
    const controller = new AbortController();
    const body = {
      ok: true,
      status: 200,
      json: async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn(async () => body));

    const result = await api("/api/x", { signal: controller.signal });
    expect(result.aborted).toBe(true);
    expect(result.ok).toBe(false);
  });

  it("issue #909 — a non-empty, non-JSON 200 is now a reported failure, not a silent empty success", async () => {
    // Before #909 this was treated as `ok: true, data: {}` — a masked
    // failure every caller read as "the server said yes, with nothing to
    // report" instead of "the response could not be read at all" (a
    // truncated body, or a reverse proxy's HTML error page served with a
    // 200 it never should have used).
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 200, headers: { "Content-Type": "text/plain" } })),
    );
    const result = await api("/api/x");
    expect(result.aborted).toBe(false);
    expect(result.ok).toBe(false);
    expect((result.data as { error?: string }).error).toBe("malformed_response");
  });
});

describe("AccountStatementPanel — out-of-order and aborted responses", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("ignores a superseded response that resolves after a newer one", async () => {
    const resolvers: ((r: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => resolvers.push(resolve))),
    );

    const view = renderPanel("a-1");
    await waitFor(() => expect(resolvers).toHaveLength(1));

    // Switching accounts re-runs the effect: request #1 is superseded + aborted.
    view.rerender(
      <AccountStatementPanel accountId="a-2" accountCode="6130" accountName="اجاره" onClose={() => {}} />,
    );
    await waitFor(() => expect(resolvers).toHaveLength(2));

    // Newer request answers first…
    resolvers[1](jsonResponse(statement("newer", 2000)));
    await waitFor(() => expect(screen.getAllByText("memo-newer").length).toBeGreaterThan(0));

    // …then the older one finally answers. It must not win.
    resolvers[0](jsonResponse(statement("older", 111)));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("memo-older")).toBeNull();
    expect(screen.getAllByText("memo-newer").length).toBeGreaterThan(0);
  });

  it("installs nothing from a request aborted before its headers arrived", async () => {
    let captured: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        captured = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          captured?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      }),
    );

    const view = renderPanel("a-1");
    await waitFor(() => expect(captured).toBeTruthy());
    expect(captured!.aborted).toBe(false);

    view.rerender(
      <AccountStatementPanel accountId="a-2" accountCode="6130" accountName="اجاره" onClose={() => {}} />,
    );

    // The superseded fetch was really cancelled, and no error surfaced for it.
    await waitFor(() => expect(screen.queryByText("بارگذاری گردش این حساب ناموفق بود.")).toBeNull());
    expect(screen.queryByText("مانده افتتاحیه")).toBeNull();
  });

  it("never writes state after unmount", async () => {
    let resolveFetch: ((r: Response) => void) | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (resolveFetch = resolve))),
    );

    const view = renderPanel();
    await waitFor(() => expect(resolveFetch).toBeTruthy());
    view.unmount();
    // The late body arrives after unmount; nothing may be scheduled from it.
    resolveFetch!(jsonResponse(statement("late")));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/مانده افتتاحیه/)).toBeNull();
  });

  it("does not fetch for a reversed range and explains the range instead", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(statement("x")));
    vi.stubGlobal("fetch", fetchMock);

    renderPanel();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // تا تاریخ = یکم ماه گذشته (always strictly before today), از تاریخ = today.
    choosePreviousMonthDayOne("تا تاریخ");
    await waitFor(() => expect(fieldTrigger("تا تاریخ").textContent).toMatch(/[۰-۹]/));
    chooseToday("از تاریخ");

    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/باید قبل از/));
    // The reversed pair never reached the network: #1 is the initial load and
    // #2 is the (still-valid) single date the user set first — the reversal
    // itself adds nothing.
    const callsAfterReversal = fetchMock.mock.calls.length;
    expect(callsAfterReversal).toBeLessThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterReversal);
  });
});

/* ---------------------------------------------------------------- pickers */

function fieldTrigger(label: string): HTMLButtonElement {
  const field = screen.getByText(label).closest("label")!;
  const button = field.querySelector("button") as HTMLButtonElement;
  if (!button) throw new Error(`no picker trigger inside the «${label}» field`);
  return button;
}

function openPicker(label: string) {
  fireEvent.click(fieldTrigger(label));
  return screen.getByRole("dialog", { name: "انتخاب تاریخ شمسی" });
}

function chooseDay(name: RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function chooseToday(label: string) {
  openPicker(label);
  // `aria-current="date"` marks today's cell — the day-numbered labels alone
  // are not unique.
  const today = document.querySelector<HTMLButtonElement>('[aria-current="date"]');
  if (!today) throw new Error("no today cell in the open calendar");
  fireEvent.click(today);
}

function choosePreviousMonthDayOne(label: string) {
  openPicker(label);
  fireEvent.click(screen.getByRole("button", { name: "ماه قبل" }));
  chooseDay(/^۱ /);
}

describe("AccountStatementPanel — hierarchy, scope and voucher drill-down (issue #1319)", () => {
  const PARENT = {
    accountId: "parent-1",
    accountCode: "1100",
    accountName: "حساب‌های نقدی",
    accountType: "asset",
    normalBalance: "debit",
    isContra: false,
    level: "kol",
    path: [
      { id: "g", code: "1000", name: "دارایی‌ها", level: "group", isActive: true },
      { id: "parent-1", code: "1100", name: "حساب‌های نقدی", level: "kol", isActive: true },
    ],
    scope: "consolidated",
    descendants: [
      {
        id: "child-1",
        code: "1110",
        name: "صندوق شعبه",
        level: "tafsili",
        depth: 1,
        isActive: true,
        isContra: false,
        normalBalance: "debit",
        openingBalance: "0",
        periodDebit: "9007199254740993",
        periodCredit: "0",
        closingBalance: "9007199254740993",
      },
    ],
    linkedFinancialAccounts: [{ id: "fa-1", name: "صندوق مرکزی", kind: "cash", isActive: true }],
    openingBalance: "0",
    periodDebit: "9007199254740993",
    periodCredit: "0",
    closingBalance: "9007199254740993",
    lines: [
      {
        lineId: "1",
        entryId: "entry-1",
        voucherNumber: "RJ-1405-000042",
        voucherReference: "OLD-9",
        date: "2026-03-05",
        postedAt: "2026-03-05T10:00:00Z",
        memo: "فروش نقدی",
        sourceType: "order",
        sourceId: "order-99",
        accountId: "child-1",
        accountCode: "1110",
        accountName: "صندوق شعبه",
        accountLevel: "tafsili",
        debit: "9007199254740993",
        credit: "0",
        balance: "9007199254740993",
        counterparts: [
          { accountId: "rev-1", code: "4100", name: "درآمد فروش", debit: "0", credit: "9007199254740993" },
        ],
        party: { id: "party-1", name: "مشتری آزمایشی", roles: ["customer", "supplier"] },
        location: { id: "loc-1", name: "شعبه مرکزی" },
        project: { id: "proj-1", name: "پروژه نمونه" },
        dimensions: [
          { kind: "cost_center", valueId: "cc-1", code: "CC-1", name: "مرکز فروش", isActive: true },
        ],
        foreign: { currencyCode: "USD", exchangeRate: "600000", debit: "10000", credit: "0" },
        financialAccount: { id: "fa-1", name: "صندوق مرکزی", kind: "cash" },
      },
    ],
  };

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  function stubLedgerFetch(children: Record<string, unknown> = {}) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        if (String(url).startsWith("/api/ledger/entries/")) {
          return jsonResponse({
            entry: {
              id: "entry-1",
              entryDate: "2026-03-05",
              memo: "فروش نقدی",
              sourceType: "order",
              locationName: "شعبه مرکزی",
              createdByName: "حسابدار",
              reversesEntryId: null,
              reversedAt: null,
              lines: [
                { id: "l1", accountCode: "1110", accountName: "صندوق شعبه", debit: "9007199254740993", credit: "0" },
                { id: "l2", accountCode: "4100", accountName: "درآمد فروش", debit: "0", credit: "9007199254740993" },
              ],
            },
          });
        }
        if (String(url).includes("/accounts/child-1/statement")) {
          return jsonResponse({ ...PARENT, accountId: "child-1", accountCode: "1110", accountName: "صندوق شعبه", level: "tafsili", descendants: [], path: [...PARENT.path, { id: "child-1", code: "1110", name: "صندوق شعبه", level: "tafsili", isActive: true }], ...children });
        }
        return jsonResponse(PARENT);
      }),
    );
    return calls;
  }

  it("renders consolidated descendants, voucher metadata and all canonical attribution", async () => {
    const calls = stubLedgerFetch();
    render(
      <AccountStatementPanel
        accountId="parent-1"
        accountCode="1100"
        accountName="حساب‌های نقدی"
        initialScope="consolidated"
        initialDateFrom="2026-03-01"
        initialDateTo="2026-03-31"
        canExport={false}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getAllByText("صندوق شعبه").length).toBeGreaterThan(0));
    expect(calls[0]).toContain("scope=consolidated");
    expect(calls[0]).toContain("dateFrom=2026-03-01");
    expect(screen.getByText("حساب‌های زیرمجموعه")).toBeTruthy();
    expect(screen.getAllByText(/RJ-/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("مشتری آزمایشی").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/درآمد فروش/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/شعبه مرکزی/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/پروژه نمونه/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/مرکز فروش/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/USD/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "صورت‌حساب دریافتنی" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "صورت‌حساب پرداختنی" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "صندوق مرکزی" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "مشاهدهٔ سفارش" }).length).toBeGreaterThan(0);
  });

  it("drills into a descendant account while preserving range and scope", async () => {
    const calls = stubLedgerFetch();
    render(
      <AccountStatementPanel
        accountId="parent-1"
        accountCode="1100"
        accountName="حساب‌های نقدی"
        initialScope="consolidated"
        initialDateFrom="2026-03-01"
        initialDateTo="2026-03-31"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByText("حساب‌های زیرمجموعه")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "صندوق شعبه" })[0]);
    });
    await waitFor(() => expect(calls.some((url) => url.includes("/accounts/child-1/statement"))).toBe(true));
    const childCall = calls.find((url) => url.includes("/accounts/child-1/statement"))!;
    expect(childCall).toContain("scope=consolidated");
    expect(childCall).toContain("dateFrom=2026-03-01");
    expect(childCall).toContain("dateTo=2026-03-31");
  });

  it("switches scope explicitly and opens the original posted voucher", async () => {
    const calls = stubLedgerFetch();
    render(
      <AccountStatementPanel
        accountId="parent-1"
        accountCode="1100"
        accountName="حساب‌های نقدی"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getAllByText(/RJ-/).length).toBeGreaterThan(0));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "تجمیعی" }));
    });
    await waitFor(() => expect(calls.some((url) => url.includes("scope=consolidated"))).toBe(true));

    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "مشاهدهٔ سند" })[0]);
    });
    await waitFor(() => expect(screen.getByRole("dialog", { name: /RJ-/ })).toBeTruthy());
    expect(screen.getByText("سند حسابداری")).toBeTruthy();
  });

  it("renders a Rial amount beyond Number.MAX_SAFE_INTEGER exactly in the selected unit", async () => {
    stubLedgerFetch();
    render(
      <MoneyProvider unit="rial">
        <AccountStatementPanel
          accountId="parent-1"
          accountCode="1100"
          accountName="حساب‌های نقدی"
          onClose={() => {}}
        />
      </MoneyProvider>,
    );
    await waitFor(() =>
      expect(screen.getAllByText(/۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳/).length).toBeGreaterThan(0),
    );
  });
});
