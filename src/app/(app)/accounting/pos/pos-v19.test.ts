import { describe, expect, it } from "vitest";
import { cartTotals, lineTotals } from "./pos-v19-cart";
import { filterProducts, goldQuote, type PosProduct } from "./pos-catalog";

describe("POS V19 line arithmetic", () => {
  it("computes gross, line discount, VAT and total in Rial", () => {
    expect(
      lineTotals({ unitPrice: 115_000, quantity: 2, discount: 30_000, vatPercent: 9 }),
    ).toEqual({
      gross: 230_000,
      discount: 30_000,
      net: 200_000,
      vat: 18_000,
      total: 218_000,
    });
  });

  it("never lets a discount exceed the line and never returns a negative total", () => {
    const totals = lineTotals({ unitPrice: 100_000, quantity: 1, discount: 500_000, vatPercent: 0 });
    expect(totals.discount).toBe(100_000);
    expect(totals.total).toBe(0);
  });

  it("sums the live cart and applies the order-level percent once", () => {
    const totals = cartTotals(
      [
        { unitPrice: 100_000, quantity: 2, discount: 0, vatPercent: 9 },
        { unitPrice: 50_000, quantity: 1, discount: 10_000, vatPercent: 9 },
      ],
      10,
    );
    expect(totals.count).toBe(3);
    expect(totals.subtotal).toBe(250_000);
    expect(totals.lineDiscount).toBe(10_000);
    expect(totals.orderDiscount).toBe(24_000);
    expect(totals.total).toBe(totals.subtotal - totals.lineDiscount - totals.orderDiscount + totals.vat);
  });

  it("supports fixed-amount order discount in Rial and clamps to net subtotal", () => {
    const fixed = cartTotals(
      [{ unitPrice: 100_000, quantity: 2, discount: 0, vatPercent: 0 }],
      { type: "amount", value: 50_000 },
    );
    expect(fixed.orderDiscount).toBe(50_000);
    expect(fixed.total).toBe(150_000);

    const clamped = cartTotals(
      [{ unitPrice: 100_000, quantity: 1, discount: 0, vatPercent: 0 }],
      { type: "amount", value: 500_000 },
    );
    expect(clamped.orderDiscount).toBe(100_000);
    expect(clamped.total).toBe(0);
  });
});

describe("gold quote", () => {
  it("matches the invoice service's metal + wage + profit + tax shape", () => {
    const quote = goldQuote({
      netWeight: 4.25,
      purity: "18",
      pricePerGram: 4_850_000,
      makingChargeType: "percent",
      makingChargeValue: 12,
      profitPercent: 7,
      vatPercent: 9,
    });
    expect(quote.metal).toBe(20_612_500);
    expect(quote.wage).toBe(2_473_500);
    expect(quote.profit).toBe(1_616_020);
    expect(quote.tax).toBe(368_057);
    expect(quote.total).toBe(25_070_077);
  });

  it("prices a 24-karat gram at the 24/18 ratio of the 18-karat rate", () => {
    const eighteen = goldQuote({
      netWeight: 1,
      purity: "18",
      pricePerGram: 4_500_000,
      makingChargeType: "percent",
      makingChargeValue: 0,
      profitPercent: 0,
      vatPercent: 0,
    });
    const twentyFour = goldQuote({
      netWeight: 1,
      purity: "24",
      pricePerGram: 4_500_000,
      makingChargeType: "percent",
      makingChargeValue: 0,
      profitPercent: 0,
      vatPercent: 0,
    });
    expect(twentyFour.metal).toBe(6_000_000);
    expect(eighteen.metal).toBe(4_500_000);
  });
});

function product(overrides: Partial<PosProduct>): PosProduct {
  return {
    key: "p1",
    id: "p1",
    name: "اسپرسو",
    sku: "101",
    price: 85_000,
    category: "قهوه",
    barcode: null,
    imageMediaId: null,
    imageUrl: null,
    kind: "menu",
    hasOptions: false,
    quantity: null,
    unit: null,
    subUnit: null,
    conversionFactor: null,
    attributes: [],
    batches: [],
    modifierGroups: [],
    weight: null,
    warrantyMonths: null,
    stockNumber: null,
    sellableQuantity: null,
    consigned: false,
    vatPercent: 9,
    ...overrides,
  };
}

describe("catalogue filtering", () => {
  const rows = [
    product({}),
    product({ key: "p2", id: "p2", name: "لاته", sku: "102", category: "قهوه" }),
    product({ key: "p3", id: "p3", name: "چای", sku: "۲۰۱", category: "دمنوش" }),
  ];

  it("filters by category and by a Persian-digit code", () => {
    expect(filterProducts(rows, { category: "قهوه", query: "" })).toHaveLength(2);
    expect(filterProducts(rows, { category: "همه", query: "۲۰۱" })[0]?.name).toBe("چای");
  });

  it("normalises Arabic yeh/kaf and collapses whitespace", () => {
    const row = product({ name: "كيك  شکلاتي", sku: "c1" });
    expect(filterProducts([row], { category: "همه", query: "کیک شکلاتی" })).toHaveLength(1);
  });
});

describe("cartTotals NaN safety and eligible order-discount base", () => {
  it("guards against NaN and Infinity discount values without poisoning totals", () => {
    const lines = [{ unitPrice: 100_000, quantity: 2, discount: 0, vatPercent: 0 }];
    expect(cartTotals(lines, { type: "percent", value: Number.NaN }).orderDiscount).toBe(0);
    expect(cartTotals(lines, { type: "amount", value: Number.NaN }).total).toBe(200_000);
    expect(cartTotals(lines, { type: "amount", value: Number.POSITIVE_INFINITY }).orderDiscount).toBe(0);
    expect(cartTotals(lines, { type: "percent", value: Number.POSITIVE_INFINITY }).total).toBe(200_000);
  });

  it("computes and caps order discounts strictly against eligible lines (excluding gold / size_pack)", () => {
    const mixed = [
      { unitPrice: 500_000, quantity: 1, discount: 0, vatPercent: 0, orderDiscountEligible: false },
      { unitPrice: 100_000, quantity: 1, discount: 0, vatPercent: 0, orderDiscountEligible: true },
    ];
    // Fixed discount larger than eligible subtotal caps to eligible subtotal (100,000), never eating into ineligible lines
    const fixed = cartTotals(mixed, { type: "amount", value: 250_000 });
    expect(fixed.orderDiscount).toBe(100_000);
    expect(fixed.total).toBe(500_000);

    // Percent discount applies only to eligible lines
    const pct = cartTotals(mixed, { type: "percent", value: 10 });
    expect(pct.orderDiscount).toBe(10_000);
    expect(pct.total).toBe(590_000);
  });
});
