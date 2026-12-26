import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { requireMember, requirePermission } from "@/lib/auth";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { patchProductItem } from "@/lib/product-item-edit-service";
import { PERMISSIONS } from "@/lib/permissions";
import { EMBEDDED_MEDIA_MESSAGE } from "@/lib/embedded-media-guard";
import { PATCH } from "./route";

vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requireMember: vi.fn(), requirePermission: vi.fn() }));
vi.mock("@/lib/industry-guard", () => ({ getBusinessIndustry: vi.fn() }));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/product-item-edit-service", () => ({ patchProductItem: vi.fn() }));

const session = { businessId: "business" };
const id = "00000000-0000-4000-8000-000000000001";
const context = { params: Promise.resolve({ id }) };
const request = (body: unknown = { name: "کالا" }) => new NextRequest(`http://localhost/api/products/items/${id}/meta`, {
  method: "PATCH", body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireMember).mockResolvedValue({ session, error: null } as never);
  vi.mocked(requirePermission).mockResolvedValue({ session, error: null } as never);
  vi.mocked(getBusinessIndustry).mockResolvedValue("accessories");
  vi.mocked(resolveActiveLocation).mockResolvedValue({ id: "branch" } as never);
  vi.mocked(patchProductItem).mockResolvedValue({ item: { id } } as never);
});

describe("product metadata mutation permissions", () => {
  it("requires menu.edit alone and never blanks omitted numeric fields on a quick edit", async () => {
    expect((await PATCH(request(), context)).status).toBe(200);
    expect(vi.mocked(requirePermission).mock.calls.map(([permission]) => permission)).toEqual([PERMISSIONS.menuEdit]);
    expect(patchProductItem).toHaveBeenCalledWith(
      { businessId: "business", locationId: "branch", industry: "accessories" }, id, { name: "کالا" }, [],
    );
  });
  it.each(["jewelry", "watch", "automotive"] as const)("allows %s model content but not stock-specific fields", async (industry) => {
    vi.mocked(getBusinessIndustry).mockResolvedValue(industry);
    expect((await PATCH(request({ taxSalePercent: "9", shortDescription: "متن" }), context)).status).toBe(200);
    expect(requirePermission).toHaveBeenCalledWith(industry === "automotive" ? PERMISSIONS.vehiclesEdit : PERMISSIONS.menuEdit);
    expect((await PATCH(request({ reorderReminderQty: 3 }), context)).status).toBe(400);
    expect(patchProductItem).toHaveBeenCalledOnce();
  });
  it("rejects a menu item or a product in another branch", async () => {
    vi.mocked(getBusinessIndustry).mockResolvedValueOnce("food_service");
    expect((await PATCH(request(), context)).status).toBe(403);
    expect(patchProductItem).not.toHaveBeenCalled();
    vi.mocked(patchProductItem).mockResolvedValueOnce({ error: "item_not_found" });
    expect((await PATCH(request(), context)).status).toBe(404);
  });
  it("refuses a missing edit permission before reading or writing", async () => {
    vi.mocked(requirePermission).mockResolvedValue({ session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as never);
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
