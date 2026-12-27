import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { requireAnyPermission } from "@/lib/auth";
import { replaceProductItemMedia } from "@/lib/product-item-edit-service";
import { MAX_PRODUCT_GALLERY_MEDIA } from "@/lib/product-input";
import { productItemEditContext } from "../edit-context";
import { PUT } from "./route";

vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requireAnyPermission: vi.fn() }));
vi.mock("../edit-context", () => ({ productItemEditContext: vi.fn() }));
vi.mock("@/lib/product-item-edit-service", () => ({ replaceProductItemMedia: vi.fn() }));

const scope = { businessId: "business", locationId: "branch", industry: "watch", userId: "user-1" } as const;
const id = "00000000-0000-4000-8000-000000000001";
const first = "aaaaaaaa-0000-4000-8000-000000000002";
const second = "00000000-0000-4000-8000-000000000003";
const send = (body: unknown, headers?: Record<string, string>) => PUT(new NextRequest(`http://localhost/api/products/items/${id}/media`, {
  method: "PUT", body: JSON.stringify(body), headers,
}), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireAnyPermission).mockResolvedValue({
    session: { businessId: "business", sub: "user-1" },
    membership: { permissions: new Set() },
    error: null,
  } as never);
  vi.mocked(productItemEditContext).mockResolvedValue({ id, scope });
  vi.mocked(replaceProductItemMedia).mockResolvedValue({ item: null, coverMediaId: null, galleryMediaIds: [] });
});

describe("PUT product media", () => {
  it("sends an ordered, deduplicated replacement to one scoped operation", async () => {
    expect((await send({ coverMediaId: second, galleryMediaIds: [first, second, first.toUpperCase()] })).status).toBe(200);
    expect(replaceProductItemMedia).toHaveBeenCalledOnce();
    expect(replaceProductItemMedia).toHaveBeenCalledWith(scope, id, second, [first, second]);
  });
  it("accepts explicit clearing but never treats malformed or partial input as deletion", async () => {
    for (const input of [null, {}, { coverMediaId: null }, { galleryMediaIds: [] }, { coverMediaId: "x", galleryMediaIds: [] },
      { coverMediaId: null, galleryMediaIds: [null] }, { coverMediaId: null, galleryMediaIds: Array(MAX_PRODUCT_GALLERY_MEDIA + 1).fill(first) }]) {
      expect((await send(input)).status).toBe(400);
    }
    expect(replaceProductItemMedia).not.toHaveBeenCalled();
    expect((await send({ coverMediaId: null, galleryMediaIds: [] })).status).toBe(200);
    expect(replaceProductItemMedia).toHaveBeenCalledWith(scope, id, null, []);
  });
  it("preserves denial and does not dispatch any media writes", async () => {
    vi.mocked(productItemEditContext).mockResolvedValue({ error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });
    expect((await send({ coverMediaId: first, galleryMediaIds: [] })).status).toBe(403);
    expect(replaceProductItemMedia).not.toHaveBeenCalled();
  });
  it("rejects a stale branch header with branch_changed and does not dispatch", async () => {
    const body = { coverMediaId: first, galleryMediaIds: [] };
    const response = await send(body, { "x-product-location-id": "other-branch" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "branch_changed" });
    expect(replaceProductItemMedia).not.toHaveBeenCalled();
    expect((await send(body, { "x-product-location-id": "branch" })).status).toBe(200);
  });
  it("rejects an oversized media payload with 413 before validation", async () => {
    const response = await send({ coverMediaId: null, galleryMediaIds: [], pad: "x".repeat(17 * 1024) });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large" });
    expect(replaceProductItemMedia).not.toHaveBeenCalled();
  });
  it("distinguishes a missing product from an invalid asset without disclosing other tenants", async () => {
    vi.mocked(replaceProductItemMedia).mockResolvedValueOnce({ error: "item_not_found" }).mockResolvedValueOnce({ error: "invalid_media_asset" });
    const body = { coverMediaId: first, galleryMediaIds: [] };
    expect((await send(body)).status).toBe(404);
    expect((await send(body)).status).toBe(400);
  });
});
