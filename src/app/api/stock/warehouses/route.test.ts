import { beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "@/lib/auth";
import * as db from "@/lib/db";
import * as authorize from "@/lib/authorize";
import { GET } from "./route";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<Response>) => handler,
  };
});
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, query: vi.fn() };
});
vi.mock("@/lib/authorize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authorize")>();
  return { ...actual, actionableLocationIds: vi.fn() };
});

const LOCATION_ID = "11111111-1111-4111-8111-111111111111";
const SESSION = { businessId: "22222222-2222-4222-8222-222222222222", sub: "user-1" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, error: null } as never);
  vi.mocked(authorize.actionableLocationIds).mockResolvedValue([LOCATION_ID] as never);
  vi.mocked(db.query).mockResolvedValue({
    rows: [
      {
        id: LOCATION_ID,
        name: "انبار مرکزی",
        address: null,
        phone: null,
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        item_count: "8738",
        stock_value_rial: "1000",
        low_stock_count: "0",
        out_of_stock_count: "6376",
        last_movement_at: null,
      },
    ],
  } as never);
});

describe("GET /api/stock/warehouses exclusive stock categories", () => {
  it("counts low stock only for positive stock at/below the reorder point and reports out-of-stock separately", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.warehouses[0]).toMatchObject({
      low_stock_count: "0",
      out_of_stock_count: "6376",
    });

    const [sql] = vi.mocked(db.query).mock.calls[0] as [string, unknown[]];
    // Low: positive quantity AND the shared attention predicate (at/below reorder).
    expect(sql).toMatch(/COALESCE\(s\.quantity, 0\) > 0\s+AND \(COALESCE\(s\.quantity, 0\) <= 0 OR/);
    // Out: zero or negative quantity, mutually exclusive with low.
    expect(sql).toMatch(/AND COALESCE\(s\.quantity, 0\) <= 0\)::text AS out_of_stock_count/);
  });
});
