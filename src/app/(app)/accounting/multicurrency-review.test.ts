import { describe, expect, it } from "vitest";
import { buildSettlementReviewCopy } from "./multicurrency-review";

const formatMoney = (amount: string, options?: { withUnit?: boolean }) =>
  `${amount}${options?.withUnit ? " تومان" : ""}`;

describe("buildSettlementReviewCopy", () => {
  const applications = [
    { lineId: "line-1", entryId: "540694fa-1111-4111-8111-111111111111", foreignApplied: "3000" },
    { lineId: "line-2", entryId: "c5a9147d-2222-4222-8222-222222222222", foreignApplied: "2000" },
  ];

  it("shows the USD total, per-lot split and localized rate for amount-mode FIFO", () => {
    const copy = buildSettlementReviewCopy({
      amountMode: true,
      currencyCode: "USD",
      precision: 2,
      foreignApplied: "5000",
      booked: "30000000",
      settled: "30500000",
      difference: "500000",
      rate: "610000",
      applications,
      formatMoney,
    });

    expect(copy.heading).toContain("۲ قلم");
    expect(copy.heading).toContain("از قدیمی‌ترین، تا سقف مبلغ");
    expect(copy.heading).not.toContain("همهٔ اقلام باز");
    expect(copy.heading).toContain("۵۰٫۰۰ USD");
    expect(copy.allocations).toEqual([
      { key: "line-1:0", amount: "۳۰٫۰۰ USD", entryId: "540694fa" },
      { key: "line-2:1", amount: "۲۰٫۰۰ USD", entryId: "c5a9147d" },
    ]);
    expect(copy.totals).toContain("۶۱۰٬۰۰۰");
    expect(copy.totals).not.toContain("610000");
    expect(copy.totals).toContain("سود 500000 تومان");
  });

  it("labels a manual selection without claiming FIFO across all open lots", () => {
    const copy = buildSettlementReviewCopy({
      amountMode: false,
      currencyCode: "USD",
      precision: 2,
      foreignApplied: "5000",
      booked: "30000000",
      settled: "30500000",
      difference: "500000",
      rate: "610000",
      applications,
      formatMoney,
    });

    expect(copy.heading).toContain("۲ قلم");
    expect(copy.heading).not.toContain("از قدیمی‌ترین");
    expect(copy.heading).toContain("۵۰٫۰۰ USD");
  });
});
