import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import * as auth from "@/lib/auth";
import * as db from "@/lib/db";
import * as setupState from "@/lib/setup-state";
import * as authorize from "@/lib/authorize";
import { GET } from "./route";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
  };
});

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, query: vi.fn() };
});

vi.mock("@/lib/setup-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-state")>();
  return { ...actual, resolveActiveLocation: vi.fn() };
});

vi.mock("@/lib/authorize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authorize")>();
  return { ...actual, actionableLocationIds: vi.fn() };
});

const SESSION = { businessId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", sub: "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12", role: "owner" };
const MEMBERSHIP = { id: "m1" };
const LOCATION_ID = "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a13";
const OTHER_LOCATION_ID = "d0eebc99-9c0b-4ef8-bb6d-6bb9bd380a14";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({
    session: SESSION,
    membership: MEMBERSHIP,
    error: null,
  } as never);
  vi.mocked(setupState.resolveActiveLocation).mockResolvedValue({ id: LOCATION_ID } as never);
  vi.mocked(authorize.actionableLocationIds).mockResolvedValue([LOCATION_ID] as never);
});

function getRequest(url: string) {
  return { url } as unknown as NextRequest;
}

describe("GET /api/inventory/stock-movements", () => {
  it("returns the cardex for the active permitted branch", async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [
        {
          id: "1",
          occurred_at: "2026-01-01T00:00:00Z",
          type: "purchase",
          quantity: "5",
          unit_cost: "1000",
          value_rial: "5000",
          item_name: "شیر",
          sku: "MLK-1",
          unit: "لیتر",
          source_type: "purchase",
          note: null,
          created_by_name: "مالک",
          balance: "5",
        },
      ],
    } as never);

    const response = await GET(getRequest("http://localhost:3000/api/inventory/stock-movements"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0].balance).toBe("5");
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("stock_movements"),
      [LOCATION_ID, null, ""],
    );
    const [sql] = vi.mocked(db.query).mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/round\(sm\.unit_cost\)/);
  });

  it("returns integer Rial money columns even when the database row carries a numeric tail", async () => {
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [
        {
          id: "1",
          occurred_at: "2026-01-01T00:00:00Z",
          type: "purchase",
          quantity: "5.000000000",
          unit_cost: "1000.000000000",
          value_rial: "5000.000000000",
          item_name: "شیر",
          sku: "MLK-1",
          unit: "لیتر",
          source_type: "purchase",
          note: null,
          created_by_name: "مالک",
          balance: "5.000000000",
        },
      ],
    } as never);

    const response = await GET(getRequest("http://localhost:3000/api/inventory/stock-movements"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows[0].unit_cost).toBe("1000");
    expect(body.rows[0].value_rial).toBe("5000");
  });

  it("refuses a branch the member cannot act in", async () => {
    const response = await GET(
      getRequest(
        `http://localhost:3000/api/inventory/stock-movements?locationId=${OTHER_LOCATION_ID}`,
      ),
    );
    expect(response.status).toBe(403);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("rejects an unknown movement type with a stable 400", async () => {
    const response = await GET(
      getRequest("http://localhost:3000/api/inventory/stock-movements?type=mystery"),
    );
    expect(response.status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("answers an empty list rather than a query when the member has no branch", async () => {
    vi.mocked(authorize.actionableLocationIds).mockResolvedValue([] as never);
    const response = await GET(getRequest("http://localhost:3000/api/inventory/stock-movements"));
    expect(response.status).toBe(200);
    expect((await response.json()).rows).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });
});
