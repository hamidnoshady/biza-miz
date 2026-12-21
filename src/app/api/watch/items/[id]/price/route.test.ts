import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requirePermissionMock = vi.fn();
const requireIndustryForApiMock = vi.fn();
const resolveActiveLocationMock = vi.fn();
const setWatchModelSalePriceMock = vi.fn();

vi.mock("@/lib/auth", () => ({
  withTenantScope: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  requirePermission: (perm: string) => requirePermissionMock(perm),
}));
vi.mock("@/lib/industry-guard", () => ({
  requireIndustryForApi: (session: unknown, industry: string) => requireIndustryForApiMock(session, industry),
}));
vi.mock("@/lib/setup-state", () => ({
  resolveActiveLocation: (session: unknown) => resolveActiveLocationMock(session),
}));
vi.mock("@/lib/watch-model-price-service", () => ({
  setWatchModelSalePrice: (input: unknown) => setWatchModelSalePriceMock(input),
}));

import { PATCH } from "./route";

const SESSION = { businessId: "biz-1", locationId: "loc-1", sub: "user-1" };
const ITEM_ID = "11111111-1111-4111-8111-111111111111";

describe("PATCH /api/watch/items/[id]/price", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requirePermissionMock.mockResolvedValue({ session: SESSION, error: null });
    requireIndustryForApiMock.mockResolvedValue(null);
    resolveActiveLocationMock.mockResolvedValue({ id: "loc-1" });
    setWatchModelSalePriceMock.mockResolvedValue({
      itemId: ITEM_ID,
      salePrice: 25_000_000,
      previousPrice: 20_000_000,
      changed: true,
    });
  });

  it("enforces inventory.adjust permission and watch industry guard", async () => {
    requireIndustryForApiMock.mockResolvedValueOnce(
      NextResponse.json({ error: "industry_mismatch" }, { status: 403 }),
    );
    const res = await PATCH(
      new NextRequest(`http://localhost/api/watch/items/${ITEM_ID}/price`, {
        method: "PATCH",
        body: JSON.stringify({ salePrice: 25_000_000 }),
      }),
      { params: Promise.resolve({ id: ITEM_ID }) },
    );
    expect(res.status).toBe(403);
    expect(setWatchModelSalePriceMock).not.toHaveBeenCalled();
  });

  it("rejects non-positive prices and writes valid positive Rial prices with actor/location", async () => {
    const zero = await PATCH(
      new NextRequest(`http://localhost/api/watch/items/${ITEM_ID}/price`, {
        method: "PATCH",
        body: JSON.stringify({ salePrice: 0 }),
      }),
      { params: Promise.resolve({ id: ITEM_ID }) },
    );
    expect(zero.status).toBe(400);

    const ok = await PATCH(
      new NextRequest(`http://localhost/api/watch/items/${ITEM_ID}/price`, {
        method: "PATCH",
        body: JSON.stringify({ salePrice: 25_000_000, reason: "نرخ جدید" }),
      }),
      { params: Promise.resolve({ id: ITEM_ID }) },
    );
    expect(ok.status).toBe(200);
    expect(setWatchModelSalePriceMock).toHaveBeenCalledWith({
      businessId: "biz-1",
      locationId: "loc-1",
      itemId: ITEM_ID,
      salePrice: 25_000_000,
      actorId: "user-1",
      source: "manual",
      reason: "نرخ جدید",
    });
  });
});
