/**
 * The cosmetics board's browser read boundary (`GET /api/cosmetics/items`)
 * exercised through the real application stack under the unprivileged runtime
 * role, focused on the shared catalogue provenance projection:
 *
 *   signed session cookie → route handler → withTenantScope → RLS →
 *   listCosmeticBoard → cost redaction by effective membership permissions
 *
 * What this file pins that a mocked unit test cannot:
 *  - a branch item with a verified file import identity surfaces once with
 *    its `source` populated, and the cashier sees its purchase cost redacted;
 *  - a manager on the same branch sees the recorded cost;
 *  - file identities and website links recorded for another branch of the
 *    same business stay off the row (source null).
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { runMigrations } from "../scripts/migrate";
import type { Role } from "../src/lib/auth-edge";
import type { ItemSource } from "../src/lib/item-source";
import { matchesSourceFilter } from "../src/lib/product-row-actions";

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

const APP_ROLE = `pos_cosmetics_app_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
const APP_PASSWORD = "cosmetics-app-boundary-password";

let databaseName: string;
let owner: Client;
let dbLib: typeof import("../src/lib/db");
let auth: typeof import("../src/lib/auth");
let employees: typeof import("../src/lib/employee-service");
let itemsService: typeof import("../src/lib/items-service");
let accessories: typeof import("../src/lib/accessories-service");
let cosmeticsRoute: typeof import("../src/app/api/cosmetics/items/route");

interface Seeded {
  businessId: string;
  slug: string;
  branch1: string;
  branch2: string;
  ownerId: string;
  managerId: string;
  cashierId: string;
  branch1ChildId: string;
  branch2ChildId: string;
}

let alpha: Seeded;

function urlFor(database: string, user?: { name: string; password: string }): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

async function seedBusiness(name: string, industry = "cosmetics"): Promise<Seeded> {
  const slug = `${name.toLowerCase().replace(/\W+/g, "")}-${randomUUID().slice(0, 8)}`;
  const business = await owner.query<{ id: string }>(
    "INSERT INTO businesses (name, slug, industry) VALUES ($1, $2, $3) RETURNING id",
    [name, slug, industry],
  );
  const businessId = business.rows[0].id;

  const branch1Row = await owner.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'شعبه اول') RETURNING id",
    [businessId],
  );
  const branch2Row = await owner.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'شعبه دوم') RETURNING id",
    [businessId],
  );
  const branch1 = branch1Row.rows[0].id;
  const branch2 = branch2Row.rows[0].id;

  const member = async (role: Role): Promise<string> => {
    const row = await owner.query<{ id: string }>(
      `INSERT INTO users (business_id, location_id, location_scope, role, full_name)
       VALUES ($1, $2, 'all', $3, $4) RETURNING id`,
      [businessId, branch1, role, `${name} ${role}`],
    );
    return row.rows[0].id;
  };
  const ownerId = await member("owner");
  const managerId = await member("manager");
  const cashierId = await member("cashier");

  const seedBranchItem = async (branchId: string, label: string, cost: number, price: number) => {
    const { child } = await dbLib.withTenant(businessId, async () => {
      const parent = await itemsService.createItem({
        locationId: branchId,
        name: `خانواده ${label}`,
        kind: "variant_parent",
      });
      const child = await itemsService.createVariantChild(
        parent.id,
        branchId,
        label,
        `${label}-SKU`,
        [{ name: "رنگ", value: "طلایی" }],
      );
      await accessories.receiveStock(child.id, { quantity: "5", unitCost: cost });
      await accessories.setUnitPrice(child.id, price);
      return { parent, child };
    });
    return child.id;
  };

  const branch1ChildId = await seedBranchItem(branch1, `${name} بند اول`, 80_000, 120_000);
  const branch2ChildId = await seedBranchItem(branch2, `${name} بند دوم`, 95_000, 140_000);

  return {
    businessId,
    slug,
    branch1,
    branch2,
    ownerId,
    managerId,
    cashierId,
    branch1ChildId,
    branch2ChildId,
  };
}

/** Signs one member in for a particular active branch. */
async function signInAs(
  business: Seeded,
  userId: string,
  role: Role,
  locationId: string | null = business.branch1,
): Promise<void> {
  const { session } = await dbLib.withTenant(business.businessId, () =>
    employees.createSession(userId, business.businessId, { loginMethod: "password" }),
  );
  jar.set(
    auth.SESSION_COOKIE,
    await auth.signSession({
      sub: userId,
      role,
      businessId: business.businessId,
      businessSlug: business.slug,
      locationId,
      fullName: "عضو",
      employeeSessionId: session.id,
    }),
  );
}

