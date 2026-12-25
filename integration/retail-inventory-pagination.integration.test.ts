import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { runMigrations } from "../scripts/migrate";

// Only mock the request's cookie store. The signed session, permission check,
// branch authorization, route queries and application-role RLS are real.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
  headers: async () => new Headers(),
}));

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}
const suffix = randomUUID().replaceAll("-", "");
const databaseName = `pos_inventory_page_${suffix}`;
const appRole = `pos_inventory_app_${suffix}`;
const appPassword = "inventory-pagination-test-only";
let createdDatabase = false;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let itemsRoute: typeof import("../src/app/api/stock/items/route");
let levelsRoute: typeof import("../src/app/api/stock/stock-levels/route");
let home: string;
let otherBranch: string;
let otherTenantBranch: string;

const exactValue = "9007199254740993"; // 2^53 + 1; it must survive in the totals.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const fullTotals = {
  count: 111,
  lowStockCount: 56,
  outOfStockCount: 2,
  totalUnits: "5995",
  totalValueRial: String(numbers(1, 107).reduce((sum, n) => sum + BigInt(n * (200 - n)), BigInt(exactValue))),
};

function urlFor(database: string, asApp = false): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  if (asApp) {
    url.username = appRole;
    url.password = appPassword;
  }
  return url.toString();
}

async function seedTenant(name: string) {
  const slug = `inventory-page-${name}`;
  const { rows: [tenant] } = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug, industry) VALUES ($1, $2, 'watch') RETURNING id",
    [name, slug],
  );
  return { businessId: tenant.id, slug };
}

async function seedLocation(businessId: string, name: string) {
  const { rows: [location] } = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, $2) RETURNING id",
    [businessId, name],
  );
  return location.id;
}

