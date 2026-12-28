// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { VouchersSection } from "./vouchers-section";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("documentType=manual&from=2026-01-01&search=MJ") }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("offers the same filter-preserving voucher link on desktop and phone without approve permission", async () => {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.startsWith("/api/ledger/vouchers?") ? { rows: [{ id, voucherNumber: "MJ-1404-000001", documentType: "manual",
      entryDate: "2026-01-08", sourceType: "manual", totalDebit: "9007199254740993", voucherReference: "REF-123" }], total: 1, nextCursor: null }
      : [];
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<MoneyProvider unit="rial"><VouchersSection busy={false} refreshKey={0} canApprove={false} /></MoneyProvider>);
  const links = await screen.findAllByRole("link", { name: "مشاهده سند" });
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link.getAttribute("href")).toBe(`/accounting/entries?entry=${id}&origin=vouchers&documentType=manual&from=2026-01-01&search=MJ`);
    expect(link.tabIndex).toBe(0);
    expect(link.classList.contains("min-h-11")).toBe(true);
    expect(link.classList.contains("is-sm")).toBe(false);
  }
  expect(screen.queryByRole("button", { name: "شماره‌گذاری دوباره" })).toBeNull();
  expect(fetcher.mock.calls.map(([url]) => url)).toContain("/api/ledger/vouchers?documentType=manual&from=2026-01-01&search=MJ");
});
