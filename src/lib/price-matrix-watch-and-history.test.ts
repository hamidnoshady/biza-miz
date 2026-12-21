import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INDUSTRIES } from "./industries";
import { isPriceMatrixIndustry, isProductWorkspaceIndustry } from "./product-workspace";

const clientQueryMock = vi.fn();
const withTenantTransactionMock = vi.fn();
const setUnitPriceMock = vi.fn();
const recordPriceHistoryMock = vi.fn();
const recordItemEventMock = vi.fn();
const getItemMock = vi.fn();
const resolveActiveLocationMock = vi.fn();
const requireIndustryForApiMock = vi.fn();

vi.mock("./auth", () => ({
  withTenantScope: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("./db", () => ({
  query: vi.fn(),
  withTenantTransaction: (...args: unknown[]) => withTenantTransactionMock(...args),
}));
vi.mock("./items-service", () => ({
  createItem: vi.fn(),
  createVariantChild: vi.fn(),
  getItem: (...args: unknown[]) => getItemMock(...args),
}));
vi.mock("./accessories-service", () => ({
  listVariantBoard: vi.fn(),
  receiveStock: vi.fn(),
  sellVariant: vi.fn(),
  setInitialUnitCost: vi.fn(),
  setUnitPrice: (...args: unknown[]) => setUnitPriceMock(...args),
}));
vi.mock("./item-audit-service", () => ({
  recordItemEvent: (...args: unknown[]) => recordItemEventMock(...args),
}));
vi.mock("./price-history", () => ({
  recordPriceHistory: (...args: unknown[]) => recordPriceHistoryMock(...args),
}));
vi.mock("./setup-state", () => ({
  resolveActiveLocation: (...args: unknown[]) => resolveActiveLocationMock(...args),
}));
vi.mock("./industry-guard", () => ({
  requireIndustryForApi: (...args: unknown[]) => requireIndustryForApiMock(...args),
}));

import { tradeGoodsItemStockPost } from "./trade-goods-routes";

describe("price matrix industry policy & transactional trade-goods price history", () => {
  const fakeClient = { query: clientQueryMock };

  beforeEach(() => {
    vi.resetAllMocks();
    requireIndustryForApiMock.mockResolvedValue(null);
    resolveActiveLocationMock.mockResolvedValue({ id: "loc-1" });
    getItemMock.mockResolvedValue({ id: "item-1", locationId: "loc-1" });
    setUnitPriceMock.mockResolvedValue({ itemId: "item-1", unitPrice: 2_500_000 });
    recordPriceHistoryMock.mockResolvedValue(undefined);
    recordItemEventMock.mockResolvedValue(undefined);
    withTenantTransactionMock.mockImplementation(
      async (_bizId: string, fn: (client: unknown) => Promise<unknown>) => fn(fakeClient),
    );
  });

  it("admits watch plus the six variant-workspace trades to the shared price matrix while keeping requireProductWorkspace strict", () => {
    expect(isPriceMatrixIndustry("watch")).toBe(true);
    expect(isProductWorkspaceIndustry("watch")).toBe(false);
    for (const industry of INDUSTRIES) {
      if (isProductWorkspaceIndustry(industry) || industry === "watch") {
        expect(isPriceMatrixIndustry(industry)).toBe(true);
      } else {
        expect(isPriceMatrixIndustry(industry)).toBe(false);
      }
    }
  });

  it("records immutable product_price_history transactionally with FOR UPDATE when tradeGoodsItemStockPost changes a sale price", async () => {
    clientQueryMock.mockResolvedValueOnce({ rows: [{ unit_price: "2000000" }] });
    const handler = tradeGoodsItemStockPost("wholesale", async () => ({
      session: { businessId: "biz-1", locationId: "loc-1", sub: "user-1" } as never,
      error: null,
    }));

    const res = await handler(
      new NextRequest("http://localhost/api/wholesale/items/item-1/stock", {
        method: "POST",
        body: JSON.stringify({ unitPrice: 2_500_000 }),
      }),
      { params: Promise.resolve({ id: "item-1" }) },
    );

    expect(res.status).toBe(200);
    expect(withTenantTransactionMock).toHaveBeenCalledTimes(1);
    expect(String(clientQueryMock.mock.calls[0][0])).toContain("FOR UPDATE");
    expect(setUnitPriceMock).toHaveBeenCalledWith("item-1", 2_500_000, fakeClient);
    expect(recordPriceHistoryMock).toHaveBeenCalledWith([
      {
        businessId: "biz-1",
        locationId: "loc-1",
        itemId: "item-1",
        priceKind: "sale",
        oldPrice: 2_000_000,
        newPrice: 2_500_000,
        source: "manual",
        actorId: "user-1",
      },
    ]);
    expect(recordItemEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "item.price_changed",
        payload: { oldPrice: 2_000_000, unitPrice: 2_500_000 },
      }),
      fakeClient,
    );
  });
});
