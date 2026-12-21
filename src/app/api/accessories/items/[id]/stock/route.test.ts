import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setStockSalePriceWithHistoryMock = vi.fn();
const receiveStockMock = vi.fn();
const setInitialUnitCostMock = vi.fn();

vi.mock("@/lib/auth", () => ({
  withTenantScope: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  requirePermission: vi.fn().mockResolvedValue({
    session: { businessId: "biz-1", locationId: "loc-1", sub: "user-1" },
    error: null,
  }),
}));
vi.mock("@/lib/industry-guard", () => ({
  requireIndustryForApi: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/setup-state", () => ({
  resolveActiveLocation: vi.fn().mockResolvedValue({ id: "loc-1" }),
}));
vi.mock("@/lib/items-service", () => ({
  getItem: vi.fn().mockResolvedValue({ id: "item-1", locationId: "loc-1" }),
}));
vi.mock("@/lib/accessories-service", () => ({
  receiveStock: (...args: unknown[]) => receiveStockMock(...args),
  setInitialUnitCost: (...args: unknown[]) => setInitialUnitCostMock(...args),
}));
vi.mock("@/lib/stock-sale-price-service", () => ({
  setStockSalePriceWithHistory: (...args: unknown[]) => setStockSalePriceWithHistoryMock(...args),
}));
vi.mock("@/lib/item-audit-service", () => ({
  recordItemEvent: vi.fn(),
}));

import { POST } from "./route";

describe("POST /api/accessories/items/[id]/stock", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setStockSalePriceWithHistoryMock.mockResolvedValue({
      stock: { itemId: "item-1", unitPrice: 3_500_000 },
      previousPrice: 3_000_000,
      changed: true,
    });
  });

  it("writes shelf sale price through transactional setStockSalePriceWithHistory", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/accessories/items/item-1/stock", {
        method: "POST",
        body: JSON.stringify({ unitPrice: 3_500_000 }),
      }),
      { params: Promise.resolve({ id: "item-1" }) },
    );

    expect(res.status).toBe(200);
    expect(setStockSalePriceWithHistoryMock).toHaveBeenCalledWith({
      businessId: "biz-1",
      locationId: "loc-1",
      itemId: "item-1",
      unitPrice: 3_500_000,
      actorId: "user-1",
    });
  });
});
