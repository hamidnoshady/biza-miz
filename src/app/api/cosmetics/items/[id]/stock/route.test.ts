import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setStockSalePriceWithHistoryMock = vi.fn();
const receiveStockMock = vi.fn();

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
  getItem: vi.fn().mockResolvedValue({ id: "item-2", locationId: "loc-1" }),
}));
vi.mock("@/lib/cosmetics-service", () => ({
  receiveStock: (...args: unknown[]) => receiveStockMock(...args),
}));
vi.mock("@/lib/stock-sale-price-service", () => ({
  setStockSalePriceWithHistory: (...args: unknown[]) => setStockSalePriceWithHistoryMock(...args),
}));
vi.mock("@/lib/item-audit-service", () => ({
  recordItemEvent: vi.fn(),
}));

import { POST } from "./route";

describe("POST /api/cosmetics/items/[id]/stock", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setStockSalePriceWithHistoryMock.mockResolvedValue({
      stock: { itemId: "item-2", unitPrice: 1_800_000 },
      previousPrice: 1_500_000,
      changed: true,
    });
  });

  it("writes shelf sale price through transactional setStockSalePriceWithHistory", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/cosmetics/items/item-2/stock", {
        method: "POST",
        body: JSON.stringify({ unitPrice: 1_800_000 }),
      }),
      { params: Promise.resolve({ id: "item-2" }) },
    );

    expect(res.status).toBe(200);
    expect(setStockSalePriceWithHistoryMock).toHaveBeenCalledWith({
      businessId: "biz-1",
      locationId: "loc-1",
      itemId: "item-2",
      unitPrice: 1_800_000,
      actorId: "user-1",
    });
  });
});
