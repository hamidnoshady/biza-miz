import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { requireAnyPermission } from "@/lib/auth";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { patchProductItem } from "@/lib/product-item-edit-service";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { EMBEDDED_MEDIA_MESSAGE } from "@/lib/embedded-media-guard";
import { PATCH } from "./route";

vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requireAnyPermission: vi.fn() }));
vi.mock("@/lib/industry-guard", () => ({ getBusinessIndustry: vi.fn() }));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/product-item-edit-service", () => ({ patchProductItem: vi.fn() }));

const session = { businessId: "business", sub: "user-1" };
const id = "00000000-0000-4000-8000-000000000001";
const context = { params: Promise.resolve({ id }) };
const request = (body: unknown = { name: "کالا" }, headers?: Record<string, string>) => new NextRequest(`http://localhost/api/products/items/${id}/meta`, {
  method: "PATCH", body: JSON.stringify(body), headers,
});

const membership = (...permissions: Permission[]) => ({
  permissions: new Set(permissions),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireAnyPermission).mockResolvedValue({ session, membership: membership(PERMISSIONS.menuEdit), error: null } as never);
  vi.mocked(getBusinessIndustry).mockResolvedValue("accessories");
  vi.mocked(resolveActiveLocation).mockResolvedValue({ id: "branch" } as never);
  vi.mocked(patchProductItem).mockResolvedValue({ item: { id } } as never);
});

describe("product metadata mutation permissions", () => {
  it("requires menu.edit alone and never blanks omitted numeric fields on a quick edit", async () => {
    expect((await PATCH(request(), context)).status).toBe(200);
    expect(requireAnyPermission).toHaveBeenCalledOnce();
    expect(patchProductItem).toHaveBeenCalledWith(
      { businessId: "business", locationId: "branch", industry: "accessories", userId: "user-1" }, id, { name: "کالا" }, [],
    );
  });
  it("rejects a stale branch header with branch_changed and leaks no write", async () => {
    const response = await PATCH(request({ name: "کالا" }, { "x-product-location-id": "other-branch" }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "branch_changed" });
    expect(patchProductItem).not.toHaveBeenCalled();
    expect((await PATCH(request({ name: "کالا" }, { "x-product-location-id": "branch" }), context)).status).toBe(200);
  });
  it("rejects an oversized metadata payload with 413 before field parsing", async () => {
    const response = await PATCH(request({ name: "x".repeat(129 * 1024) }), context);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large" });
    expect(patchProductItem).not.toHaveBeenCalled();
  });
  it.each(["jewelry", "watch", "automotive"] as const)("allows %s model content but not stock-specific fields", async (industry) => {
    vi.mocked(getBusinessIndustry).mockResolvedValue(industry);
    vi.mocked(requireAnyPermission).mockResolvedValue({
      session,
      membership: membership(industry === "automotive" ? PERMISSIONS.vehiclesEdit : PERMISSIONS.menuEdit),
      error: null,
    } as never);
    expect((await PATCH(request({ taxSalePercent: "9", shortDescription: "متن" }), context)).status).toBe(200);
    expect((await PATCH(request({ reorderReminderQty: 3 }), context)).status).toBe(400);
    expect(patchProductItem).toHaveBeenCalledOnce();
  });
  it("requires vehicles.edit rather than menu.edit for automotive edits", async () => {
    vi.mocked(getBusinessIndustry).mockResolvedValue("automotive");
    expect((await PATCH(request(), context)).status).toBe(403);
    expect(patchProductItem).not.toHaveBeenCalled();
  });
  it("rejects a menu item or a product in another branch", async () => {
    vi.mocked(getBusinessIndustry).mockResolvedValueOnce("food_service");
    expect((await PATCH(request(), context)).status).toBe(403);
    expect(patchProductItem).not.toHaveBeenCalled();
    vi.mocked(patchProductItem).mockResolvedValueOnce({ error: "item_not_found" });
    expect((await PATCH(request(), context)).status).toBe(404);
  });
  it("refuses a missing edit permission before reading or writing", async () => {
    vi.mocked(requireAnyPermission).mockResolvedValue({ session, membership: membership(), error: null } as never);
    expect((await PATCH(request(), context)).status).toBe(403);
    expect(resolveActiveLocation).not.toHaveBeenCalled();
    expect(patchProductItem).not.toHaveBeenCalled();
  });
  it("refuses an embedded file with the guard's own message, so the editor never shows the generic fallback (GH #1567 F5)", async () => {
    const tiny = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
    for (const body of [{ name: tiny }, { longDescription: `<p>متن</p><img src=\"${tiny}\">` }]) {
      const response = await PATCH(request(body), context);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "embedded_media", field: Object.keys(body)[0], message: EMBEDDED_MEDIA_MESSAGE });
    }
    expect(patchProductItem).not.toHaveBeenCalled();
  });
  it("normalises an empty arrival date and rejects a malformed one", async () => {
    expect((await PATCH(request({ arrivalDate: "" }), context)).status).toBe(200);
    expect(vi.mocked(patchProductItem).mock.calls[0][2]).toMatchObject({ arrivalDate: null });
    for (const bad of ["1405/09/25", "2026-02-31", 20261217]) {
      const response = await PATCH(request({ arrivalDate: bad }), context);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_arrival_date" });
    }
  });
  it("rejects malformed flags, invalid numbers, bad images and price-only writes", async () => {
    for (const body of [null, { isActive: "false" }, { conversionFactor: 0 }, { taxSalePercent: 101 },
      { leadTimeDays: 0.2 }, { imageMediaId: "bad" }, { salePriceRial: 5000 }]) {
      expect((await PATCH(request(body), context)).status).toBe(400);
    }
    expect(patchProductItem).not.toHaveBeenCalled();
  });
  it("only accepts variant identity, active and image changes, not inline prices", async () => {
    const variant = { id: "00000000-0000-4000-8000-000000000003", isActive: false, sku: "child", imageMediaId: null };
    expect((await PATCH(request({ variants: [{ ...variant, salePriceRial: 0 }] }), context)).status).toBe(200);
    expect(vi.mocked(patchProductItem).mock.calls[0][3]).toEqual([variant]);
  });
});
