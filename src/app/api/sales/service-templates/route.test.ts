import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { requirePermissions } from "@/lib/auth";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { createServiceTemplate, getServiceTemplate, listServiceTemplates, updateServiceTemplate } from "@/lib/product-service-templates";
import { resolveActiveLocation } from "@/lib/setup-state";
import { GET, POST } from "./route";
import { GET as GET_DETAIL, PUT } from "./[id]/route";

vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requirePermissions: vi.fn() }));
vi.mock("@/lib/industry-guard", () => ({ getBusinessIndustry: vi.fn() }));
vi.mock("@/lib/product-service-templates", () => ({
  createServiceTemplate: vi.fn(), getServiceTemplate: vi.fn(), listServiceTemplates: vi.fn(), updateServiceTemplate: vi.fn(),
}));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));

const id = "00000000-0000-4000-8000-000000000001";
const context = { params: Promise.resolve({ id }) };
const scope = { businessId: "business", locationId: "branch", userId: "actor" };
const input = { name: "پشتیبانی", kind: "retainer", description: null, priceRial: "9223372036854775807", isActive: true } as const;
const request = (method = "GET", branch?: string, body: unknown = input) => new NextRequest(
  "http://localhost/api/sales/service-templates",
  {
    method,
    headers: branch ? { "x-product-location-id": branch } : {},
    body: method === "GET" ? undefined : JSON.stringify(body),
  },
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requirePermissions).mockResolvedValue({ session: { businessId: "business", sub: "actor" }, error: null } as never);
  vi.mocked(getBusinessIndustry).mockResolvedValue("service_saas");
  vi.mocked(resolveActiveLocation).mockResolvedValue({ id: "branch" } as never);
  vi.mocked(listServiceTemplates).mockResolvedValue([{ id, ...input }]);
  vi.mocked(createServiceTemplate).mockResolvedValue({ id, ...input });
  vi.mocked(getServiceTemplate).mockResolvedValue(null);
  vi.mocked(updateServiceTemplate).mockResolvedValue(null);
});

describe("service template catalogue authorization", () => {
  it.each(["service_saas", "architecture_construction", "advertising_agency"] as const)("lists %s templates from the resolved branch", async (industry) => {
    vi.mocked(getBusinessIndustry).mockResolvedValue(industry);
    expect((await GET(request())).status).toBe(200);
    expect(requirePermissions).toHaveBeenCalledWith(PERMISSIONS.ordersView);
    expect(listServiceTemplates).toHaveBeenCalledWith(scope);
  });

  it("does not grant a writer permission without orders.view and orders.create", async () => {
    vi.mocked(requirePermissions).mockResolvedValue({ session: null, error: NextResponse.json({}, { status: 403 }) });
    expect((await POST(request("POST", "branch"))).status).toBe(403);
    expect(requirePermissions).toHaveBeenCalledWith(PERMISSIONS.ordersView, PERMISSIONS.ordersCreate);
    expect(createServiceTemplate).not.toHaveBeenCalled();
  });

  it("fails closed for other industries and unpinned or changed branches", async () => {
    vi.mocked(getBusinessIndustry).mockResolvedValueOnce("food_service");
    expect((await GET(request())).status).toBe(403);
    expect(listServiceTemplates).not.toHaveBeenCalled();
    const missingBranchPin = await POST(request("POST"));
    expect(missingBranchPin.status).toBe(409);
    expect((await PUT(request("PUT", "other-branch"), context)).status).toBe(409);
    expect(createServiceTemplate).not.toHaveBeenCalled();
    expect(updateServiceTemplate).not.toHaveBeenCalled();
  });

  it("normalizes a create without losing Rial precision and rejects invalid input before writing", async () => {
    expect((await POST(request("POST", "branch", { ...input, name: ` ${input.name} ` }))).status).toBe(201);
    expect(createServiceTemplate).toHaveBeenCalledWith(scope, input);
    for (const bad of [{ ...input, priceRial: 50 }, { ...input, priceRial: "9223372036854775808" }, { ...input, kind: "product" }]) {
      expect((await POST(request("POST", "branch", bad))).status).toBe(400);
    }
    expect(createServiceTemplate).toHaveBeenCalledOnce();
  });

  it("returns not found for malformed ids and ids absent in the active branch", async () => {
    expect((await GET_DETAIL(request(), { params: Promise.resolve({ id: "bad" }) })).status).toBe(404);
    expect(getServiceTemplate).not.toHaveBeenCalled();
    expect((await GET_DETAIL(request(), context)).status).toBe(404);
    expect(getServiceTemplate).toHaveBeenCalledWith(scope, id);
    expect((await PUT(request("PUT", "branch"), context)).status).toBe(404);
    expect(updateServiceTemplate).toHaveBeenCalledWith(scope, id, input);
  });
});
