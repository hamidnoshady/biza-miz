/**
 * The unified Accounting catalogue's browser read boundary, exercised through
 * the real application stack under the unprivileged runtime role:
 *
 *   signed session cookie → route handler → withTenantScope → RLS →
 *   trade service → cost redaction by effective membership permissions
 *
 * What this file pins that a mocked unit test cannot:
 *  - a cashier (inventory.view only) receives the branch's catalogue rows
 *    without any purchase-cost field reaching the browser;
 *  - a manager (inventory.adjust) on the same tensor receives the real cost;
 *  - switching the active branch changes the rows and never leaks the other
 *    branch's stock;
 *  - another tenant's signed session sees none of the first tenant's rows
 *    even when handed its location id.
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

const APP_ROLE = `pos_catalogue_app_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
const APP_PASSWORD = "catalogue-app-boundary-password";

let databaseName: string;
let owner: Client;
let dbLib: typeof import("../src/lib/db");
let auth: typeof import("../src/lib/auth");
let employees: typeof import("../src/lib/employee-service");
let itemsService: typeof import("../src/lib/items-service");
let accessories: typeof import("../src/lib/accessories-service");
let accessoriesRoute: typeof import("../src/app/api/accessories/items/route");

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
let beta: Seeded;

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

async function seedBusiness(name: string, industry = "accessories"): Promise<Seeded> {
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

  // `location_scope = 'all'` lets each role switch branch through the signed
  // session; role presets still decide inventory.view vs inventory.adjust.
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
  locationId?: string;
  source: ItemSource | null;
}

async function fetchBoard(): Promise<{ status: number; canSeeCost: boolean; items: BoardRow[] }> {
  const response = await accessoriesRoute.GET();
  const body = (await response.json()) as { canSeeCost?: boolean; items?: BoardRow[] };
  return {
    status: response.status,
    canSeeCost: body.canSeeCost === true,
    items: Array.isArray(body.items) ? body.items : [],
  };
}

beforeAll(async () => {
  databaseName = `pos_catalogue_app_${randomUUID().replaceAll("-", "")}`;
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
  accessoriesRoute = await import("../src/app/api/accessories/items/route");

  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();

  alpha = await seedBusiness("Alpha");
  beta = await seedBusiness("Beta");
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

describe("catalogue read cost policy and scope on the real application stack", () => {
  it("runs as the unprivileged runtime role, not the table owner", async () => {
    const who = await dbLib.query<{ current_user: string }>("SELECT current_user");
    expect(who.rows[0].current_user).toBe(APP_ROLE);
    const role = await owner.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [APP_ROLE],
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("gives a cashier the branch catalogue with cost hidden", async () => {
    await signInAs(alpha, alpha.cashierId, "cashier", alpha.branch1);
    const board = await fetchBoard();

    expect(board.status).toBe(200);
    expect(board.canSeeCost).toBe(false);
    expect(board.items.map((row) => row.name)).toEqual([
      "خانواده Alpha بند اول",
      "Alpha بند اول",
    ]);
    expect(board.items.map((row) => row.id)).not.toContain(alpha.branch2ChildId);
    const variant = board.items.find((row) => row.id === alpha.branch1ChildId);
    expect(variant).toBeTruthy();
    expect(variant?.unitCost).toBeNull();
    // Selling price and stock remain part of the floor catalogue.
    expect(variant?.unitPrice).toBe(120_000);
    expect(variant?.quantity).toBe("5.000000000");
  });

  it("gives a manager the same rows with the recorded purchase cost", async () => {
    await signInAs(alpha, alpha.managerId, "manager", alpha.branch1);
    const board = await fetchBoard();

    expect(board.status).toBe(200);
    expect(board.canSeeCost).toBe(true);
    const variant = board.items.find((row) => row.id === alpha.branch1ChildId);
    expect(variant?.unitCost).toBe(80_000);
    expect(board.items.map((row) => row.id)).not.toContain(alpha.branch2ChildId);
  });

  it("scopes the board to the session's active branch on a branch switch", async () => {
    await signInAs(alpha, alpha.cashierId, "cashier", alpha.branch2);
    const board = await fetchBoard();

    expect(board.status).toBe(200);
    expect(board.canSeeCost).toBe(false);
    expect(board.items.map((row) => row.name)).toEqual([
      "خانواده Alpha بند دوم",
      "Alpha بند دوم",
    ]);
    expect(board.items.map((row) => row.id)).not.toContain(alpha.branch1ChildId);
    const variant = board.items.find((row) => row.id === alpha.branch2ChildId);
    expect(variant?.unitCost).toBeNull();
    expect(variant?.unitPrice).toBe(140_000);
  });

  it("keeps another tenant's rows out even when its session names the first tenant's branch", async () => {
    await signInAs(beta, beta.ownerId, "owner", alpha.branch1);
    const board = await fetchBoard();

    expect(board.status).toBe(200);
    expect(board.canSeeCost).toBe(true);
    expect(board.items.map((row) => row.name)).toEqual([
      "خانواده Beta بند اول",
      "Beta بند اول",
    ]);
    expect(board.items.map((row) => row.id)).not.toContain(alpha.branch1ChildId);
  });

  it("finds one zero-stock item under each of its branch-scoped sources", async () => {
    const { rows: [item] } = await owner.query<{ id: string }>(
      `INSERT INTO items (location_id, name, sku, publish_status)
       VALUES ($1, 'Mixed provenance', 'SOURCE-1753', 'draft') RETURNING id`,
      [alpha.branch1],
    );
    try {
      await owner.query(
        `WITH connections AS (
           INSERT INTO integration_connections
             (business_id, location_id, name, provider, base_url,
              consumer_key_ciphertext, consumer_secret_ciphertext, webhook_secret_ciphertext)
           VALUES ($1, $2, 'Holoo', 'holoo', NULL, NULL, NULL, NULL),
                  ($1, $2, 'Main store', 'woocommerce', 'https://main.example.test', 'test', 'test', 'test'),
                  ($1, $2, 'Second store', 'woocommerce', 'https://second.example.test', 'test', 'test', 'test'),
                  ($1, $3, 'Other branch', 'woocommerce', 'https://other.example.test', 'test', 'test', 'test')
           RETURNING id, name, provider
         )
         INSERT INTO integration_mappings (business_id, connection_id, entity_type, remote_id, local_id, created_at)
         SELECT $1, id, CASE WHEN provider = 'holoo' THEN 'holoo_goods' ELSE 'product' END,
                CASE name WHEN 'Main store' THEN '700' WHEN 'Second store' THEN '701'
                          WHEN 'Holoo' THEN '123' ELSE '999' END,
                $4, CASE name WHEN 'Other branch' THEN now() - interval '2 days'
                               WHEN 'Holoo' THEN now() - interval '1 day' ELSE now() END
           FROM connections`,
        [alpha.businessId, alpha.branch1, alpha.branch2, item.id],
      );

      await signInAs(alpha, alpha.cashierId, "cashier");
      const board = await fetchBoard();
      const matching = board.items.filter((row) => row.id === item.id);
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({
        quantity: "0",
        unitCost: null,
        publishStatus: "draft",
        source: { provider: "holoo", remoteId: "123" },
      });
      expect(matching.filter((row) => matchesSourceFilter(row.source, "holoo"))).toHaveLength(1);
      expect(matching.filter((row) => matchesSourceFilter(row.source, "woocommerce"))).toHaveLength(1);
      expect(matching.filter((row) => matchesSourceFilter(row.source, "local"))).toHaveLength(0);
      expect(matching[0].source).toEqual({ provider: "holoo", remoteId: "123", providers: ["holoo", "woocommerce"] });

      const linksRoute = await import("../src/app/api/products/woo-links/route");
      expect((await linksRoute.GET()).status).toBe(403);
      await signInAs(alpha, alpha.ownerId, "owner");
      const linksResponse = await linksRoute.GET();
      expect(linksResponse.status).toBe(200);
      const { links } = await linksResponse.json();
      expect(links).toMatchObject([
        { localId: item.id, storeName: "Main store", remoteId: "700" },
        { localId: item.id, storeName: "Second store", remoteId: "701" },
      ]);
    } finally {
      await owner.query("DELETE FROM integration_mappings WHERE local_id = $1", [item.id]);
      await owner.query("DELETE FROM items WHERE id = $1", [item.id]);
    }
  });

  it("shows store, file and website provenance once per branch item and drops cross-branch links", async () => {
    const { rows: seeded } = await owner.query<{ id: string; sku: string }>(
      `INSERT INTO items (location_id, name, sku, publish_status)
       VALUES ($1, 'File provenance A', 'FILE-1753-A', 'draft'),
              ($1, 'Cross-branch provenance B', 'FILE-1753-B', 'draft')
       RETURNING id, sku`,
      [alpha.branch1],
    );
    const itemA = seeded.find((row) => row.sku === "FILE-1753-A")!.id;
    const itemB = seeded.find((row) => row.sku === "FILE-1753-B")!.id;
    let storeConnectionId: string | undefined;
    try {
      const { rows: runs } = await owner.query<{ id: string; location_id: string }>(
        `INSERT INTO import_reconciliation_runs
           (business_id, location_id, domain, source_kind, provider, source_key,
            import_mode, status, source_fingerprint, profile_key, profile_version)
         VALUES
           ($1, $2, 'product', 'file', 'xlsx', $4, 'one_time', 'staged', 'fp-1753-a', 'xlsx_catalogue', 2),
           ($1, $3, 'product', 'file', 'xlsx', $5, 'one_time', 'staged', 'fp-1753-b', 'xlsx_catalogue', 2)
         RETURNING id, location_id`,
        [
          alpha.businessId, alpha.branch1, alpha.branch2,
          `xlsx:catalogue:${alpha.branch1}:source-1753-a`,
          `xlsx:catalogue:${alpha.branch2}:source-1753-b`,
        ],
      );
      const runA = runs.find((run) => run.location_id === alpha.branch1)!.id;
      const runB = runs.find((run) => run.location_id === alpha.branch2)!.id;

      await owner.query(
        `INSERT INTO source_identities
           (business_id, domain, source_key, provider, external_type, external_id,
            canonical_type, canonical_id, verified, created_by_run_id)
         VALUES
           ($1, 'product', $2, 'xlsx', 'product', 'sku:FILE-1753-A', 'items', $4, true, $5),
           ($1, 'product', $3, 'xlsx', 'product', 'sku:FILE-1753-B', 'items', $6, true, $7)`,
        [
          alpha.businessId,
          `xlsx:catalogue:${alpha.branch1}:source-1753-a`,
          `xlsx:catalogue:${alpha.branch2}:source-1753-b`,
          itemA, runA, itemB, runB,
        ],
      );

      const { rows: connections } = await owner.query<{ id: string; sync_location_id: string }>(
        `INSERT INTO eshobe_cms_connections
           (business_id, site_id, site_domain, base_url, api_key_ciphertext, sync_location_id)
         VALUES
           ($1, 'site-1753-a', 'cms-a.example.test', 'https://cms-1753.example.test', 'test', $2),
           ($1, 'site-1753-b', 'cms-b.example.test', 'https://cms-1753.example.test', 'test', $3)
         RETURNING id, sync_location_id`,
        [alpha.businessId, alpha.branch1, alpha.branch2],
      );
      const connectionA = connections.find((connection) => connection.sync_location_id === alpha.branch1)!.id;
      const connectionB = connections.find((connection) => connection.sync_location_id === alpha.branch2)!.id;

      await owner.query(
        `INSERT INTO website_product_map
           (business_id, connection_id, local_kind, local_id, remote_id, sync_enabled)
         VALUES ($1, $2, 'item', $4, 'CMS-1753-A', true),
                ($1, $3, 'item', $5, 'CMS-1753-B', true)`,
        [alpha.businessId, connectionA, connectionB, itemA, itemB],
      );

      const { rows: [storeConnection] } = await owner.query<{ id: string }>(
        `INSERT INTO integration_connections
           (business_id, location_id, name, provider, base_url,
            consumer_key_ciphertext, consumer_secret_ciphertext, webhook_secret_ciphertext)
         VALUES ($1, $2, 'Ordering store', 'woocommerce', 'https://ordering.example.test', 'test', 'test', 'test')
         RETURNING id`,
        [alpha.businessId, alpha.branch1],
      );
      storeConnectionId = storeConnection.id;
      // Store mappings are newer than the file/website rows so the store
      // representative proves priority (0) beats created_at, and the two
      // mappings prove deterministic created_at tie-breaking inside priority 0.
      await owner.query(
        `INSERT INTO integration_mappings
           (business_id, connection_id, entity_type, remote_id, local_id, created_at)
         VALUES ($1, $2, 'product', '700-LATE', $3, now() + interval '2 hours'),
                ($1, $2, 'product', '700-EARLY', $3, now() + interval '1 hour')`,
        [alpha.businessId, storeConnectionId, itemA],
      );

      await signInAs(alpha, alpha.cashierId, "cashier", alpha.branch1);
      const board = await fetchBoard();
      const rowA = board.items.filter((row) => row.id === itemA);
      expect(rowA).toHaveLength(1);
      expect(rowA[0]).toMatchObject({
        quantity: "0",
        unitCost: null,
        publishStatus: "draft",
        source: {
          provider: "woocommerce",
          remoteId: "700-EARLY",
          providers: ["file", "website", "woocommerce"],
        },
      });
      expect(rowA.filter((row) => matchesSourceFilter(row.source, "woocommerce"))).toHaveLength(1);
      expect(rowA.filter((row) => matchesSourceFilter(row.source, "file"))).toHaveLength(1);
      expect(rowA.filter((row) => matchesSourceFilter(row.source, "website"))).toHaveLength(1);
      expect(rowA.filter((row) => matchesSourceFilter(row.source, "local"))).toHaveLength(0);

      const rowB = board.items.find((row) => row.id === itemB);
      expect(rowB).toBeTruthy();
      expect(rowB?.source).toBeNull();
      expect(matchesSourceFilter(rowB?.source, "file")).toBe(false);
      expect(matchesSourceFilter(rowB?.source, "website")).toBe(false);
      expect(matchesSourceFilter(rowB?.source, "local")).toBe(true);
    } finally {
      await owner.query("DELETE FROM integration_mappings WHERE local_id = ANY($1::uuid[])", [[itemA, itemB]]);
      if (storeConnectionId) {
        await owner.query("DELETE FROM integration_connections WHERE id = $1", [storeConnectionId]);
      }
      await owner.query("DELETE FROM website_product_map WHERE local_id = ANY($1::uuid[])", [[itemA, itemB]]);
      await owner.query(
        "DELETE FROM eshobe_cms_connections WHERE business_id = $1 AND site_id LIKE 'site-1753-%'",
        [alpha.businessId],
      );
      await owner.query(
        "DELETE FROM source_identities WHERE business_id = $1 AND canonical_id = ANY($2::text[])",
        [alpha.businessId, [itemA, itemB]],
      );
      await owner.query(
        "DELETE FROM import_reconciliation_runs WHERE business_id = $1 AND source_key LIKE 'xlsx:catalogue:%:source-1753-%'",
        [alpha.businessId],
      );
      await owner.query("DELETE FROM items WHERE id = ANY($1::uuid[])", [[itemA, itemB]]);
    }
  });

  it("excludes another tenant's file and website provenance even when its rows reference the item", async () => {
    const { rows: [foreignItem] } = await owner.query<{ id: string }>(
      `INSERT INTO items (location_id, name, sku, publish_status)
       VALUES ($1, 'Tenant provenance target', 'TENANT-1753-A', 'draft') RETURNING id`,
      [alpha.branch1],
    );
    const itemId = foreignItem.id;
    const foreignSourceKey = `xlsx:catalogue:${beta.branch1}:source-1753-foreign`;
    try {
      const { rows: [foreignRun] } = await owner.query<{ id: string }>(
        `INSERT INTO import_reconciliation_runs
           (business_id, location_id, domain, source_kind, provider, source_key,
            import_mode, status, source_fingerprint, profile_key, profile_version)
         VALUES ($1, $2, 'product', 'file', 'xlsx', $3, 'one_time', 'staged', 'fp-1753-foreign', 'xlsx_catalogue', 2)
         RETURNING id`,
        [beta.businessId, beta.branch1, foreignSourceKey],
      );
      await owner.query(
        `INSERT INTO source_identities
           (business_id, domain, source_key, provider, external_type, external_id,
            canonical_type, canonical_id, verified, created_by_run_id)
         VALUES ($1, 'product', $2, 'xlsx', 'product', 'sku:TENANT-1753-A', 'items', $3, true, $4)`,
        [beta.businessId, foreignSourceKey, itemId, foreignRun.id],
      );

      const { rows: [foreignConnection] } = await owner.query<{ id: string }>(
        `INSERT INTO eshobe_cms_connections
           (business_id, site_id, site_domain, base_url, api_key_ciphertext, sync_location_id)
         VALUES ($1, 'site-1753-foreign', 'cms-foreign.example.test', 'https://cms-foreign.example.test', 'test', $2)
         RETURNING id`,
        [beta.businessId, beta.branch1],
      );
      await owner.query(
        `INSERT INTO website_product_map
           (business_id, connection_id, local_kind, local_id, remote_id, sync_enabled)
         VALUES ($1, $2, 'item', $3, 'CMS-FOREIGN-1753', true)`,
        [beta.businessId, foreignConnection.id, itemId],
      );

      await signInAs(alpha, alpha.cashierId, "cashier", alpha.branch1);
      const board = await fetchBoard();
      const rows = board.items.filter((row) => row.id === itemId);
      expect(rows).toHaveLength(1);
      expect(rows[0].source).toBeNull();
      expect(matchesSourceFilter(rows[0].source, "file")).toBe(false);
      expect(matchesSourceFilter(rows[0].source, "website")).toBe(false);
      expect(matchesSourceFilter(rows[0].source, "local")).toBe(true);
    } finally {
      await owner.query(
        "DELETE FROM website_product_map WHERE business_id = $1 AND local_id = $2",
        [beta.businessId, itemId],
      );
      await owner.query(
        "DELETE FROM eshobe_cms_connections WHERE business_id = $1 AND site_id = 'site-1753-foreign'",
        [beta.businessId],
      );
      await owner.query(
        "DELETE FROM source_identities WHERE business_id = $1 AND canonical_id = $2",
        [beta.businessId, itemId],
      );
      await owner.query(
        "DELETE FROM import_reconciliation_runs WHERE business_id = $1 AND source_key = $2",
        [beta.businessId, foreignSourceKey],
      );
      await owner.query("DELETE FROM items WHERE id = $1", [itemId]);
    }
  });
});
