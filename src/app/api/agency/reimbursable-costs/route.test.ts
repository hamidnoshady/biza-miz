import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { PERMISSIONS } from "@/lib/permissions";
import { AgencyReimbursableCostError } from "@/lib/agency-reimbursable-cost-service";
import { GET as list, POST } from "./route";
import { DELETE, GET as detail, PATCH } from "./[id]/route";

const m = vi.hoisted(() => ({ permission: vi.fn(), list: vi.fn(), load: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requirePermission: m.permission, withTenantScope: (fn: unknown) => fn }));
vi.mock("@/lib/agency-reimbursable-cost-service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/agency-reimbursable-cost-service")>(),
  listAgencyReimbursableCosts: m.list,
  loadAgencyReimbursableCost: m.load,
  createAgencyReimbursableCost: m.create,
  updateAgencyReimbursableCost: m.update,
  deleteAgencyReimbursableCost: m.remove,
}));

const businessId = "11111111-1111-4111-8111-111111111111";
const foreignId = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const context = { params: Promise.resolve({ id }) };
const request = (method = "GET") => new NextRequest(`http://test/api/agency/reimbursable-costs?businessId=${foreignId}`, { method });
const denied = () => ({ error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });

beforeEach(() => {
  vi.resetAllMocks();
  m.permission.mockImplementation(async (permission) => permission === PERMISSIONS.ledgerView
    ? { session: { businessId }, error: null }
    : denied());
});

describe("reimbursable cost authorization", () => {
  it("allows the ledger reader and always scopes reads to their current business", async () => {
    m.list.mockResolvedValue([{ id }]);
    m.load.mockResolvedValue({ id });
    expect(await (await list(request())).json()).toEqual({ costs: [{ id }] });
    expect(await (await detail(request(), context)).json()).toEqual({ cost: { id } });
    expect(m.list).toHaveBeenCalledWith(businessId, expect.anything());
    expect(m.load).toHaveBeenCalledWith(businessId, id);
    expect(m.permission.mock.calls).toEqual([[PERMISSIONS.ledgerView], [PERMISSIONS.ledgerView]]);
  });

  it("does not touch costs when ledger read access is absent", async () => {
    m.permission.mockImplementation(async () => denied());
    expect((await list(request())).status).toBe(403);
    expect((await detail(request(), context)).status).toBe(403);
    expect(m.list).not.toHaveBeenCalled();
    expect(m.load).not.toHaveBeenCalled();
  });

  it("does not let a read-only ledger member create, edit or delete a cost", async () => {
    expect((await POST(request("POST"))).status).toBe(403);
    expect((await PATCH(request("PATCH"), context)).status).toBe(403);
    expect((await DELETE(request("DELETE"), context)).status).toBe(403);
    expect(m.permission.mock.calls).toEqual(Array.from({ length: 3 }, () => [PERMISSIONS.financeExpensesManage]));
    expect(m.create).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("returns the existing 403 for non-agency businesses and no detail for an absent tenant row", async () => {
    m.list.mockRejectedValueOnce(new AgencyReimbursableCostError("not_agency"));
    m.load.mockRejectedValueOnce(new AgencyReimbursableCostError("not_agency")).mockResolvedValueOnce(null);
    for (const response of [await list(request()), await detail(request(), context)]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "not_agency" });
    }
    const missing = await detail(request(), context);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "cost_not_found" });
  });
});
