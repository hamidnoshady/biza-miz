import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS, type Permission } from "@/lib/permissions";

/**
 * Browser catalogue routes must not send purchase-cost fields to a role that
 * only holds inventory.view. Every trade's GET answers `canSeeCost` and strips
 * the trade's own cost columns (variant unitCost, serial unitCost, jewelry
 * cost-per-gram/stone cost) — this suite drives all of those handlers, not
 * just the shared pure redactor.
 */

let permissions: Set<Permission>;
const SESSION = { businessId: "biz-1", sub: "user-1", role: "cashier" };

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    withTenantScope: (handler: (...args: unknown[]) => Promise<Response>) => handler,
    requirePermission: vi.fn(async () => ({
      session: SESSION,
      membership: { permissions },
      error: null,
    })),
  };
});
vi.mock("@/lib/member-access", () => ({
  memberAccessFor: vi.fn(async () => ({ isActive: true, permissions })),
}));
vi.mock("@/lib/industry-guard", () => ({
  requireIndustryForApi: vi.fn(async () => null),
}));
vi.mock("@/lib/setup-state", () => ({
  resolveActiveLocation: vi.fn(async () => ({ id: "loc-1", name: "شعبه" })),
}));
vi.mock("@/lib/accessories-service", () => ({
  listVariantBoard: vi.fn(async () => [
    { id: "v1", name: "بند", unitCost: 80_000, unitPrice: 120_000 },
  ]),
}));
vi.mock("@/lib/cosmetics-service", () => ({
  listCosmeticBoard: vi.fn(async () => [
    { id: "v2", name: "رژ", unitCost: 50_000, unitPrice: 90_000 },
  ]),
}));
vi.mock("@/lib/items-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/items-service")>();
  return {
    ...actual,
    listWeightItems: vi.fn(async () => [
      { id: "w1", name: "انگشتر", unitCostPerGram: "10000", stoneCost: 40_000, netWeight: "2" },
    ]),
    listItems: vi.fn(async () => [
      { id: "wm1", name: "مدل ساعت", tracking: "serial", kind: "simple" },
      { id: "other", name: "کالای غیرسریالی", tracking: "none", kind: "simple" },
    ]),
  };
});
vi.mock("@/lib/watch-sales-service", () => ({
  listSerialUnits: vi.fn(async () => [
    { id: "u1", itemId: "wm1", serialNumber: "SN-1", unitCost: 900_000, warrantyMonths: 12 },
  ]),
}));
vi.mock("@/lib/watch-attributes-service", () => ({
  listWatchAttributes: vi.fn(async () => new Map()),
}));
vi.mock("@/lib/trade-goods-service", () => ({
  listVariantBoard: vi.fn(async () => [
    { id: "tv1", name: "تی‌شرت", unitCost: 200_000, unitPrice: 350_000 },
  ]),
}));
vi.mock("@/lib/fashion-consignment-service", () => ({
  withConsignedStock: vi.fn(async (_businessId: string, _locationId: string, rows: unknown) => rows),
}));

import { GET as accessoriesGet } from "./accessories/items/route";
import { GET as cosmeticsGet } from "./cosmetics/items/route";
import { GET as jewelryGet } from "./jewelry/items/route";
import { GET as watchUnitsGet } from "./watch/units/route";
import { GET as watchItemsGet } from "./watch/items/route";
import { GET as wholesaleGet } from "./wholesale/items/route";

beforeEach(() => {
  permissions = new Set<Permission>([PERMISSIONS.inventoryView]);
  vi.clearAllMocks();
});

describe("catalogue GET routes redact purchase cost for inventory.view-only roles", () => {
  it("accessories and cosmetics strip variant unitCost; canSeeCost is false", async () => {
    for (const handler of [accessoriesGet, cosmeticsGet]) {
      const response = await handler();
      expect(response.status).toBe(200);
      const body = (await response.json()) as { canSeeCost: boolean; items: { unitCost: number | null; unitPrice: number }[] };
      expect(body.canSeeCost).toBe(false);
      expect(body.items.every((row) => row.unitCost === null)).toBe(true);
      expect(body.items[0].unitPrice).toBeGreaterThan(0);
    }
  });

  it("jewelry strips cost-per-gram and stone cost", async () => {
    const response = await jewelryGet();
    const body = (await response.json()) as {
      canSeeCost: boolean;
      items: { unitCostPerGram: string | null; stoneCost: number }[];
    };
    expect(body.canSeeCost).toBe(false);
    expect(body.items).toEqual([
      expect.objectContaining({ unitCostPerGram: null, stoneCost: 0 }),
    ]);
  });

  it("watch units strip serial cost and watch models expose the same flag", async () => {
    const unitsResponse = await watchUnitsGet();
    const unitsBody = (await unitsResponse.json()) as {
      canSeeCost: boolean;
      units: { unitCost: number | null; warrantyMonths: number }[];
    };
    expect(unitsBody.canSeeCost).toBe(false);
    expect(unitsBody.units[0]).toMatchObject({ unitCost: null, warrantyMonths: 12 });

    const itemsResponse = await watchItemsGet();
    const itemsBody = (await itemsResponse.json()) as { canSeeCost: boolean; items: { id: string }[] };
    expect(itemsBody.canSeeCost).toBe(false);
    expect(itemsBody.items.map((row) => row.id)).toEqual(["wm1"]);
  });

  it("trade-goods boards (wholesale/fashion shared handler) strip variant unitCost", async () => {
    const response = await wholesaleGet();
    const body = (await response.json()) as { canSeeCost: boolean; items: { unitCost: number | null }[] };
    expect(body.canSeeCost).toBe(false);
    expect(body.items[0].unitCost).toBeNull();
  });
});

describe("catalogue GET routes keep the cost for authorized roles", () => {
  it("inventory.adjust or ledger.view receives the real cost and canSeeCost true", async () => {
    for (const grant of [PERMISSIONS.inventoryAdjust, PERMISSIONS.ledgerView]) {
      permissions = new Set<Permission>([PERMISSIONS.inventoryView, grant]);

      const accessoriesResponse = await accessoriesGet();
      const accessoriesBody = (await accessoriesResponse.json()) as { canSeeCost: boolean; items: { unitCost: number | null }[] };
      expect(accessoriesBody.canSeeCost).toBe(true);
      expect(accessoriesBody.items[0].unitCost).toBe(80_000);

      const jewelryResponse = await jewelryGet();
      const jewelryBody = (await jewelryResponse.json()) as {
        canSeeCost: boolean;
        items: { unitCostPerGram: string | null; stoneCost: number }[];
      };
      expect(jewelryBody.canSeeCost).toBe(true);
      expect(jewelryBody.items[0]).toMatchObject({ unitCostPerGram: "10000", stoneCost: 40_000 });

      const wholesaleResponse = await wholesaleGet();
      const wholesaleBody = (await wholesaleResponse.json()) as {
        canSeeCost: boolean;
        items: { unitCost: number | null }[];
      };
      expect(wholesaleBody.canSeeCost).toBe(true);
      expect(wholesaleBody.items[0].unitCost).toBe(200_000);
    }
  });
});
