// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printBrowserDocument } from "@/lib/printing/behavior-client";
import type { PostedVoucher } from "@/lib/journal-service";
import { PostedVoucherDetail } from "./posted-voucher-detail";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/printing/behavior-client", () => ({ printBrowserDocument: vi.fn() }));

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const reversalId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const exact = "9007199254740993";
const line = { entryId: id, accountId: "account", accountCode: "101", accountName: "نقد", partyName: "شخص نمونه", partyId: null,
  foreignDebit: "0", foreignCredit: "0", dimensions: [] };
const entry: PostedVoucher = {
  id, voucherNumber: "MJ-1404-000001", voucherReference: "REF-34", documentType: "manual", fiscalYearLabel: "1404",
  entryDate: "2026-01-08", postedAt: "2026-01-09T10:00:00Z", memo: "شرح نمونه", sourceType: "manual", sourceId: null,
  locationId: "branch", locationName: "شعبهٔ مرکزی", projectId: "project", projectName: "طرح نمونه",
  createdBy: "poster", createdByName: "ثبت‌کنندهٔ نمونه", proposedByName: "پیشنهاددهندهٔ نمونه", proposedAt: "2026-01-08T10:00:00Z",
  approvedByName: "تأییدکنندهٔ نمونه", approvedAt: "2026-01-09T10:00:00Z",
  reversedAt: "2026-01-10T10:00:00Z", reversesEntryId: null, reversedByEntryId: reversalId, reversedBy: null, reversedByName: "حسابدار",
  isReversal: false, originalNumber: null, reversalNumber: "MJ-1404-000002", totalDebit: exact,
  currencyCode: null, baseCurrencyCode: null, exchangeRateId: null, exchangeRate: null, roundingVersion: null, roundingDelta: null,
  businessName: "کسب‌وکار نمونه", logo: null, lines: [{ ...line, debit: exact, credit: "0" }, { ...line, debit: "0", credit: exact }],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function serve({ document = entry, docStatus = 200, filesStatus = 200 } = {}) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/reverse")) return json({ entryId: reversalId }, 201);
    if (url.includes("/evidence/")) return filesStatus === 200
      ? json({ items: [{ id: "file-1", title: "رسید پرداخت", fileName: "receipt.pdf", attachedAt: "2026-01-08T10:00:00Z", reason: "تکمیل بایگانی" }] })
      : json({ error: "forbidden" }, filesStatus);
    return docStatus === 200 ? json({ entry: document }) : json({ error: "entry_not_found" }, docStatus);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
function open(entryId = id, canApprove = false) {
  return render(<PostedVoucherDetail id={entryId} params={`entry=${entryId}&origin=vouchers&documentType=manual`} canApprove={canApprove} busy={false} onRefresh={vi.fn()} />);
}

beforeEach(() => vi.mocked(printBrowserDocument).mockResolvedValue(true));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("canonical voucher detail and printing", () => {
  it("loads the exact entry independently of paging, focuses the heading and returns to the filtered register", async () => {
    const fetcher = serve();
    open();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "سند حسابداری" }));
    expect(screen.getByRole("link", { name: "بازگشت به دفتر اسناد" }).getAttribute("href")).toBe("/accounting/vouchers?documentType=manual");
    expect(await screen.findByText("REF-34")).toBeTruthy();
    expect(fetcher.mock.calls.map(([url]) => url)).toContain(`/api/ledger/entries/${id}?voucher=1`);
    expect(screen.getByRole("link", { name: /مشاهدهٔ سند برگشتی/ }).getAttribute("href")).toContain(`entry=${reversalId}&origin=vouchers`);
    expect(await screen.findByRole("link", { name: "دریافت رسید پرداخت" })).toHaveProperty("href", expect.stringContaining(`/api/ledger/evidence/entry/${id}?file=file-1&download=1`));
  });

  it("closes the date picker before the reversal drawer and only posts on confirmation", async () => {
    const fetcher = serve({ document: { ...entry, reversedAt: null, reversedByEntryId: null, reversedByName: null } });
    open(id, true);
    const trigger = await screen.findByRole("button", { name: "برگشت سند" });
    trigger.focus();
    fireEvent.click(trigger);
    const drawer = screen.getByRole("dialog", { name: "برگشت سند حسابداری" });
    expect(drawer.classList.contains("v18-slideover")).toBe(true);
    expect(document.activeElement).toBe(within(drawer).getByRole("button", { name: "بستن" }));
    const date = within(drawer).getByRole("button", { name: "تاریخ سند برگشتی" });
    fireEvent.click(date);
    const calendar = screen.getByRole("dialog", { name: "انتخاب تاریخ شمسی" });
    fireEvent.keyDown(calendar, { key: "Escape" });
    expect(document.activeElement).toBe(date);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.body.contains(drawer)).toBe(true);
    fireEvent.keyDown(date, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const posts = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith("/reverse"));
    expect(posts()).toHaveLength(0);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ثبت سند برگشتی" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(
      expect.stringContaining(`entry=${reversalId}&origin=vouchers`), { scroll: false },
    ));
    expect(posts()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("prints a single RTL voucher with exact Rial totals, audit and an evidence index, but no links or controls", async () => {
    serve();
    open();
    await screen.findByText("رسید پرداخت");
    const print = screen.getByRole("button", { name: "چاپ سند" });
    fireEvent.click(print);
    await waitFor(() => expect(printBrowserDocument).toHaveBeenCalledWith("accounting_document"));
    const sheet = document.getElementById("print-sheet-root")!;
    expect(sheet.getAttribute("dir")).toBe("rtl");
    expect(sheet.querySelector("thead")?.textContent).toContain("بدهکار (ریال)");
    expect(sheet.querySelector("tfoot")?.textContent).toBe("جمع (ریال)۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳");
    expect(sheet.textContent).toContain("تراز است");
    expect(sheet.textContent).toContain("تأییدکنندهٔ نمونه");
    expect(sheet.textContent).toContain("رسید پرداخت");
    expect(sheet.textContent).toContain("MJ-۱۴۰۴-۰۰۰۰۰۲");
    expect(sheet.querySelector("a, button, input, select, [tabindex]")).toBeNull();
    fireEvent(window, new Event("afterprint"));
    expect(document.getElementById("print-sheet-root")).toBeNull();
  });

  it("clears the print portal if the accounting document policy disables printing", async () => {
    vi.mocked(printBrowserDocument).mockResolvedValue(false);
    serve();
    open();
    await screen.findByText("رسید پرداخت");
    fireEvent.click(screen.getByRole("button", { name: "چاپ سند" }));
    await waitFor(() => {
      expect(printBrowserDocument).toHaveBeenCalledWith("accounting_document");
      expect(document.getElementById("print-sheet-root")).toBeNull();
    });
  });

  it("shows unavailable evidence as restricted, not as an empty list, and never invents a file link", async () => {
    serve({ filesStatus: 403 });
    open();
    expect(await screen.findByText("فهرست پیوست‌ها با دسترسی فعلی قابل مشاهده نیست.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /پیش‌نمایش|دریافت/ })).toBeNull();
  });

  it("hands system evidence back to its owner without making a journal-evidence request", async () => {
    const sourceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const fetcher = serve({ document: { ...entry, sourceType: "retail_warehouse_document", sourceId } });
    open();
    const link = await screen.findByRole("link", { name: /ماژول منبع/ });
    expect(link.getAttribute("href")).toBe(`/accounting/inventory?tab=documents&doc=${sourceId}`);
    expect(fetcher.mock.calls.map(([url]) => url).some(url => String(url).includes("/evidence/"))).toBe(false);
  });

  it("has one keyboard-focusable line region with structured headers and shows a refusal without old data", async () => {
    serve();
    const mounted = open();
    const tableRegion = await screen.findByRole("region", { name: "جدول ردیف‌های سند" });
    expect(tableRegion.tabIndex).toBe(0);
    expect(within(tableRegion).getAllByRole("columnheader")).toHaveLength(3);
    mounted.unmount();
    const fetcher = serve({ docStatus: 404 });
    open(reversalId);
    expect((await screen.findByRole("alert")).textContent).toContain("سند یافت نشد یا دسترسی ندارید.");
    expect(screen.queryByText("شرح نمونه")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