beforeAll(async () => {
  const maintenance = new Client({ connectionString: urlFor("postgres") });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
    createdDatabase = true;
  } finally {
    await maintenance.end();
  }

  const ownerUrl = urlFor(databaseName);
  await runMigrations({ databaseUrl: ownerUrl, quiet: true });
  await createAppRole({ databaseUrl: ownerUrl, roleName: appRole, password: appPassword, quiet: true });
  process.env.DATABASE_URL = urlFor(databaseName, true);
  dbLib = await import("../src/lib/db");
  const auth = await import("../src/lib/auth");
  const employees = await import("../src/lib/employee-service");
  itemsRoute = await import("../src/app/api/stock/items/route");
  levelsRoute = await import("../src/app/api/stock/stock-levels/route");
  db = new Client({ connectionString: ownerUrl });
  await db.connect();

  const tenant = await seedTenant("main");
  const outsider = await seedTenant("other");
  home = await seedLocation(tenant.businessId, "Home");
  otherBranch = await seedLocation(tenant.businessId, "Other branch");
  otherTenantBranch = await seedLocation(outsider.businessId, "Foreign warehouse");
  const { rows: [member] } = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, location_id, location_scope, role, full_name)
     VALUES ($1, $2, 'home', 'manager', 'Inventory fixtures') RETURNING id`,
    [tenant.businessId, home],
  );

  // Tie the names at the first page boundary and insert the higher UUID first.
  // Rows 109–110 match the same literal through different columns. Rows 107–108
  // would also match if either % or _ were interpreted as a wildcard.
  await db.query(
    `WITH seeded AS (
       INSERT INTO items (id, location_id, name, sku, collection, season)
       SELECT ('00000000-0000-4000-8000-' || lpad((CASE n WHEN 50 THEN 51 WHEN 51 THEN 50 ELSE n END)::text, 12, '0'))::uuid,
              $1, 'Fixture Watch ' || lpad((CASE WHEN n = 51 THEN 50 ELSE n END)::text, 3, '0') ||
                CASE n WHEN 107 THEN ' NeedleX_' WHEN 108 THEN ' Needle%Y' WHEN 110 THEN ' Needle%_' ELSE '' END,
              'R-' || lpad(n::text, 3, '0') || CASE WHEN n = 109 THEN '-Needle%_' ELSE '' END,
              CASE WHEN n = 41 THEN NULL WHEN n > 41 THEN 'Dial' ELSE 'Strap' END,
              CASE WHEN n = 41 THEN 'Dial' END
       FROM generate_series(1, 110) AS g(n) ORDER BY n
       RETURNING id, sku
     ), stock AS (
       SELECT id, substring(sku from 3 for 3)::int AS n FROM seeded
     )
     INSERT INTO item_stock (item_id, quantity, reorder_point, unit_cost, total_value_rial)
     SELECT id, CASE WHEN n = 110 THEN 0 ELSE n END, CASE WHEN n <= 56 THEN 56 ELSE 0 END,
            CASE WHEN n = 108 THEN NULL WHEN n = 109 THEN $2::bigint / n ELSE 200 - n END,
            CASE WHEN n = 109 THEN $2::bigint WHEN n = 110 THEN 0 END
     FROM stock`,
    [home, exactValue],
  );
  await db.query(
    `INSERT INTO items (id, location_id, name, sku, collection, tracking, kind, is_active) VALUES
       ($1, $2, 'Fixture Watch 111', 'R-111', 'Dial', 'serial', 'simple', true),
       ($3, $2, 'Fixture Watch inactive Needle%_', 'INACTIVE', 'Dial', 'none', 'simple', false),
       ($4, $2, 'Fixture Watch parent Needle%_', 'PARENT', 'Dial', 'none', 'variant_parent', true),
       ($5, $7, 'Fixture Watch sibling Needle%_', 'SIBLING', 'Dial', 'none', 'simple', true),
       ($6, $8, 'Fixture Watch foreign Needle%_', 'FOREIGN', 'Dial', 'none', 'simple', true)`,
    [id(111), home, id(112), id(113), id(114), id(115), otherBranch, otherTenantBranch],
  );

  const { session } = await dbLib.withTenant(tenant.businessId, () =>
    employees.createSession(member.id, tenant.businessId, { loginMethod: "password" }),
  );
  jar.set(auth.SESSION_COOKIE, await auth.signSession({
    sub: member.id,
    role: "manager",
    businessId: tenant.businessId,
    businessSlug: tenant.slug,
    locationId: home,
    fullName: "Inventory fixtures",
    employeeSessionId: session.id,
  }));
}, 120_000);

afterAll(async () => {
  await db?.end().catch(() => {});
  await dbLib?.getPool().end().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;
  if (!createdDatabase) return;

  const maintenance = new Client({ connectionString: urlFor("postgres") });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await dropAppRole(maintenance, appRole);
  } finally {
    await maintenance.end();
  }
});

function get(endpoint: "items" | "stock-levels", params: Record<string, string> = {}) {
  const request = new NextRequest(`http://localhost/api/stock/${endpoint}?${new URLSearchParams(params)}`);
  return (endpoint === "items" ? itemsRoute : levelsRoute).GET(request);
}

async function read(endpoint: "items" | "stock-levels", params?: Record<string, string>) {
  const response = await get(endpoint, params);
  expect(response.status).toBe(200);
  return response.json();
}

function ids(result: { items: { id: string }[] }): string[] {
  return result.items.map((item) => item.id);
}

function pagination(page: number, pageCount: number, totalCount: number) {
  return { page, pageSize: 50, pageCount, totalCount };
}