interface BoardRow {
  id: string;
  name: string;
  unitCost: number | null;
  unitPrice: number | null;
  quantity: string;
  publishStatus: string;
  source: ItemSource | null;
}

async function fetchBoard(): Promise<{ status: number; canSeeCost: boolean; items: BoardRow[] }> {
  const response = await cosmeticsRoute.GET();
  const body = (await response.json()) as { canSeeCost?: boolean; items?: BoardRow[] };
  return {
    status: response.status,
    canSeeCost: body.canSeeCost === true,
    items: Array.isArray(body.items) ? body.items : [],
  };
}

beforeAll(async () => {
  databaseName = `pos_cosmetics_app_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }

  const ownerUrl = urlFor(databaseName);
  await runMigrations({ databaseUrl: ownerUrl, quiet: true });
  await createAppRole({
    databaseUrl: ownerUrl,
    roleName: APP_ROLE,
    password: APP_PASSWORD,
    quiet: true,
  });

  process.env.DATABASE_URL = urlFor(databaseName, { name: APP_ROLE, password: APP_PASSWORD });
  dbLib = await import("../src/lib/db");
  auth = await import("../src/lib/auth");
  employees = await import("../src/lib/employee-service");
  itemsService = await import("../src/lib/items-service");
  accessories = await import("../src/lib/accessories-service");
  cosmeticsRoute = await import("../src/app/api/cosmetics/items/route");

  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();

  alpha = await seedBusiness("Alpha");
}, 180_000);

afterAll(async () => {
  await owner?.end().catch(() => {});
  await dbLib?.getPool().end().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;

  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await maintenance.query(`DROP OWNED BY "${APP_ROLE}"`).catch(() => {});
    await dropAppRole(maintenance, APP_ROLE).catch(() => {});
  } finally {
    await maintenance.end();
  }
});

beforeEach(() => {
  jar.clear();
});

describe("cosmetics board provenance on the real application stack", () => {
  it("surfaces a verified file source once with cashier cost redaction and drops cross-branch provenance", async () => {
    const { rows: [branchItem] } = await owner.query<{ id: string; sku: string }>(
      `INSERT INTO items (location_id, name, sku, publish_status)
       VALUES ($1, 'Cross-branch cosmetics provenance', 'COSMETIC-1753-B', 'draft')
       RETURNING id, sku`,
      [alpha.branch1],
    );
    const itemA = alpha.branch1ChildId;
    const itemB = branchItem.id;
    try {
      const { rows: runs } = await owner.query<{ id: string; location_id: string }>(
        `INSERT INTO import_reconciliation_runs
           (business_id, location_id, domain, source_kind, provider, source_key,
            import_mode, status, source_fingerprint, profile_key, profile_version)
         VALUES
           ($1, $2, 'product', 'file', 'xlsx', $4, 'one_time', 'staged', 'fp-cosmetic-a', 'xlsx_catalogue', 2),
           ($1, $3, 'product', 'file', 'xlsx', $5, 'one_time', 'staged', 'fp-cosmetic-b', 'xlsx_catalogue', 2)
         RETURNING id, location_id`,
        [
          alpha.businessId, alpha.branch1, alpha.branch2,
          `xlsx:catalogue:${alpha.branch1}:source-cosmetic-a`,
          `xlsx:catalogue:${alpha.branch2}:source-cosmetic-b`,
        ],
      );
      const runA = runs.find((run) => run.location_id === alpha.branch1)!.id;
      const runB = runs.find((run) => run.location_id === alpha.branch2)!.id;

      await owner.query(
        `INSERT INTO source_identities
           (business_id, domain, source_key, provider, external_type, external_id,
            canonical_type, canonical_id, verified, created_by_run_id)
         VALUES
           ($1, 'product', $2, 'xlsx', 'product', 'sku:COSMETIC-1753-A', 'items', $4, true, $5),
           ($1, 'product', $3, 'xlsx', 'product', 'sku:COSMETIC-1753-B', 'items', $6, true, $7)`,
        [
          alpha.businessId,
          `xlsx:catalogue:${alpha.branch1}:source-cosmetic-a`,
          `xlsx:catalogue:${alpha.branch2}:source-cosmetic-b`,
          itemA, runA, itemB, runB,
        ],
      );

      const { rows: [connectionB] } = await owner.query<{ id: string }>(
        `INSERT INTO eshobe_cms_connections
           (business_id, site_id, site_domain, base_url, api_key_ciphertext, sync_location_id)
         VALUES ($1, 'site-cosmetic-b', 'cms-cosmetic.example.test', 'https://cms-cosmetic.example.test', 'test', $2)
         RETURNING id`,
        [alpha.businessId, alpha.branch2],
      );
      await owner.query(
        `INSERT INTO website_product_map
           (business_id, connection_id, local_kind, local_id, remote_id, sync_enabled)
         VALUES ($1, $2, 'item', $3, 'CMS-COSMETIC-B', true)`,
        [alpha.businessId, connectionB.id, itemB],
      );

      await signInAs(alpha, alpha.cashierId, "cashier", alpha.branch1);
      const cashierBoard = await fetchBoard();
      expect(cashierBoard.status).toBe(200);
      expect(cashierBoard.canSeeCost).toBe(false);
      const cashierRows = cashierBoard.items.filter((row) => row.id === itemA);
      expect(cashierRows).toHaveLength(1);
      expect(cashierRows[0]).toMatchObject({
        quantity: "5.000000000",
        unitCost: null,
        unitPrice: 120_000,
        source: { provider: "file", remoteId: "", providers: ["file"] },
      });
      expect(cashierRows.filter((row) => matchesSourceFilter(row.source, "file"))).toHaveLength(1);
      expect(cashierRows.filter((row) => matchesSourceFilter(row.source, "local"))).toHaveLength(0);

      const cashierCrossBranch = cashierBoard.items.filter((row) => row.id === itemB);
      expect(cashierCrossBranch).toHaveLength(1);
      expect(cashierCrossBranch[0].source).toBeNull();
      expect(matchesSourceFilter(cashierCrossBranch[0].source, "file")).toBe(false);
      expect(matchesSourceFilter(cashierCrossBranch[0].source, "website")).toBe(false);
      expect(matchesSourceFilter(cashierCrossBranch[0].source, "local")).toBe(true);

      await signInAs(alpha, alpha.managerId, "manager", alpha.branch1);
      const managerBoard = await fetchBoard();
      expect(managerBoard.status).toBe(200);
      expect(managerBoard.canSeeCost).toBe(true);
      const managerRow = managerBoard.items.find((row) => row.id === itemA);
      expect(managerRow?.unitCost).toBe(80_000);
    } finally {
      await owner.query(
        "DELETE FROM website_product_map WHERE business_id = $1 AND local_id = $2",
        [alpha.businessId, itemB],
      );
      await owner.query(
        "DELETE FROM eshobe_cms_connections WHERE business_id = $1 AND site_id = 'site-cosmetic-b'",
        [alpha.businessId],
      );
      await owner.query(
        "DELETE FROM source_identities WHERE business_id = $1 AND canonical_id = ANY($2::text[])",
        [alpha.businessId, [itemA, itemB]],
      );
      await owner.query(
        "DELETE FROM import_reconciliation_runs WHERE business_id = $1 AND source_key LIKE 'xlsx:catalogue:%:source-cosmetic-%'",
        [alpha.businessId],
      );
      await owner.query("DELETE FROM items WHERE id = $1", [itemB]);
    }
  });
});
