import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMemberMock = vi.fn();
const requirePermissionMock = vi.fn();
const getSettingMock = vi.fn();
const setSettingMock = vi.fn();
const queryMock = vi.fn();
const withTenantTransactionMock = vi.fn(async (_bizId: string, fn: () => Promise<unknown>) => fn());

vi.mock("@/lib/auth", () => ({
  withTenantScope: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  requireMember: () => requireMemberMock(),
  requirePermission: (perm: string) => requirePermissionMock(perm),
}));
vi.mock("@/lib/settings", () => ({
  SETTING_KEYS: { posDiscountPresets: "pos.discount_presets" },
  getSetting: (...args: unknown[]) => getSettingMock(...args),
  setSetting: (...args: unknown[]) => setSettingMock(...args),
}));
vi.mock("@/lib/db", () => ({
  query: (...args: unknown[]) => queryMock(...args),
  withTenantTransaction: (bizId: string, fn: () => Promise<unknown>) => withTenantTransactionMock(bizId, fn),
}));

import { GET, PUT } from "./route";

const SESSION = { businessId: "biz-1", locationId: "loc-1", sub: "user-1" };

describe("/api/settings/pos-discounts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireMemberMock.mockResolvedValue({ session: SESSION, error: null });
    requirePermissionMock.mockResolvedValue({ session: SESSION, error: null });
    getSettingMock.mockResolvedValue(null);
    setSettingMock.mockResolvedValue(undefined);
    queryMock.mockResolvedValue({ rows: [] });
    withTenantTransactionMock.mockImplementation(async (_bizId: string, fn: () => Promise<unknown>) => fn());
  });

  it("GET returns seeded defaults [0,5,10]% for any active member when unconfigured", async () => {
    const res = await GET(new NextRequest("http://localhost/api/settings/pos-discounts"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.presets.map((p: { value: number }) => p.value)).toEqual([0, 5, 10]);
  });

  it("PUT enforces settings.manage, validates presets, persists Rial amounts, and writes audit_log", async () => {
    requirePermissionMock.mockResolvedValueOnce({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    });
    const denied = await PUT(
      new NextRequest("http://localhost/api/settings/pos-discounts", {
        method: "PUT",
        body: JSON.stringify({ presets: [] }),
      }),
    );
    expect(denied.status).toBe(403);

    const dup = await PUT(
      new NextRequest("http://localhost/api/settings/pos-discounts", {
        method: "PUT",
        body: JSON.stringify({
          presets: [
            { kind: "percent", value: 5 },
            { kind: "percent", value: 5 },
          ],
        }),
      }),
    );
    expect(dup.status).toBe(400);

    const ok = await PUT(
      new NextRequest("http://localhost/api/settings/pos-discounts", {
        method: "PUT",
        body: JSON.stringify({
          presets: [
            { kind: "percent", value: 15 },
            { kind: "amount", value: 500_000 },
          ],
        }),
      }),
    );
    expect(ok.status).toBe(200);
    expect(setSettingMock).toHaveBeenCalledWith("biz-1", "pos.discount_presets", {
      presets: [
        { id: "preset-percent-15", kind: "percent", value: 15 },
        { id: "preset-amount-500000", kind: "amount", value: 500_000 },
      ],
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("settings.pos_discount_presets.updated"),
      expect.any(Array),
    );
  });
});