describe("retail inventory opt-in pagination", () => {
  it("pages the picker by name and UUID, retaining count-mode scope and metadata", async () => {
    const [first, second, last] = await Promise.all(["1", "2", "3"].map((page) => read("items", { page })));
    expect(first.pagination).toEqual(pagination(1, 3, 110));
    expect(second.pagination).toEqual(pagination(2, 3, 110));
    expect(last.pagination).toEqual(pagination(3, 3, 110));
    expect(ids(first)).toEqual(numbers(1, 50).map(id));
    expect(ids(second)).toEqual(numbers(51, 100).map(id));
    expect(ids(last)).toEqual(numbers(101, 110).map(id));
    expect(first.meta).toEqual({ locationId: home, trackingFilter: "countable_only" });
    expect(first.filteredOut).toEqual([{ tracking: "serial", count: 1 }]);

    const allTracking = await read("items", { page: "3", forCounts: "false" });
    expect(allTracking.pagination).toEqual(pagination(3, 3, 111));
    expect(ids(allTracking)).toEqual(numbers(101, 111).map(id));
    expect(allTracking).not.toHaveProperty("filteredOut");
  });

  it("searches the whole scoped picker by literal case-insensitive name or SKU, and returns empty results", async () => {
    const found = await read("items", { page: "1", search: "nEeDlE%_" });
    expect(found.pagination).toEqual(pagination(1, 1, 2));
    expect(ids(found)).toEqual([id(109), id(110)]);
    expect(found.items[0]).toMatchObject({ sku: "R-109-Needle%_", unitPrice: null, tracking: "none" });
    expect(found.items[1].name).toContain("Needle%_");

    const second = await read("items", { page: "2", search: "fixture watch 0" });
    expect(second.pagination).toEqual(pagination(2, 2, 99));
    expect(ids(second)).toEqual(numbers(51, 99).map(id));

    const empty = await read("items", { page: "1", search: "no-fixture-matches-this" });
    expect(empty.items).toEqual([]);
    expect(empty.pagination).toEqual(pagination(1, 1, 0));
  });

  it("filters and orders stock before taking a page, with totals for the full warehouse scope", async () => {
    const filter = { search: "FIXTURE WATCH", status: "low", sort: "qty", direction: "desc" };
    const [first, second] = await Promise.all(["1", "2"].map((page) => read("stock-levels", { ...filter, page })));
    const quantityOrder = [...numbers(1, 56)].reverse().map((n) => id(n === 50 ? 51 : n === 51 ? 50 : n));
    expect(first.pagination).toEqual(pagination(1, 2, 56));
    expect(second.pagination).toEqual(pagination(2, 2, 56));
    expect(ids(first)).toEqual(quantityOrder.slice(0, 50));
    expect(ids(second)).toEqual(quantityOrder.slice(50));
    expect(first.items.every((item: { level: string }) => item.level === "low")).toBe(true);
    expect(first.totals).toEqual(fullTotals);
    expect(second.totals).toEqual(fullTotals);

    const found = await read("stock-levels", { page: "1", search: "r-109", status: "ok" });
    expect(ids(found)).toEqual([id(109)]);
    expect(found.pagination).toEqual(pagination(1, 1, 1));
    expect(found.items[0].valueRialText).toBe(exactValue);
    expect(found.totals).toEqual(fullTotals);

    const empty = await read("stock-levels", { page: "1", search: "r-109", status: "out" });
    expect(empty.items).toEqual([]);
    expect(empty.pagination).toEqual(pagination(1, 1, 0));
    expect(empty.totals).toEqual(fullTotals);
  });

  it("keeps category and valuation in the stock scope, including items with no stock row", async () => {
    const valued = await read("stock-levels", { page: "1", category: "Dial", valuation: "valued", status: "low", sort: "name" });
    expect(ids(valued)).toEqual(numbers(41, 56).map(id));
    expect(valued.pagination).toEqual(pagination(1, 1, 16));
    expect(valued.items[0]).toMatchObject({ category: "Dial", hasMissingCost: false });
    expect(valued.totals).toMatchObject({ count: 69, lowStockCount: 16, outOfStockCount: 1 });

    const missing = await read("stock-levels", { page: "1", category: "Dial", valuation: "missing", sort: "status" });
    expect(ids(missing)).toEqual([id(111), id(108)]);
    expect(missing.pagination).toEqual(pagination(1, 1, 2));
    expect(missing.items[0]).toMatchObject({ level: "out", hasMissingCost: true, unitCost: null });
    expect(missing.totals).toEqual({ count: 2, lowStockCount: 0, outOfStockCount: 1, totalUnits: "108", totalValueRial: "0" });
  });

  it("sorts the full stock scope by name, status, unit cost and value", async () => {
    const orders = [
      { sort: "name", direction: "desc", head: [111, 110, 109] },
      { sort: "status", direction: "asc", head: [110, 111, 1] },
      { sort: "unitCost", direction: "desc", head: [109, 1, 2] },
      { sort: "value", direction: "desc", head: [109, 100] },
    ];
    for (const { sort, direction, head } of orders) {
      const result = await read("stock-levels", { page: "1", sort, direction, status: "all" });
      expect(ids(result).slice(0, head.length), sort).toEqual(head.map(id));
      expect(result.pagination).toEqual(pagination(1, 3, 111));
      expect(result.items).toHaveLength(50);
    }
  });

  it("preserves both unpaged contracts, including the previous stock search and totals", async () => {
    const [items, levels, searchedLevels] = await Promise.all([
      read("items", { search: "r-109" }),
      read("stock-levels", { status: "out", sort: "value", direction: "desc" }),
      read("stock-levels", { search: "r-109" }),
    ]);
    for (const result of [items, levels, searchedLevels]) expect(result).not.toHaveProperty("pagination");
    expect(items.items).toHaveLength(110);
    expect(items.meta).toEqual({ locationId: home, trackingFilter: "countable_only" });
    expect(items.filteredOut).toEqual([{ tracking: "serial", count: 1 }]);
    expect(levels.items).toHaveLength(111);
    expect(ids(levels).slice(0, 2)).toEqual([id(1), id(2)]);
    expect(levels.totals).toEqual(fullTotals);
    expect(ids(searchedLevels)).toEqual([id(109)]);
    expect(searchedLevels.totals).toEqual({ count: 1, lowStockCount: 0, outOfStockCount: 0, totalUnits: "109", totalValueRial: exactValue });
  });

  it("caps both first reads at 50 rows for an 8,738-item branch and reaches the last page", async () => {
    await db.query(
      `INSERT INTO items (location_id, name, sku)
       SELECT $1, 'Large fixture ' || lpad(n::text, 5, '0'), 'LARGE-' || n FROM generate_series(112, 8738) n`,
      [home],
    );
    try {
      for (const endpoint of ["items", "stock-levels"] as const) {
        const options = { forCounts: "false", sort: "name" };
        const result = await read(endpoint, { ...options, page: "1" });
        expect(result.items).toHaveLength(50);
        expect(result.pagination).toEqual(pagination(1, 175, 8738));
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(50_000);
        const last = await read(endpoint, { ...options, page: "175" });
        expect(last.items).toHaveLength(38);
        expect(last.items[37].sku).toBe("LARGE-8738");
        expect((await read(endpoint, { ...options, page: "1", search: "LARGE-8738" })).items).toHaveLength(1);
      }
    } finally {
      await db.query("DELETE FROM items WHERE location_id = $1 AND sku LIKE 'LARGE-%'", [home]);
    }
  });

  it("rejects invalid page numbers and refuses an unauthorized branch or tenant on either endpoint", async () => {
    for (const endpoint of ["items", "stock-levels"] as const) {
      for (const page of ["", "0", "-1", "1.5", "NaN"]) {
        expect((await get(endpoint, { page })).status).toBe(400);
      }
      for (const locationId of [otherBranch, otherTenantBranch]) {
        const response = await get(endpoint, { page: "1", locationId, search: "Needle%_" });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "LOCATION_FORBIDDEN" });
      }
    }
  });
});
