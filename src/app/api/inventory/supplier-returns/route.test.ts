import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requirePermission } from "@/lib/auth";
import { query } from "@/lib/db";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({ requirePermission: vi.fn(), withTenantScope: (handler: unknown) => handler }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), getPool: vi.fn() }));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/supplier-return-service", () => ({ createSupplierReturn: vi.fn() }));

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = { businessId: "business", sub: "member" };
const read = (value = id) => GET(new NextRequest(`https://example.test/api/inventory/supplier-returns?id=${value}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requirePermission).mockResolvedValue({ session, error: null } as never);
  vi.mocked(resolveActiveLocation).mockResolvedValue({ id: "branch" } as never);
});

describe("GET supplier return owner", () => {
  it("only resolves an inventory viewer's active branch and business", async () => {
    const supplierReturn = { id, purchase_id: "purchase", reason: "damaged", total_value_rial: "25000" };
    vi.mocked(query).mockResolvedValue({ rows: [supplierReturn] } as never);
    expect(await (await read()).json()).toEqual({ supplierReturn });
    expect(requirePermission).toHaveBeenCalledWith(PERMISSIONS.inventoryView);
    expect(resolveActiveLocation).toHaveBeenCalledWith(session);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("r.id = $1 AND r.business_id = $2 AND r.location_id = $3"),
      [id, session.businessId, "branch"],
    );
  });

  it("does not expose missing or out-of-branch returns", async () => {
    vi.mocked(query).mockResolvedValue({ rows: [] } as never);
    expect((await read()).status).toBe(404);
  });

  it("rejects malformed links and missing branch access before querying", async () => {
    expect((await read("invalid")).status).toBe(404);
    vi.mocked(resolveActiveLocation).mockResolvedValue(null);
    expect((await read()).status).toBe(409);
    expect(query).not.toHaveBeenCalled();
  });

  it("preserves permission denial before resolving a branch", async () => {
    const error = NextResponse.json({ error: "forbidden" }, { status: 403 });
    vi.mocked(requirePermission).mockResolvedValue({ session: null, error } as never);
    expect(await read()).toBe(error);
    expect(resolveActiveLocation).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
});
