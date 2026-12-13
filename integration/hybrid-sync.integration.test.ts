/**
 * Hybrid sync, end to end, across two real databases: a central server and a
 * paired desktop (migration 0190, Phase 44).
 *
 * The desktop's HTTP calls are routed straight into the central server's own
 * route handlers, switching the shared pool to the central database for the
 * duration of each call — so what is exercised is the real wire format, the
 * real bearer authentication and the real merge on each side.
 */
import { randomUUID } from "node:crypto";
import { Client, type Pool } from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { getPool, query, withTenant, withoutTenantScope } from "../src/lib/db";
import { provisionBusiness } from "../src/lib/business-provisioning";
import { acknowledgePairingSession, issuePairingCode, redeemPairingCode } from "../src/lib/pairing-service";
import { applyPairingSnapshot } from "../src/lib/pairing-apply";
import { acknowledgePendingPairing, runServerPull, runServerPush } from "../src/lib/server-sync";
import { runMasterSync } from "../src/lib/master-sync-transport";
import { applySyncEvent } from "../src/lib/sync-events";
import { addItemsToOrder, createOrder, updateOrderItem } from "../src/lib/order-mutations";
import { closeOwnShift, openShift } from "../src/lib/shift-service";
import { syncClientEventId } from "../src/lib/sync-outbox";
import { resetSiteProfileGate, runSiteProfileSync } from "../src/lib/site-profile-service";
import { EMPTY_SITE_PROFILE_STATE } from "../src/lib/site-profile";
import { effectiveFeatures } from "../src/lib/features";
import { effectiveAppAvailability } from "../src/lib/app-availability-service";
import { getSetting, setSetting, SETTING_KEYS } from "../src/lib/settings";
import { parseUiInteractionSettings } from "../src/lib/ui-interaction-settings";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) throw new Error("DATABASE_URL is required for database integration tests");

/** The desktop owner the till routes act as. */
const session = vi.hoisted(() => ({ businessId: "", locationId: "", sub: "" }));

vi.mock("../src/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/auth")>();
  const granted = async () => ({
    session: {
      businessId: session.businessId,
      locationId: session.locationId,
      activeLocationId: session.locationId,
      sub: session.sub,
      role: "owner",
    },
    error: null,
  });
  const { withTenant: scoped } = await import("../src/lib/db");
  return {
    ...actual,
    requireRole: vi.fn(granted),
    requirePermission: vi.fn(granted),
    withTenantScope:
      (handler: (...args: never[]) => Promise<Response>) =>
      (...args: never[]) =>
        scoped(session.businessId, () => handler(...args)),
  };
});

vi.mock("../src/lib/setup-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/setup-state")>();
  return { ...actual, resolveActiveLocation: vi.fn(async () => ({ id: session.locationId })) };
});

const globalForPg = globalThis as unknown as { pgPool?: Pool };
const originalRole = process.env.DEPLOYMENT_ROLE;
const originalFetch = globalThis.fetch;

let centralDb: string;
let siteDb: string;

const biz = {
  businessId: "",
  locationId: "",
  ownerId: "",
  menuItemId: "",
  categoryId: "",
  inventoryItemId: "",
};

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

async function maintenance<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: maintenanceUrl() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function switchDatabase(name: string, role: "central" | "site"): Promise<void> {
  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = urlFor(name);
  process.env.DEPLOYMENT_ROLE = role;
}

async function onCentral<T>(fn: () => Promise<T>): Promise<T> {
  await switchDatabase(centralDb, "central");
  try {
    return await fn();
  } finally {
    await switchDatabase(siteDb, "site");
  }
}

const masterRoute = () => import("../src/app/api/server-sync/master/route");
const pushRoute = () => import("../src/app/api/server-sync/push/route");
const pullRoute = () => import("../src/app/api/server-sync/pull/route");

/** The desktop's fetch, answered by the central server's own route handlers. */
async function centralFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const request = new NextRequest(url, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    body: init?.body as BodyInit | undefined,
  });
  return onCentral(async () => {
    switch (url.pathname) {
      case "/api/server-sync/master":
        return request.method === "POST" ? (await masterRoute()).POST(request) : (await masterRoute()).GET(request);
      case "/api/server-sync/push":
        return (await pushRoute()).POST(request);
      case "/api/server-sync/pull":
        return (await pullRoute()).GET(request);
      case "/api/server-sync/digest":
        return (await import("../src/app/api/server-sync/digest/route")).POST(request);
      case "/api/server-sync/site-profile":
        return (await import("../src/app/api/server-sync/site-profile/route")).GET(request);
      case "/api/server-sync/order-number-lease":
        return (await import("../src/app/api/server-sync/order-number-lease/route")).POST(request);
      case "/api/pairing/acknowledge":
        return Response.json({ ok: true });
      default:
        throw new Error(`unexpected central call ${url.pathname}`);
    }
  });
}

/** One sync round from the desktop: master data both ways, then operational events both ways. */
async function syncRound() {
  const master = await withTenant(biz.businessId, () => runMasterSync(biz.businessId));
  const push = await withTenant(biz.businessId, () => runServerPush(biz.businessId));
  const pull = await withTenant(biz.businessId, () => runServerPull(biz.businessId));
  return { master, push, pull };
}

/**
 * A sync round may honestly withhold a committed row while any older
 * transaction anywhere in the CLUSTER is still in flight: the feed only hands
 * out rows whose txid is below the snapshot's xmin (migration 0190), and that
 * xmin is cluster-wide. Delivery is therefore eventual, not immediate — keep
 * rounding until the caller's own condition holds (bounded), then the literal
 * assertion runs against the converged state.
 */
async function syncUntil(condition: () => Promise<boolean>, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > deadline) {
      throw new Error(`sync did not converge within ${timeoutMs}ms`);
    }
    await syncRound();
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

beforeAll(async () => {
  centralDb = `pos_hy_c_${randomUUID().replaceAll("-", "")}`;
  siteDb = `pos_hy_s_${randomUUID().replaceAll("-", "")}`;
  for (const name of [centralDb, siteDb]) {
    await maintenance((client) => client.query(`CREATE DATABASE "${name}"`));
    await runMigrations({ databaseUrl: urlFor(name), quiet: true });
  }

  // ---- central: a business with a small menu, paired to one desktop ------
  await switchDatabase(centralDb, "central");
  const created = await provisionBusiness({
    businessName: "کافه همگام",
    ownerName: "مالک",
    email: `owner-${randomUUID()}@example.com`,
    password: "correct-horse",
    seedChartOfAccounts: true,
  });
  biz.businessId = created.businessId;
  biz.locationId = created.locationId;
  biz.ownerId = created.userId;
  session.businessId = created.businessId;
  session.locationId = created.locationId;
  session.sub = created.userId;
  await withTenant(biz.businessId, async () => {
    const category = await query<{ id: string }>(
      `INSERT INTO menu_categories (location_id, name, sort_order) VALUES ($1, 'نوشیدنی', 0) RETURNING id`,
      [biz.locationId],
    );
    biz.categoryId = category.rows[0].id;
    const item = await query<{ id: string }>(
      `INSERT INTO menu_items (location_id, category_id, name, price) VALUES ($1, $2, 'اسپرسو', 850000) RETURNING id`,
      [biz.locationId, biz.categoryId],
    );
    biz.menuItemId = item.rows[0].id;
    const inventory = await query<{ id: string }>(
      `INSERT INTO inventory_items (location_id, name, unit) VALUES ($1, 'دانه قهوه', 'g') RETURNING id`,
      [biz.locationId],
    );
    biz.inventoryItemId = inventory.rows[0].id;
  });
  const admin = await withoutTenantScope("platform", async () =>
    (
      await query<{ id: string }>(
        `INSERT INTO platform_users (email, password_hash, full_name) VALUES ($1, 'x', 'operator') RETURNING id`,
        [`admin-${randomUUID()}@example.com`],
      )
    ).rows[0].id,
  );
  const issued = await withoutTenantScope("platform", () => issuePairingCode(biz.businessId, admin, biz.locationId));
  if (!("code" in issued)) throw new Error("pairing code not issued");
  const installationId = `desktop-${randomUUID()}`;
  const redeemed = await redeemPairingCode(issued.code, "127.0.0.1", "test desktop", installationId, { maxSnapshotVersion: 7 });
  if (!redeemed.ok) throw new Error("pairing code not redeemed");
  await acknowledgePairingSession(redeemed.pairingSessionId, installationId, redeemed.snapshot.syncToken);

  // ---- desktop: apply the snapshot and switch sync on --------------------
  await switchDatabase(siteDb, "site");
  await applyPairingSnapshot(redeemed.snapshot, "https://central.example.com", {
    pairingSessionId: redeemed.pairingSessionId,
    installationId,
  });
  globalThis.fetch = vi.fn(centralFetch) as typeof fetch;
  await withTenant(biz.businessId, () => acknowledgePendingPairing(biz.businessId));
}, 240_000);

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = rootDatabaseUrl;
  if (originalRole === undefined) delete process.env.DEPLOYMENT_ROLE;
  else process.env.DEPLOYMENT_ROLE = originalRole;
  for (const name of [centralDb, siteDb]) {
    await maintenance((client) => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  }
});

describe("master data", () => {
  it("brings a customer created in the cloud to the desktop, and keeps both sides' edits to different fields", async () => {
    const partyId = await onCentral(() =>
      withTenant(biz.businessId, async () =>
        (
          await query<{ id: string }>(
            `INSERT INTO parties (business_id, name, phone) VALUES ($1, 'سارا', '09120000000') RETURNING id`,
            [biz.businessId],
          )
        ).rows[0].id,
      ),
    );

    // Pairing never carried customers; the feed does. Round until it has —
    // a withheld row (older in-flight transaction somewhere in the cluster)
    // is the rule working, not the feed dropping data.
    const firstCustomer = () =>
      withTenant(biz.businessId, () =>
        query<{ name: string; phone: string }>("SELECT name, phone FROM parties WHERE id = $1", [partyId]),
      );
    await syncUntil(async () => {
      const row = (await firstCustomer()).rows[0];
      return row !== undefined && row.name === "سارا" && row.phone === "09120000000";
    });
    const onDesktop = await firstCustomer();
    expect(onDesktop.rows[0]).toEqual({ name: "سارا", phone: "09120000000" });

    // Concurrent edits: the phone in the cloud, the address on the desktop.
    await onCentral(() =>
      withTenant(biz.businessId, () => query("UPDATE parties SET phone = '09351112222' WHERE id = $1", [partyId])),
    );
    await withTenant(biz.businessId, () => query("UPDATE parties SET address = 'شیراز' WHERE id = $1", [partyId]));

    const read = () =>
      withTenant(biz.businessId, () =>
        query<{ phone: string; address: string }>("SELECT phone, address FROM parties WHERE id = $1", [partyId]),
      );
    await syncUntil(async () => {
      const d = (await read()).rows[0];
      const c = (await onCentral(read)).rows[0];
      if (!d || !c) return false;
      return (
        d.phone === "09351112222" &&
        d.address === "شیراز" &&
        c.phone === d.phone &&
        c.address === d.address
      );
    });
    const desktop = (await read()).rows[0];
    const cloud = (await onCentral(read)).rows[0];
    expect(desktop).toEqual({ phone: "09351112222", address: "شیراز" });
    expect(cloud).toEqual(desktop);

    // Settled: another round moves nothing in either direction.
    const quiet = await syncRound();
    expect(quiet.master).toEqual({ status: "ok", pushed: 0, pulled: 0 });
  });

  it("lets the later edit win when both sides change the same field", async () => {
    const partyId = await onCentral(() =>
      withTenant(biz.businessId, async () =>
        (
          await query<{ id: string }>(`INSERT INTO parties (business_id, name) VALUES ($1, 'علی') RETURNING id`, [
            biz.businessId,
          ])
        ).rows[0].id,
      ),
    );
    await syncRound();
    await withTenant(biz.businessId, () => query("UPDATE parties SET name = 'علی (میز)' WHERE id = $1", [partyId]));
    await onCentral(() =>
      withTenant(biz.businessId, () => query("UPDATE parties SET name = 'علی رضایی' WHERE id = $1", [partyId])),
    );
    await syncRound();
    await syncRound();
    const read = () =>
      withTenant(biz.businessId, () => query<{ name: string }>("SELECT name FROM parties WHERE id = $1", [partyId]));
    // the cloud's later write is delivered when the cluster's xmin allows it.
    await syncUntil(async () => (await read()).rows[0]?.name === "علی رضایی");
    expect((await read()).rows[0].name).toBe("علی رضایی");
    expect((await onCentral(read)).rows[0].name).toBe("علی رضایی");
  });

  it("carries menu edits both ways and never overwrites a cost each side derives itself", async () => {
    await onCentral(() =>
      withTenant(biz.businessId, async () => {
        await query("UPDATE menu_items SET price = 900000 WHERE id = $1", [biz.menuItemId]);
        await query("UPDATE inventory_items SET avg_cost = 111 WHERE id = $1", [biz.inventoryItemId]);
      }),
    );
    const newItemId = await withTenant(biz.businessId, async () => {
      await query("UPDATE inventory_items SET avg_cost = 999 WHERE id = $1", [biz.inventoryItemId]);
      return (
        await query<{ id: string }>(
          `INSERT INTO menu_items (location_id, category_id, name, price) VALUES ($1, $2, 'لاته', 1200000) RETURNING id`,
          [biz.locationId, biz.categoryId],
        )
      ).rows[0].id;
    });

    const price = () =>
      withTenant(biz.businessId, () =>
        query<{ price: string }>("SELECT price::text FROM menu_items WHERE id = $1", [biz.menuItemId]),
      );
    const latte = () =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query<{ name: string; price: string }>("SELECT name, price::text FROM menu_items WHERE id = $1", [newItemId]),
        ),
      );
    await syncUntil(async () => {
      const p = (await price()).rows[0];
      const l = (await latte()).rows[0];
      return p !== undefined && l !== undefined && p.price === "900000" && l.name === "لاته" && l.price === "1200000";
    });
    const desktopPrice = await price();
    expect(desktopPrice.rows[0].price).toBe("900000");
    const cloudLatte = await latte();
    expect(cloudLatte.rows[0]).toEqual({ name: "لاته", price: "1200000" });

    const cost = () =>
      withTenant(biz.businessId, () =>
        query<{ avg_cost: string }>("SELECT avg_cost::text FROM inventory_items WHERE id = $1", [biz.inventoryItemId]),
      );
    expect(Number((await cost()).rows[0].avg_cost)).toBe(999);
    expect(Number((await onCentral(cost)).rows[0].avg_cost)).toBe(111);
  });
});

describe("retail product attributes (issue #925)", () => {
  it("syncs definition masters and variant snapshots both ways without rewriting historical values", async () => {
    const definitionId = randomUUID();
    const unusedDefinitionId = randomUUID();
    const centralParentId = `10000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    const centralChildId = `20000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    const centralSnapshotId = randomUUID();

    await onCentral(() => withTenant(biz.businessId, async () => {
      await query(
        "INSERT INTO item_attribute_definitions (id, location_id, name, options) VALUES ($1, $2, 'رنگ', ARRAY['عسلی', 'مشکی'])",
        [definitionId, biz.locationId],
      );
      await query(
        "INSERT INTO item_attribute_definitions (id, location_id, name, options) VALUES ($1, $2, 'فصل', ARRAY['تابستان', 'زمستان'])",
        [unusedDefinitionId, biz.locationId],
      );
      await query(
        "INSERT INTO items (id, location_id, name, kind) VALUES ($1, $2, 'کیف', 'variant_parent')",
        [centralParentId, biz.locationId],
      );
      await query(
        "INSERT INTO items (id, location_id, parent_item_id, name, kind) VALUES ($1, $2, $3, 'کیف عسلی', 'variant_child')",
        [centralChildId, biz.locationId, centralParentId],
      );
      await query(
        "INSERT INTO item_variant_attributes (id, item_id, name, value, attribute_definition_id) VALUES ($1, $2, 'رنگ', 'عسلی', $3)",
        [centralSnapshotId, centralChildId, definitionId],
      );
    }));

    // The feed withholds a committed row while any older transaction in the
    // cluster is still in flight (see syncUntil above), so a single round is
    // not a promise of delivery.
    await syncUntil(async () => {
      const { rows } = await withTenant(biz.businessId, () =>
        query<{ n: string }>(
          "SELECT count(*)::text AS n FROM item_variant_attributes WHERE id = $1",
          [centralSnapshotId],
        ),
      );
      return rows[0].n === "1";
    });
    const desktopInitial = await withTenant(biz.businessId, async () => ({
      definition: (await query<{ name: string; options: string[] }>(
        "SELECT name, options FROM item_attribute_definitions WHERE id = $1",
        [definitionId],
      )).rows[0],
      snapshot: (await query<{ name: string; value: string; attribute_definition_id: string }>(
        "SELECT name, value, attribute_definition_id FROM item_variant_attributes WHERE id = $1",
        [centralSnapshotId],
      )).rows[0],
      clocks: (await query<{ n: string }>(
        "SELECT count(*)::text AS n FROM sync_row_clocks WHERE business_id = $1 AND table_name IN ('item_attribute_definitions', 'item_variant_attributes') AND row_id IN ($2, $3)",
        [biz.businessId, definitionId, centralSnapshotId],
      )).rows[0].n,
    }));
    expect(desktopInitial.definition).toEqual({ name: "رنگ", options: ["عسلی", "مشکی"] });
    expect(desktopInitial.snapshot).toEqual({
      name: "رنگ",
      value: "عسلی",
      attribute_definition_id: definitionId,
    });
    expect(Number(desktopInitial.clocks)).toBeGreaterThanOrEqual(2);

    // Different fields edited offline at both authorities are merged, while
    // each variant keeps the name/value the user originally entered.
    await onCentral(() => withTenant(biz.businessId, () =>
      query("UPDATE item_attribute_definitions SET name = 'طیف رنگ' WHERE id = $1", [definitionId]),
    ));
    await withTenant(biz.businessId, () =>
      query("UPDATE item_attribute_definitions SET options = ARRAY['عسلی', 'مشکی', 'کرم'] WHERE id = $1", [definitionId]),
    );
    const readDefinition = () => withTenant(biz.businessId, () =>
      query<{ name: string; options: string[] }>("SELECT name, options FROM item_attribute_definitions WHERE id = $1", [definitionId]),
    );
    await syncUntil(async () => {
      const local = (await readDefinition()).rows[0];
      const cloud = (await onCentral(readDefinition)).rows[0];
      return local?.name === "طیف رنگ" && JSON.stringify(local?.options) === JSON.stringify(cloud?.options);
    });
    const desktopDefinition = (await readDefinition()).rows[0];
    const cloudDefinition = (await onCentral(readDefinition)).rows[0];
    expect(desktopDefinition).toEqual({ name: "طیف رنگ", options: ["عسلی", "مشکی", "کرم"] });
    expect(cloudDefinition).toEqual(desktopDefinition);
    const oldSnapshot = await withTenant(biz.businessId, () => query<{ name: string; value: string }>(
      "SELECT name, value FROM item_variant_attributes WHERE id = $1",
      [centralSnapshotId],
    ));
    expect(oldSnapshot.rows[0]).toEqual({ name: "رنگ", value: "عسلی" });

    // A variant captured on the desktop uses the shared definition ID and
    // returns to central with the same immutable display snapshot.
    const siteParentId = `30000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    const siteChildId = `40000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    const siteSnapshotId = randomUUID();
    await withTenant(biz.businessId, async () => {
      await query("INSERT INTO items (id, location_id, name, kind) VALUES ($1, $2, 'کفش', 'variant_parent')", [siteParentId, biz.locationId]);
      await query("INSERT INTO items (id, location_id, parent_item_id, name, kind) VALUES ($1, $2, $3, 'کفش کرم', 'variant_child')", [siteChildId, biz.locationId, siteParentId]);
      await query("INSERT INTO item_variant_attributes (id, item_id, name, value, attribute_definition_id) VALUES ($1, $2, 'طیف رنگ', 'کرم', $3)", [siteSnapshotId, siteChildId, definitionId]);
    });
    await syncUntil(async () => {
      const { rows } = await onCentral(() => withTenant(biz.businessId, () =>
        query<{ n: string }>(
          "SELECT count(*)::text AS n FROM item_variant_attributes WHERE id = $1",
          [siteSnapshotId],
        ),
      ));
      return rows[0].n === "1";
    });
    const cloudSnapshot = await onCentral(() => withTenant(biz.businessId, () =>
      query<{ name: string; value: string; attribute_definition_id: string }>(
        "SELECT name, value, attribute_definition_id FROM item_variant_attributes WHERE id = $1",
        [siteSnapshotId],
      ),
    ));
    expect(cloudSnapshot.rows[0]).toEqual({
      name: "طیف رنگ",
      value: "کرم",
      attribute_definition_id: definitionId,
    });

    // Unused masters can be removed and their delete tombstone converges; the
    // referenced definition remains and the historical snapshots stay intact.
    await onCentral(() => withTenant(biz.businessId, () =>
      query("DELETE FROM item_attribute_definitions WHERE id = $1", [unusedDefinitionId]),
    ));
    await syncUntil(async () => {
      const { rows } = await withTenant(biz.businessId, () =>
        query<{ n: string }>(
          "SELECT count(*)::text AS n FROM item_attribute_definitions WHERE id = $1",
          [unusedDefinitionId],
        ),
      );
      return rows[0].n === "0";
    });
    const unusedOnSite = await withTenant(biz.businessId, () => query<{ n: string }>(
      "SELECT count(*)::text AS n FROM item_attribute_definitions WHERE id = $1",
      [unusedDefinitionId],
    ));
    expect(unusedOnSite.rows[0].n).toBe("0");
    const historicalAfterDelete = await withTenant(biz.businessId, () => query<{ n: string }>(
      "SELECT count(*)::text AS n FROM item_variant_attributes WHERE id IN ($1, $2) AND name IN ('رنگ', 'طیف رنگ')",
      [centralSnapshotId, siteSnapshotId],
    ));
    expect(historicalAfterDelete.rows[0].n).toBe("2");
  });
});

describe("watch catalogue (issue #795 Phase 7)", () => {
  it("carries brand, model and structured attributes both ways — but never the serial units", async () => {
    // ---- central: a brand, a serialized model, its attributes, one unit --
    const ids = await onCentral(() =>
      withTenant(biz.businessId, async () => {
        const brand = await query<{ id: string }>(
          `INSERT INTO item_brands (location_id, name, country) VALUES ($1, 'رولکس', 'سوئیس') RETURNING id`,
          [biz.locationId],
        );
        const item = await query<{ id: string }>(
          `INSERT INTO items (location_id, name, sku, tracking, brand_id, service_interval_months)
           VALUES ($1, 'سابمارینر', 'SUB-1', 'serial', $2, 36) RETURNING id`,
          [biz.locationId, brand.rows[0].id],
        );
        await query(
          `INSERT INTO watch_item_attributes (item_id, reference_no, movement, water_resistance_m, gender)
           VALUES ($1, '126610LN', 'automatic', 300, 'men')`,
          [item.rows[0].id],
        );
        const serial = await query<{ id: string }>(
          `INSERT INTO item_serials (item_id, serial_number, unit_cost) VALUES ($1, 'SN-HYB-1', 30000000) RETURNING id`,
          [item.rows[0].id],
        );
        return { brandId: brand.rows[0].id, itemId: item.rows[0].id, serialId: serial.rows[0].id };
      }),
    );

    const catalogue = () =>
      withTenant(biz.businessId, async () => ({
        brand: (await query<{ name: string; country: string }>("SELECT name, country FROM item_brands WHERE id = $1", [ids.brandId])).rows[0],
        item: (
          await query<{ name: string; sku: string; tracking: string; brand_id: string; service_interval_months: number }>(
            "SELECT name, sku, tracking, brand_id, service_interval_months FROM items WHERE id = $1",
            [ids.itemId],
          )
        ).rows[0],
        attrs: (
          await query<{ reference_no: string; movement: string; water_resistance_m: number; gender: string }>(
            "SELECT reference_no, movement, water_resistance_m, gender FROM watch_item_attributes WHERE item_id = $1",
            [ids.itemId],
          )
        ).rows[0],
        serials: (await query<{ n: string }>("SELECT count(*)::text AS n FROM item_serials WHERE item_id = $1", [ids.itemId])).rows[0].n,
      }));
    // The catalogue arrived whole: brand, model (with its brand reference
    // intact — brands rank before items in the feed), and attributes. Round
    // until the feed has delivered it: an older in-flight transaction
    // anywhere in the cluster can hold a committed row back for a tick.
    await syncUntil(async () => {
      const got = await catalogue();
      return got.brand !== undefined && got.item !== undefined && got.attrs !== undefined;
    });
    const onDesktop = await catalogue();
    expect(onDesktop.brand).toEqual({ name: "رولکس", country: "سوئیس" });
    expect(onDesktop.item).toEqual({
      name: "سابمارینر",
      sku: "SUB-1",
      tracking: "serial",
      brand_id: ids.brandId,
      service_interval_months: 36,
    });
    expect(onDesktop.attrs).toEqual({
      reference_no: "126610LN",
      movement: "automatic",
      water_resistance_m: 300,
      gender: "men",
    });
    // The physical unit did NOT travel: serialized stock is cloud-owned, so
    // exactly one side can ever move it to sold — a serial cannot sell twice
    // across devices because only the cloud sells it at all.
    expect(onDesktop.serials).toBe("0");
    const clockTables = await withTenant(biz.businessId, () =>
      query<{ table_name: string }>(
        "SELECT DISTINCT table_name FROM sync_row_clocks WHERE business_id = $1 AND table_name LIKE '%serial%'",
        [biz.businessId],
      ),
    );
    expect(clockTables.rows).toEqual([]);

    // ---- concurrent edits to DIFFERENT fields both survive ---------------
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("UPDATE watch_item_attributes SET movement = 'quartz' WHERE item_id = $1", [ids.itemId]),
      ),
    );
    await withTenant(biz.businessId, () =>
      query("UPDATE watch_item_attributes SET dial_color = 'مشکی' WHERE item_id = $1", [ids.itemId]),
    );
    const readAttrs = () =>
      withTenant(biz.businessId, () =>
        query<{ movement: string; dial_color: string }>(
          "SELECT movement, dial_color FROM watch_item_attributes WHERE item_id = $1",
          [ids.itemId],
        ),
      );
    await syncUntil(async () => {
      const d = (await readAttrs()).rows[0];
      const c = (await onCentral(readAttrs)).rows[0];
      if (!d || !c) return false;
      return d.movement === "quartz" && d.dial_color === "مشکی" && c.movement === d.movement && c.dial_color === d.dial_color;
    });
    const desktopAttrs = (await readAttrs()).rows[0];
    const cloudAttrs = (await onCentral(readAttrs)).rows[0];
    expect(desktopAttrs).toEqual({ movement: "quartz", dial_color: "مشکی" });
    expect(cloudAttrs).toEqual(desktopAttrs);

    // The serial in the cloud sells meanwhile; nothing about the unit leaks
    // into the desktop through the feed, and the settled feed moves nothing.
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("UPDATE item_serials SET status = 'sold', sold_at = now() WHERE id = $1", [ids.serialId]),
      ),
    );
    await syncRound();
    const stillNone = await withTenant(biz.businessId, () =>
      query<{ n: string }>("SELECT count(*)::text AS n FROM item_serials WHERE item_id = $1", [ids.itemId]),
    );
    expect(stillNone.rows[0].n).toBe("0");
    const quiet = await syncRound();
    expect(quiet.master).toEqual({ status: "ok", pushed: 0, pulled: 0 });
  });

  it("removes attributes everywhere when one side clears them (all-empty upsert deletes the row)", async () => {
    const itemId = await onCentral(() =>
      withTenant(biz.businessId, async () => {
        const item = await query<{ id: string }>(
          `INSERT INTO items (location_id, name, tracking) VALUES ($1, 'دیت‌جاست', 'serial') RETURNING id`,
          [biz.locationId],
        );
        await query(`INSERT INTO watch_item_attributes (item_id, movement) VALUES ($1, 'manual')`, [item.rows[0].id]);
        return item.rows[0].id;
      }),
    );
    const readArrival = () =>
      withTenant(biz.businessId, () =>
        query<{ movement: string }>("SELECT movement FROM watch_item_attributes WHERE item_id = $1", [itemId]),
      );
    await syncUntil(async () => (await readArrival()).rows[0]?.movement === "manual");
    const arrived = await readArrival();
    expect(arrived.rows[0]?.movement).toBe("manual");

    // The desktop clears the attributes; the tombstone travels back.
    await withTenant(biz.businessId, () =>
      query("DELETE FROM watch_item_attributes WHERE item_id = $1", [itemId]),
    );
    const cloudCount = () =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query<{ n: string }>("SELECT count(*)::text AS n FROM watch_item_attributes WHERE item_id = $1", [itemId]),
        ),
      );
    await syncUntil(async () => (await cloudCount()).rows[0]?.n === "0");
    const onCloud = await cloudCount();
    expect(onCloud.rows[0].n).toBe("0");
  });
});

describe("orders", () => {
  it("re-resolves grants and revocations before offline replay and permits a current explicit grant", async () => {
    const eventId = randomUUID();
    const replay = {
      clientEventId: eventId,
      type: "order.create",
      occurredAt: new Date().toISOString(),
      payload: {
        orderId: eventId,
        type: "takeaway",
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
      },
    };
    const actor = { userId: biz.ownerId, role: "owner" as const };

    // The event was queued when this user was an owner. Current membership is
    // a kitchen-only grant with an explicit revocation: replay must deny it.
    await withTenant(biz.businessId, () => query(
      `UPDATE users SET role='kitchen',location_scope='all',permissions='{"revoked":["orders.create"]}'::jsonb
        WHERE id=$1 AND business_id=$2`,
      [biz.ownerId, biz.businessId],
    ));
    const denied = await withTenant(biz.businessId, () =>
      applySyncEvent(biz.locationId, actor, replay),
    );
    expect(denied).toMatchObject({ ok: false, error: "forbidden" });

    // Granting the capability now authorizes the same event. Stored actor role
    // and the registry's legacy permission label cannot override this live read.
    await withTenant(biz.businessId, () => query(
      `UPDATE users SET permissions='{"granted":["orders.create"]}'::jsonb
        WHERE id=$1 AND business_id=$2`,
      [biz.ownerId, biz.businessId],
    ));
    const allowed = await withTenant(biz.businessId, () =>
      applySyncEvent(biz.locationId, actor, replay),
    );
    expect(allowed).toMatchObject({ ok: true });
    const created = await withTenant(biz.businessId, () => query(
      "SELECT id FROM orders WHERE id=$1 AND location_id=$2",
      [eventId, biz.locationId],
    ));
    expect(created.rowCount).toBe(1);

    const outOfScopeId = randomUUID();
    await withTenant(biz.businessId, () => query(
      "UPDATE users SET location_scope='none' WHERE id=$1 AND business_id=$2",
      [biz.ownerId, biz.businessId],
    ));
    const outOfScope = await withTenant(biz.businessId, () => applySyncEvent(
      biz.locationId,
      actor,
      { ...replay, clientEventId: outOfScopeId, payload: { ...replay.payload, orderId: outOfScopeId } },
    ));
    expect(outOfScope).toMatchObject({ ok: false, error: "forbidden" });

    await withTenant(biz.businessId, () => query(
      "UPDATE users SET location_scope='all',is_active=false WHERE id=$1 AND business_id=$2",
      [biz.ownerId, biz.businessId],
    ));
    const inactiveId = randomUUID();
    const inactive = await withTenant(biz.businessId, () => applySyncEvent(
      biz.locationId,
      actor,
      { ...replay, clientEventId: inactiveId, payload: { ...replay.payload, orderId: inactiveId } },
    ));
    expect(inactive).toMatchObject({ ok: false, error: "forbidden" });

    await withTenant(biz.businessId, () => query(
      "UPDATE users SET role='owner',location_scope='all',is_active=true,permissions='{}'::jsonb WHERE id=$1 AND business_id=$2",
      [biz.ownerId, biz.businessId],
    ));
  });

  it("brings every change to an open bill to the cloud, not only its creation", async () => {
    const created = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        type: "takeaway",
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
      }),
    );
    if (!created.ok) throw new Error(created.error);
    const orderId = created.data.id;
    const actor = { userId: biz.ownerId, role: "owner" as const, businessId: biz.businessId };

    const added = await withTenant(biz.businessId, () =>
      addItemsToOrder({ locationId: biz.locationId, orderId, items: [{ menuItemId: biz.menuItemId, quantity: 2 }], actor }),
    );
    expect(added.ok).toBe(true);
    const firstLine = await withTenant(biz.businessId, () =>
      query<{ id: string }>("SELECT id FROM order_items WHERE order_id = $1 ORDER BY created_at, id LIMIT 1", [orderId]),
    );
    const edited = await withTenant(biz.businessId, () =>
      updateOrderItem({ locationId: biz.locationId, orderId, orderItemId: firstLine.rows[0].id, quantity: 3, actor }),
    );
    expect(edited.ok).toBe(true);

    const round = await syncRound();
    expect(round.push).toMatchObject({ status: "ok" });

    const bill = () =>
      withTenant(biz.businessId, () =>
        query<{ total: string; lines: string; units: string; order_number: string }>(
          `SELECT o.total::text, o.order_number::text,
                  (SELECT count(*) FROM order_items i WHERE i.order_id = o.id AND i.status <> 'voided')::text AS lines,
                  (SELECT sum(quantity) FROM order_items i WHERE i.order_id = o.id AND i.status <> 'voided')::text AS units
             FROM orders o WHERE o.id = $1`,
          [orderId],
        ),
      );
    const desktop = (await bill()).rows[0];
    const cloud = (await onCentral(bill)).rows[0];
    expect(desktop).toMatchObject({ lines: "2", units: "5" });
    expect(cloud).toEqual(desktop);
    // Same line ids on both sides: nothing had to be reconciled away.
    const voidedInCloud = await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("SELECT 1 FROM order_items WHERE order_id = $1 AND status = 'voided'", [orderId]),
      ),
    );
    expect(voidedInCloud.rowCount).toBe(0);
  });

  it("reconciles a bill whose creation came from an offline phone without line ids", async () => {
    // What an offline-queued phone sends: the order, but not its lines' ids.
    const orderId = randomUUID();
    const created = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        orderId,
        type: "takeaway",
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
        recordSyncEvent: false,
      }),
    );
    if (!created.ok) throw new Error(created.error);
    await withTenant(biz.businessId, () =>
      query(
        `INSERT INTO sync_events (location_id, client_event_id, event_type, payload, occurred_at, applied_at,
                                  actor_user_id, actor_role, origin)
         VALUES ($1, $2, 'order.create', $3::jsonb, now(), now(), $4, 'owner', 'local')`,
        [
          biz.locationId,
          orderId,
          JSON.stringify({ orderId, type: "takeaway", discount: { type: null }, items: [{ menuItemId: biz.menuItemId, quantity: 1 }] }),
          biz.ownerId,
        ],
      ),
    );
    await withTenant(biz.businessId, () =>
      addItemsToOrder({
        locationId: biz.locationId,
        orderId,
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        actor: { userId: biz.ownerId, role: "owner", businessId: biz.businessId },
      }),
    );

    await syncRound();

    const active = () =>
      withTenant(biz.businessId, () =>
        query<{ id: string }>(
          "SELECT id FROM order_items WHERE order_id = $1 AND status <> 'voided' ORDER BY id",
          [orderId],
        ),
      );
    const desktopLines = (await active()).rows.map((row) => row.id);
    const cloudLines = (await onCentral(active)).rows.map((row) => row.id);
    expect(desktopLines).toHaveLength(2);
    expect(cloudLines).toEqual(desktopLines);
  });

  it("settles in the cloud a bill paid at the till after lines were added to it", async () => {
    const created = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        type: "takeaway",
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
      }),
    );
    if (!created.ok) throw new Error(created.error);
    const orderId = created.data.id;
    await withTenant(biz.businessId, () =>
      addItemsToOrder({
        locationId: biz.locationId,
        orderId,
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        actor: { userId: biz.ownerId, role: "owner", businessId: biz.businessId },
      }),
    );
    const total = Number(
      (
        await withTenant(biz.businessId, () =>
          query<{ total: string }>("SELECT total::text FROM orders WHERE id = $1", [orderId]),
        )
      ).rows[0].total,
    );

    const { POST } = await import("../src/app/api/orders/[id]/pay/route");
    const response = await POST(
      new NextRequest(`http://localhost/api/orders/${orderId}/pay`, {
        method: "POST",
        body: JSON.stringify({ payments: [{ method: "cash", amount: total }] }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: orderId }) },
    );
    expect(response.status).toBe(200);

    const round = await syncRound();
    expect(round.push).toMatchObject({ status: "ok" });

    // Before order state, the cloud still held the one-line bill from
    // order.create and refused a payment for the two-line total.
    const settled = await onCentral(() =>
      withTenant(biz.businessId, () =>
        query<{ status: string; total: string; paid: string; entries: string }>(
          `SELECT o.status::text, o.total::text,
                  (SELECT coalesce(sum(amount), 0) FROM payments p WHERE p.order_id = o.id)::text AS paid,
                  (SELECT count(*) FROM journal_entries je WHERE je.source_type = 'order' AND je.source_id = o.id)::text AS entries
             FROM orders o WHERE o.id = $1`,
          [orderId],
        ),
      ),
    );
    expect(settled.rows[0]).toMatchObject({ status: "completed", total: String(total), paid: String(total) });
    expect(Number(settled.rows[0].entries)).toBeGreaterThan(0);

    // A correction to the paid bill at the till reaches the cloud's books too,
    // adding the very same line there.
    const lines = await withTenant(biz.businessId, () =>
      query<{ id: string; quantity: number }>(
        "SELECT id, quantity FROM order_items WHERE order_id = $1 AND status <> 'voided' ORDER BY created_at, id",
        [orderId],
      ),
    );
    const amend = await import("../src/app/api/orders/[id]/amend/route");
    const amended = await amend.POST(
      new NextRequest(`http://localhost/api/orders/${orderId}/amend`, {
        method: "POST",
        body: JSON.stringify({
          kind: "edit",
          reason: "یک اسپرسو دیگر",
          lines: [
            ...lines.rows.map((line) => ({ orderItemId: line.id, quantity: line.quantity })),
            { menuItemId: biz.menuItemId, quantity: 1 },
          ],
        }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: orderId }) },
    );
    expect(amended.status).toBe(200);
    await syncRound();

    const bill = () =>
      withTenant(biz.businessId, () =>
        query<{ total: string; ids: string[] }>(
          `SELECT o.total::text,
                  ARRAY(SELECT i.id::text FROM order_items i WHERE i.order_id = o.id AND i.status <> 'voided' ORDER BY i.id) AS ids
             FROM orders o WHERE o.id = $1`,
          [orderId],
        ),
      );
    const desktopBill = (await bill()).rows[0];
    expect(desktopBill.ids).toHaveLength(3);
    expect((await onCentral(bill)).rows[0]).toEqual(desktopBill);
  });

  it("keeps the till's own number on the cloud for the same bill (migration 0318)", async () => {
    const created = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        type: "takeaway",
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
      }),
    );
    if (!created.ok) throw new Error(created.error);
    const orderId = created.data.id;
    const tillNumber = await withTenant(biz.businessId, async () => {
      const { rows } = await query<{ order_number: string }>(
        "SELECT order_number::text FROM orders WHERE id = $1",
        [orderId],
      );
      return rows[0].order_number;
    });

    const readCloudNumber = () =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query<{ order_number: string }>("SELECT order_number::text FROM orders WHERE id = $1", [orderId]),
        ),
      );
    await syncUntil(async () => (await readCloudNumber()).rows[0] !== undefined);
    // The number is part of the bill: the cloud stores the sender's, it does
    // not mint a second one and it does not renumber the pulled order.
    expect((await readCloudNumber()).rows[0].order_number).toBe(tillNumber);
  });

  it("delivers a bill rung up in the cloud to the branch", async () => {
    const orderId = await onCentral(async () => {
      const created = await withTenant(biz.businessId, () =>
        createOrder({
          locationId: biz.locationId,
          type: "takeaway",
          discount: { type: null },
          items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
          openedBy: biz.ownerId,
          actorRole: "owner",
        }),
      );
      if (!created.ok) throw new Error(created.error);
      return created.data.id;
    });
    const cloudNumber = (await onCentral(() =>
      withTenant(biz.businessId, () =>
        query<{ order_number: string }>("SELECT order_number::text FROM orders WHERE id = $1", [orderId]),
      ),
    )).rows[0].order_number;

    await syncRound();

    const onDesktop = () =>
      withTenant(biz.businessId, () =>
        query<{ status: string; order_number: string }>(
          "SELECT status::text, order_number::text FROM orders WHERE id = $1",
          [orderId],
        ),
      );
    await syncUntil(async () => (await onDesktop()).rows[0]?.status === "open");
    expect((await onDesktop()).rows[0]).toEqual({ status: "open", order_number: cloudNumber });
    // Replayed here, so it is not queued to go back up.
    const echoed = await withTenant(biz.businessId, () =>
      query("SELECT 1 FROM sync_events WHERE client_event_id = $1 AND origin = 'local'", [orderId]),
    );
    expect(echoed.rowCount).toBe(0);
  });

  it("delivers a website order whose event has no actor, instead of dead-lettering it", async () => {
    // A CMS checkout writes order.create with openedBy: null — there is no till
    // user behind it. The cloud used to serialise that actor as "", which the
    // desktop cast to uuid (22P02) and dead-lettered, so the order never
    // appeared on the till.
    const orderId = await onCentral(async () => {
      const created = await withTenant(biz.businessId, () =>
        createOrder({
          locationId: biz.locationId,
          type: "takeaway",
          discount: { type: null },
          items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
          openedBy: null,
          actorRole: "cashier",
        }),
      );
      if (!created.ok) throw new Error(created.error);
      return created.data.id;
    });

    await syncRound();

    const onDesktop = () =>
      withTenant(biz.businessId, () =>
        query<{ status: string }>("SELECT status::text FROM orders WHERE id = $1", [orderId]),
      );
    await syncUntil(async () => (await onDesktop()).rows[0]?.status === "open");
    expect((await onDesktop()).rows[0]?.status).toBe("open");

    const dead = await withTenant(biz.businessId, () =>
      query(
        "SELECT 1 FROM sync_event_dead_letters WHERE business_id = $1 AND client_event_id = $2 AND status = 'open'",
        [biz.businessId, orderId],
      ),
    );
    expect(dead.rowCount).toBe(0);
  });

  it("adopts a duplicate employee party by its membership key instead of conflicting (issue #1446)", async () => {
    const employeeUserId = randomUUID();
    const cloudPartyId = randomUUID();
    const sitePartyId = randomUUID();
    const makeUser = () =>
      query(
        `INSERT INTO users (id, business_id, location_id, role, full_name, password_hash, is_active)
         VALUES ($1, $2, $3, 'cashier', 'Sync Employee', 'test-hash', true)`,
        [employeeUserId, biz.businessId, biz.locationId],
      );
    const makeParty = (id: string, name: string) =>
      query(
        `INSERT INTO parties (id, business_id, role, roles, name, employee_user_id)
         VALUES ($1, $2, 'employee', ARRAY['employee']::text[], $3, $4)`,
        [id, biz.businessId, name, employeeUserId],
      );

    // Two installs independently created a personnel file for one membership:
    // different UUIDs, same employee_user_id. The unique index makes them
    // mutually exclusive, so the old merge could only record a conflict.
    await onCentral(() => withTenant(biz.businessId, makeUser));
    await withTenant(biz.businessId, makeUser);
    await onCentral(() => withTenant(biz.businessId, () => makeParty(cloudPartyId, "Cloud Employee")));
    await withTenant(biz.businessId, () => makeParty(sitePartyId, "Site Employee"));

    const partiesForEmployee = () =>
      withTenant(biz.businessId, () =>
        query<{
          id: string;
          name: string;
          is_active: boolean;
          merged_into_id: string | null;
          employee_user_id: string | null;
        }>(
          `SELECT id, name, is_active, merged_into_id, employee_user_id
             FROM parties
            WHERE business_id = $1 AND (id = ANY($2::uuid[]) OR employee_user_id = $3)`,
          [biz.businessId, [cloudPartyId, sitePartyId], employeeUserId],
        ),
      );
    const conflicts = () =>
      withTenant(biz.businessId, () =>
        query<{ row_id: string; status: string }>(
          "SELECT row_id, status FROM sync_master_conflicts WHERE business_id = $1 AND table_name = 'parties'",
          [biz.businessId],
        ),
      );
    const oneActivePerson = (rows: Awaited<ReturnType<typeof partiesForEmployee>>["rows"]) =>
      rows.filter((row) => row.employee_user_id === employeeUserId).length === 1 &&
      rows.filter((row) => row.is_active).length === 1;

    await syncUntil(async () => {
      const [desktop, cloud] = [await partiesForEmployee(), await onCentral(partiesForEmployee)];
      return (
        oneActivePerson(desktop.rows) &&
        oneActivePerson(cloud.rows) &&
        cloud.rows.some((row) => row.id === sitePartyId && row.merged_into_id === cloudPartyId)
      );
    });

    const desktop = (await partiesForEmployee()).rows;
    const cloud = (await onCentral(partiesForEmployee)).rows;
    // Each side keeps the UUID it already had as the person, and the peer's
    // UUID that actually arrived is archived as an alias pointing at it. One
    // active personnel file per side, and no ninth conflict on the same fact.
    expect(desktop.filter((row) => row.is_active)).toHaveLength(1);
    expect(desktop.find((row) => row.is_active)?.id).toBe(sitePartyId);
    expect(cloud.filter((row) => row.is_active)).toHaveLength(1);
    expect(cloud.find((row) => row.is_active)?.id).toBe(cloudPartyId);
    expect(cloud.find((row) => row.id === sitePartyId)?.merged_into_id).toBe(cloudPartyId);
    expect((await conflicts()).rows).toEqual([]);
    expect((await onCentral(conflicts)).rows).toEqual([]);

    // A later edit under the cloud's own UUID is redirected to the adopted
    // winner; the site now receives the cloud's UUID for the first time and
    // keeps it as an alias, so nothing is written onto a second active file.
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("UPDATE parties SET name = 'Renamed By Cloud' WHERE id = $1", [cloudPartyId]),
      ),
    );
    await syncUntil(async () => {
      const rows = (await partiesForEmployee()).rows;
      return (
        rows.some((row) => row.name === "Renamed By Cloud") &&
        rows.some((row) => row.id === cloudPartyId && row.merged_into_id === sitePartyId)
      );
    });
    const afterEdit = (await partiesForEmployee()).rows;
    expect(afterEdit.filter((row) => row.is_active)).toHaveLength(1);
    expect(afterEdit.find((row) => row.is_active)?.name).toBe("Renamed By Cloud");
    expect(afterEdit.find((row) => row.id === cloudPartyId)?.merged_into_id).toBe(sitePartyId);
  });

  it("acknowledges a cloud purchase instead of waiting forever for a supplier the desktop never gets (Phase 46)", async () => {
    const clientEventId = randomUUID();
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `INSERT INTO sync_events
             (location_id, client_event_id, event_type, payload, occurred_at, applied_at, actor_user_id, actor_role, origin, schema_version)
           VALUES ($1, $2, 'inventory.purchase.created', $3, now(), now(), $4, 'owner', 'local', 1)`,
          [
            biz.locationId,
            clientEventId,
            JSON.stringify({
              purchaseId: randomUUID(),
              supplierId: randomUUID(),
              note: null,
              purchaseDate: null,
              items: [{ inventoryItemId: randomUUID(), purchaseQty: "1", totalCost: "1000" }],
            }),
            biz.ownerId,
          ],
        ),
      ),
    );

    await syncRound();

    const onDesktop = () =>
      withTenant(biz.businessId, () =>
        query<{ applied: boolean; status: string; effect_type: string }>(
          `SELECT se.applied_at IS NOT NULL AS applied, e.status, e.effect_type
             FROM sync_events se JOIN sync_domain_effects e ON e.client_event_id = se.client_event_id
            WHERE se.client_event_id = $1`,
          [clientEventId],
        ),
      );
    await syncUntil(async () => (await onDesktop()).rows[0]?.applied === true);
    expect((await onDesktop()).rows[0]).toEqual({ applied: true, status: "applied", effect_type: "cloud_owned" });
  });
});

/** A signed-in till session for the owner on the desktop (openShift needs one). */
async function desktopTillSession(): Promise<string> {
  return withTenant(biz.businessId, async () => {
    await query("INSERT INTO employees (id, business_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [biz.ownerId, biz.businessId]);
    const created = await query<{ id: string }>(
      `INSERT INTO employee_sessions (employee_id, business_id, location_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour') RETURNING id`,
      // token_hash is CHECKed to 64 characters (a sha256 hex).
      [biz.ownerId, biz.businessId, biz.locationId, (randomUUID() + randomUUID()).replaceAll("-", "")],
    );
    return created.rows[0].id;
  });
}

describe("shifts", () => {
  it("brings a shift opened and cashed up at the till to the cloud", async () => {
    const sessionId = await desktopTillSession();
    const opened = await withTenant(biz.businessId, () =>
      openShift(biz.ownerId, biz.businessId, sessionId, 5_000_000, biz.locationId, "owner"),
    );
    await withTenant(biz.businessId, () => closeOwnShift(biz.ownerId, biz.businessId, 7_500_000, "owner"));
    await syncRound();
    const cloud = await onCentral(() =>
      withTenant(biz.businessId, () =>
        query<{ employee_id: string; location_id: string; opening: string; closing: string; closed: boolean; session_id: string | null }>(
          `SELECT employee_id, location_id, opening_float::text AS opening, closing_float::text AS closing,
                  ended_at IS NOT NULL AS closed, session_id
             FROM employee_shifts WHERE id = $1`,
          [opened.id],
        ),
      ),
    );
    expect(cloud.rows[0]).toEqual({
      employee_id: biz.ownerId,
      location_id: biz.locationId,
      opening: "5000000",
      closing: "7500000",
      closed: true,
      session_id: null,
    });
  });

  it("refuses, visibly, a second open shift for the same person", async () => {
    const cloudShiftId = await onCentral(() =>
      withTenant(biz.businessId, async () => {
        await query("INSERT INTO employees (id, business_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [biz.ownerId, biz.businessId]);
        return (
          await query<{ id: string }>(
            `INSERT INTO employee_shifts (employee_id, business_id, location_id, business_date)
             VALUES ($1, $2, $3, current_date) RETURNING id`,
            [biz.ownerId, biz.businessId, biz.locationId],
          )
        ).rows[0].id;
      }),
    );
    const sessionId = await desktopTillSession();
    const desktopShift = await withTenant(biz.businessId, () =>
      openShift(biz.ownerId, biz.businessId, sessionId, null, biz.locationId, "owner"),
    );
    await syncRound();
    const deadLetters = await onCentral(() =>
      withTenant(biz.businessId, () =>
        query<{ error_code: string }>(
          `SELECT error_code FROM sync_event_dead_letters WHERE business_id = $1 AND client_event_id = $2`,
          // The outbox stores the name-derived UUID of the identity.
          [biz.businessId, syncClientEventId(`shift.opened:${desktopShift.id}`)],
        ),
      ),
    );
    expect(deadLetters.rows.map((row) => row.error_code)).toEqual(["shift_already_open"]);
    // Tidy both sides so later tests start with nobody clocked in.
    await onCentral(() =>
      withTenant(biz.businessId, () => query("UPDATE employee_shifts SET ended_at = now() WHERE id = $1", [cloudShiftId])),
    );
    await withTenant(biz.businessId, () => closeOwnShift(biz.ownerId, biz.businessId, null, "owner"));
    // Deliver that cash-up too, so no unsent work is left for the drift check.
    await syncRound();
  });
});

describe("site profile", () => {
  // Each call here stands for a tick a full interval after the last one.
  const syncProfile = () => {
    resetSiteProfileGate();
    return withTenant(biz.businessId, () => runSiteProfileSync(biz.businessId));
  };

  it("asks the cloud at most once per sync interval, however often the tick wakes", async () => {
    const routed = globalThis.fetch;
    const spy = vi.fn(routed);
    globalThis.fetch = spy as typeof fetch;
    try {
      resetSiteProfileGate();
      const at = (ms: number) => withTenant(biz.businessId, () => runSiteProfileSync(biz.businessId, new Date(ms)));
      const start = Date.now();
      await at(start);
      await at(start + 1_500); // a NOTIFY wake right after a local commit
      expect(spy).toHaveBeenCalledTimes(1);
      await at(start + 30_000);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = routed;
    }
  });

  it("brings the branch's business-day start, so both sides put an after-midnight bill on the same day", async () => {
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("UPDATE locations SET business_day_start_minutes = 1080 WHERE id = $1", [biz.locationId]),
      ),
    );
    await syncProfile();
    const desktop = await withTenant(biz.businessId, () =>
      query<{ start: number | null; day: string }>(
        `SELECT business_day_start_minutes AS start,
                app_business_date('2026-09-30T00:30:00+03:30'::timestamptz, timezone, business_day_start_minutes)::text AS day
           FROM locations WHERE id = $1`,
        [biz.locationId],
      ),
    );
    expect(desktop.rows[0]).toEqual({ start: 1080, day: "2026-09-29" });
  });

  it("brings the cloud's tax rate, pricing policy and order controls to the till", async () => {
    const writeCloudSetting = (key: string, value: unknown) =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query(
            `INSERT INTO settings (business_id, location_id, key, value)
             VALUES ($1, NULL, $2, $3::jsonb)
             ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
            [biz.businessId, key, JSON.stringify(value)],
          ),
        ),
      );
    const deleteCloudSetting = (key: string) =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query("DELETE FROM settings WHERE business_id = $1 AND location_id IS NULL AND key = $2", [
            biz.businessId,
            key,
          ]),
        ),
      );
    const readDesktop = (key: string) =>
      withTenant(biz.businessId, () =>
        query<{ value: unknown }>(
          "SELECT value FROM settings WHERE business_id = $1 AND location_id IS NULL AND key = $2",
          [biz.businessId, key],
        ),
      );

    await writeCloudSetting("tax.config", { defaultRate: 9 });
    await writeCloudSetting("pricing.config", { defaultMarginPercent: 35, overheadMode: "manual" });
    await writeCloudSetting("orders.controls", { cashierDiscountLimitPercent: 10 });
    await syncProfile();

    expect((await readDesktop("tax.config")).rows[0]?.value).toEqual({ defaultRate: 9 });
    expect((await readDesktop("pricing.config")).rows[0]?.value).toEqual({
      defaultMarginPercent: 35,
      overheadMode: "manual",
    });
    expect((await readDesktop("orders.controls")).rows[0]?.value).toEqual({
      cashierDiscountLimitPercent: 10,
    });

    // A later cloud edit reaches the till; a setting the cloud removes is
    // removed locally too, so an offline bill cannot keep using a rate the
    // business has since cleared.
    await writeCloudSetting("tax.config", { defaultRate: 10 });
    await deleteCloudSetting("pricing.config");
    await syncProfile();
    expect((await readDesktop("tax.config")).rows[0]?.value).toEqual({ defaultRate: 10 });
    expect((await readDesktop("pricing.config")).rows).toHaveLength(0);
  });

  it("brings the cloud's UI interaction policy to the till (issue #1448)", async () => {
    const policy = {
      version: 1,
      paymentConfirmation: "confirm-dialog",
      paymentHoldMs: 1000,
      addOnMode: "buttons",
      addOnHoldMs: 2000,
      doubleTapEnabled: false,
      doubleTapWindowMs: 300,
    };
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `INSERT INTO settings (business_id, location_id, key, value)
           VALUES ($1, NULL, 'ui.interaction.v1', $2::jsonb)
           ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
          [biz.businessId, JSON.stringify(policy)],
        ),
      ),
    );
    await syncProfile();

    // The till's own read path resolves this stored business row, so the POS no
    // longer falls back to the installed hold/4000 ms defaults.
    const resolved = await withTenant(biz.businessId, async () =>
      parseUiInteractionSettings(await getSetting(biz.businessId, SETTING_KEYS.uiInteraction)),
    );
    expect(resolved).toEqual(policy);

    // A malformed policy is refused as a whole, not landed and not half-applied.
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `UPDATE settings SET value = '{"version":1,"paymentConfirmation":"tap"}'::jsonb
            WHERE business_id = $1 AND location_id IS NULL AND key = 'ui.interaction.v1'`,
          [biz.businessId],
        ),
      ),
    );
    const refused = await syncProfile();
    expect(refused.lastError).toBe("invalid_site_profile");
    const kept = await withTenant(biz.businessId, async () =>
      parseUiInteractionSettings(await getSetting(biz.businessId, SETTING_KEYS.uiInteraction)),
    );
    expect(kept).toEqual(policy);

    // Restore the cloud and force a tick: the failure armed a backoff, and the
    // later tests share this business.
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `UPDATE settings SET value = $2::jsonb
            WHERE business_id = $1 AND location_id IS NULL AND key = 'ui.interaction.v1'`,
          [biz.businessId, JSON.stringify(policy)],
        ),
      ),
    );
    const recovered = await withTenant(biz.businessId, () =>
      runSiteProfileSync(biz.businessId, new Date(), { force: true }),
    );
    expect(recovered.lastError).toBeNull();
  });

  it("brings the cloud's order-control override, and clears a stale local branch row (issue #1459)", async () => {
    const businessPolicy = {
      cashierDiscountLimitPercent: 7,
      wholeOrderVoidRequiresManager: true,
      postKitchenChangeRequiresManager: true,
    };
    const branchPolicy = {
      cashierDiscountLimitPercent: 3,
      wholeOrderVoidRequiresManager: false,
      postKitchenChangeRequiresManager: false,
    };
    const writeCloud = (locationId: string | null, value: unknown) =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query(
            `INSERT INTO settings (business_id, location_id, key, value)
             VALUES ($1, $2, 'orders.controls', $3::jsonb)
             ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
            [biz.businessId, locationId, JSON.stringify(value)],
          ),
        ),
      );
    const deleteCloudBranch = () =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query("DELETE FROM settings WHERE business_id = $1 AND location_id = $2 AND key = 'orders.controls'", [
            biz.businessId,
            biz.locationId,
          ]),
        ),
      );
    const desktopRows = () =>
      withTenant(biz.businessId, () =>
        query<{ location_id: string | null; value: unknown }>(
          "SELECT location_id, value FROM settings WHERE business_id = $1 AND key = 'orders.controls' ORDER BY location_id",
          [biz.businessId],
        ),
      );

    await writeCloud(null, businessPolicy);
    await writeCloud(biz.locationId, branchPolicy);
    await syncProfile();

    let rows = (await desktopRows()).rows;
    expect(rows.find((row) => row.location_id === null)?.value).toEqual(businessPolicy);
    expect(rows.find((row) => row.location_id === biz.locationId)?.value).toEqual(branchPolicy);

    // The cloud has no branch override any more: the branch row goes with it,
    // rather than shadowing the cloud's business value forever.
    await deleteCloudBranch();
    await syncProfile();
    rows = (await desktopRows()).rows;
    expect(rows.filter((row) => row.location_id === biz.locationId)).toHaveLength(0);
    expect(rows.find((row) => row.location_id === null)?.value).toEqual(businessPolicy);

    // The stale-shadow case: a till that already holds a local branch row keeps
    // it until the cloud's profile says there is no override — then the local
    // row is deleted and the till resolves the cloud's business policy.
    await withTenant(biz.businessId, () =>
      query(
        `INSERT INTO settings (business_id, location_id, key, value)
         VALUES ($1, $2, 'orders.controls', $3::jsonb)
         ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [biz.businessId, biz.locationId, JSON.stringify({ cashierDiscountLimitPercent: 1, wholeOrderVoidRequiresManager: false, postKitchenChangeRequiresManager: false })],
      ),
    );
    await syncProfile();
    rows = (await desktopRows()).rows;
    expect(rows.filter((row) => row.location_id === biz.locationId)).toHaveLength(0);

    const { GET } = await import("../src/app/api/settings/order-controls/route");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ policy: businessPolicy, businessPolicy, hasBranchOverride: false });
  });

  it("brings the cloud's print behavior to the till at both scopes", async () => {
    const writePrint = (locationId: string | null, policy: unknown) =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query(
            `INSERT INTO settings (business_id, location_id, key, value)
             VALUES ($1, $2, 'printing.behavior', $3::jsonb)
             ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
            [biz.businessId, locationId, JSON.stringify(policy)],
          ),
        ),
      );
    const readDesktopPrint = () =>
      withTenant(biz.businessId, () =>
        query<{ location_id: string | null; value: unknown }>(
          "SELECT location_id, value FROM settings WHERE business_id = $1 AND key = 'printing.behavior'",
          [biz.businessId],
        ),
      );

    await writePrint(null, { receipt: { mode: "manual", notifications: "failures" } });
    await writePrint(biz.locationId, { kitchen: { mode: "disabled", notifications: "off" } });
    await syncProfile();

    const applied = await readDesktopPrint();
    expect(applied.rows.find((row) => row.location_id === null)?.value).toEqual({
      receipt: { mode: "manual", notifications: "failures" },
    });
    expect(applied.rows.find((row) => row.location_id === biz.locationId)?.value).toEqual({
      kitchen: { mode: "disabled", notifications: "off" },
    });

    // Deleting the branch override on the cloud clears only the branch row: the
    // business default stays, which is what the till's inheritance shows.
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          "DELETE FROM settings WHERE business_id = $1 AND location_id = $2 AND key = 'printing.behavior'",
          [biz.businessId, biz.locationId],
        ),
      ),
    );
    await syncProfile();
    const cleared = await readDesktopPrint();
    expect(cleared.rows.filter((row) => row.location_id === biz.locationId)).toHaveLength(0);
    expect(cleared.rows.find((row) => row.location_id === null)?.value).toEqual({
      receipt: { mode: "manual", notifications: "failures" },
    });
  });

  it("asks the cloud on a forced refresh, not from the tick's gate", async () => {
    // One ordinary tick starts the 30-second gate.
    await syncProfile();
    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `INSERT INTO settings (business_id, location_id, key, value)
           VALUES ($1, NULL, 'tax.config', '{"defaultRate": 12}'::jsonb)
           ON CONFLICT (business_id, location_id, key) DO UPDATE SET value = EXCLUDED.value`,
          [biz.businessId],
        ),
      ),
    );
    const forced = await withTenant(biz.businessId, () =>
      runSiteProfileSync(biz.businessId, new Date(), { force: true }),
    );
    expect(forced.lastError).toBeNull();
    const rate = await withTenant(biz.businessId, () =>
      query<{ value: unknown }>(
        "SELECT value FROM settings WHERE business_id = $1 AND location_id IS NULL AND key = 'tax.config'",
        [biz.businessId],
      ),
    );
    expect(rate.rows[0]?.value).toEqual({ defaultRate: 12 });
  });

  it("follows the cloud's switches: the assistant on, then off, and an app under maintenance", async () => {
    const setAssistant = (enabled: boolean) =>
      onCentral(() =>
        withTenant(biz.businessId, () =>
          query(
            `INSERT INTO business_features (business_id, flag_key, enabled) VALUES ($1, 'ai_assistant', $2)
             ON CONFLICT (business_id, flag_key) DO UPDATE SET enabled = EXCLUDED.enabled`,
            [biz.businessId, enabled],
          ),
        ),
      );
    await setAssistant(true);
    await syncProfile();
    expect((await withTenant(biz.businessId, () => effectiveFeatures(biz.businessId))).ai_assistant).toBe(true);
    await setAssistant(false);
    await syncProfile();
    expect((await withTenant(biz.businessId, () => effectiveFeatures(biz.businessId))).ai_assistant).toBe(false);

    // An unchanged profile is still applied: a local edit to the cloud's copy is repaired.
    await withTenant(biz.businessId, () =>
      query("DELETE FROM business_features WHERE business_id = $1 AND flag_key = 'ai_assistant'", [biz.businessId]),
    );
    await syncProfile();
    const restored = await withTenant(biz.businessId, () =>
      query<{ enabled: boolean }>(
        "SELECT enabled FROM business_features WHERE business_id = $1 AND flag_key = 'ai_assistant'",
        [biz.businessId],
      ),
    );
    expect(restored.rows).toEqual([{ enabled: false }]);

    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query(
          `INSERT INTO business_app_availability (business_id, app_key, state) VALUES ($1, 'growth', 'maintenance')
           ON CONFLICT (business_id, app_key) DO UPDATE SET state = EXCLUDED.state`,
          [biz.businessId],
        ),
      ),
    );
    await syncProfile();
    expect((await withTenant(biz.businessId, () => effectiveAppAvailability(biz.businessId))).growth.state).toBe("maintenance");
  });

  it("keeps the last copy and backs off when the cloud refuses", async () => {
    const routed = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response("", { status: 502 })) as typeof fetch;
    try {
      const failed = await syncProfile();
      expect(failed.lastError).toBe("site_profile_rejected: HTTP 502");
      expect(failed.nextAttemptAt).not.toBeNull();
      expect(failed.hash).not.toBeNull();
      const start = await withTenant(biz.businessId, () =>
        query<{ start: number | null }>("SELECT business_day_start_minutes AS start FROM locations WHERE id = $1", [biz.locationId]),
      );
      expect(start.rows[0].start).toBe(1080);
      // Inside the backoff window the cloud is not asked again.
      await syncProfile();
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = routed;
      await withTenant(biz.businessId, () => setSetting(biz.businessId, SETTING_KEYS.siteProfileState, EMPTY_SITE_PROFILE_STATE));
    }
  });
});

describe("drift check", () => {
  it("finds the two sides agreeing on settled days, and reports a day that differs", async () => {
    // Settled bills from the tests above, moved to yesterday on both sides so
    // they fall inside the compared window (today is still trading).
    const backdate = () =>
      withTenant(biz.businessId, () =>
        query("UPDATE orders SET opened_at = opened_at - interval '1 day' WHERE status = 'completed'"),
      );
    await backdate();
    await onCentral(backdate);
    const { runDriftCheck } = await import("../src/lib/sync-health-service");
    const now = new Date();

    const agreed = await withTenant(biz.businessId, () => runDriftCheck(biz.businessId, now));
    expect(agreed).toMatchObject({ status: "ok", days: [] });

    await onCentral(() =>
      withTenant(biz.businessId, () =>
        query("UPDATE orders SET total = total + 10 WHERE status = 'completed' AND sync_state_hlc IS NOT NULL"),
      ),
    );
    const later = new Date(now.getTime() + 2 * 60 * 60_000);
    const drifted = await withTenant(biz.businessId, () => runDriftCheck(biz.businessId, later));
    expect(drifted.status).toBe("drift");
    expect(drifted.days).toHaveLength(1);

    const { getSyncHealth } = await import("../src/lib/sync-health-service");
    const health = await withTenant(biz.businessId, () => getSyncHealth(biz.businessId, later));
    expect(health.level).toBe("error");
    expect(health.issues.map((issue) => issue.code)).toContain("drift");
  });

  it("reconciles floor_sections, dining_tables geometry/notes, reservations, table_sessions, and multiple simultaneous table orders across desktop and cloud", async () => {
    const sectionId = randomUUID();
    const tableId = randomUUID();
    const reservationId = randomUUID();

    // 1. Create floor_section and dining_table (with geometry + note) on cloud
    await onCentral(() =>
      withTenant(biz.businessId, async () => {
        await query(
          `INSERT INTO floor_sections (id, location_id, name, color, assigned_waiter_id, sort_order)
           VALUES ($1, $2, 'تراس تابستانی', '#0f766e', $3, 3)`,
          [sectionId, biz.locationId, biz.ownerId],
        );
        await query(
          `INSERT INTO dining_tables (id, location_id, section_id, name, capacity, status, pos_x, pos_y, width, height, shape, sort_order, note, is_active)
           VALUES ($1, $2, $3, 'میز سینک ۱۰', 6, 'seated', 320, 180, 140, 100, 'booth', 4, 'میز کنار پنجره', TRUE)`,
          [tableId, biz.locationId, sectionId],
        );
      }),
    );

    const pullFloor = await syncRound();
    expect(pullFloor.pull).toMatchObject({ status: "ok" });
    await syncUntil(async () => {
      const r = await withTenant(biz.businessId, () =>
        query("SELECT 1 FROM dining_tables WHERE id = $1", [tableId]),
      );
      return r.rowCount === 1;
    });

    // Verify desktop received floor_section and dining_table geometry + note
    const desktopTable = await withTenant(biz.businessId, () =>
      query<{
        section_id: string;
        name: string;
        status: string;
        pos_x: number;
        pos_y: number;
        width: number;
        height: number;
        shape: string;
        note: string;
      }>(
        `SELECT section_id, name, status::text AS status, pos_x, pos_y, width, height, shape, note
           FROM dining_tables WHERE id = $1`,
        [tableId],
      ),
    );
    expect(desktopTable.rows[0]).toMatchObject({
      section_id: sectionId,
      name: "میز سینک ۱۰",
      status: "seated",
      pos_x: 320,
      pos_y: 180,
      width: 140,
      height: 100,
      shape: "booth",
      note: "میز کنار پنجره",
    });

    // 2. Open a table_session, link a seated reservation, and create two simultaneous orders A & B on desktop
    const { openSession, recordReservationState } = await import(
      "../src/lib/table-session-service"
    );

    let sessionId = "";
    await withTenant(biz.businessId, async () => {
      const client = await getPool().connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO reservations (id, location_id, table_id, customer_name, customer_phone, party_size, reserved_at, duration_minutes, status, note, created_by)
           VALUES ($1, $2, $3, 'مهمان رزرو', '09120001122', 4, now(), 90, 'booked', 'تست سینک', $4)`,
          [reservationId, biz.locationId, tableId, biz.ownerId],
        );
        const opened = await openSession(client, {
          locationId: biz.locationId,
          tableIds: [tableId],
          partySize: 4,
          guestName: "مهمان رزرو",
          reservationId,
          openedBy: biz.ownerId,
          checkUpcomingReservations: false,
        });
        sessionId = opened.id;
        await client.query(
          `UPDATE reservations SET status = 'seated', seated_session_id = $2 WHERE id = $1`,
          [reservationId, sessionId],
        );
        await recordReservationState(client, {
          businessId: biz.businessId,
          locationId: biz.locationId,
          reservationId,
          actor: { userId: biz.ownerId },
        });
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    });

    const orderA = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        type: "dine_in",
        tableId,
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 1 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
      }),
    );
    const orderB = await withTenant(biz.businessId, () =>
      createOrder({
        locationId: biz.locationId,
        type: "dine_in",
        tableId,
        discount: { type: null },
        items: [{ menuItemId: biz.menuItemId, quantity: 2 }],
        openedBy: biz.ownerId,
        actorRole: "owner",
      }),
    );
    if (!orderA.ok || !orderB.ok) throw new Error("Failed to create dine-in orders");

    const pushFloor = await syncRound();
    expect(pushFloor.push).toMatchObject({ status: "ok" });
    await syncUntil(async () => {
      const r = await onCentral(() =>
        withTenant(biz.businessId, () =>
          query("SELECT count(*)::int AS c FROM orders WHERE id = ANY($1::uuid[])", [
            [orderA.data.id, orderB.data.id],
          ]),
        ),
      );
      return Number(r.rows[0]?.c ?? 0) === 2;
    });

    // Verify cloud received table_session, table_session_tables, seated reservation, and both simultaneous orders linked to sessionId
    await onCentral(() =>
      withTenant(biz.businessId, async () => {
        const cloudSession = await query<{ status: string; reservation_id: string }>(
          `SELECT status, reservation_id FROM table_sessions WHERE id = $1`,
          [sessionId],
        );
        expect(cloudSession.rows[0]).toMatchObject({
          status: "open",
          reservation_id: reservationId,
        });

        const cloudReservation = await query<{ status: string; seated_session_id: string }>(
          `SELECT status, seated_session_id FROM reservations WHERE id = $1`,
          [reservationId],
        );
        expect(cloudReservation.rows[0]).toMatchObject({
          status: "seated",
          seated_session_id: sessionId,
        });

        const cloudOrders = await query<{ id: string; table_session_id: string; status: string }>(
          `SELECT id, table_session_id, status::text AS status
             FROM orders WHERE id = ANY($1::uuid[]) ORDER BY opened_at, id`,
          [[orderA.data.id, orderB.data.id]],
        );
        expect(cloudOrders.rows).toHaveLength(2);
        expect(cloudOrders.rows.every((o) => o.table_session_id === sessionId && o.status === "open")).toBe(true);
      }),
    );
  });
});

describe("the pull cursor", () => {
  it("never hands out a row ahead of an earlier one that is still committing", async () => {
    await onCentral(async () => {
      const pool = getPool();
      const slow = await pool.connect();
      const fast = await pool.connect();
      const insert = (client: typeof slow) =>
        client.query(
          `INSERT INTO sync_events (location_id, client_event_id, event_type, payload, occurred_at, applied_at, origin)
           VALUES ($1, $2, 'order_item.status', '{}'::jsonb, now(), now(), 'local') RETURNING id::text, txid::text`,
          [biz.locationId, randomUUID()],
        );
      try {
        await slow.query("SELECT set_config('app.rls_bypass', 'on', false)");
        await fast.query("SELECT set_config('app.rls_bypass', 'on', false)");
        const { rows: cursorRows } = await slow.query<{ txid: string }>(
          "SELECT coalesce(max(txid)::text, '0') AS txid FROM sync_events",
        );
        const cursor = cursorRows[0].txid;

        await slow.query("BEGIN");
        const early = (await insert(slow)).rows[0];
        const late = (await insert(fast)).rows[0]; // autocommits
        expect(Number(late.id)).toBeGreaterThan(Number(early.id));

        // The later row has committed, the earlier one has not: a reader must
        // not move past the earlier one's position.
        const visibleWhileOpen = await fast.query<{ id: string }>(
          `SELECT id::text FROM sync_events
            WHERE txid > $1::xid8 AND txid < pg_snapshot_xmin(pg_current_snapshot())`,
          [cursor],
        );
        expect(visibleWhileOpen.rows.map((row) => row.id)).not.toContain(late.id);

        await slow.query("COMMIT");
        // The rule only shows rows whose txid is below the snapshot's xmin, and
        // that xmin is cluster-wide: any older transaction still in flight —
        // even in ANOTHER database — holds it down, and the reader withholds
        // committed rows until it drains (the next tick then delivers them;
        // migration 0190). Wait until everything older than the late row has
        // finished; then the answer must be exactly these two rows.
        const drainDeadline = Date.now() + 10_000;
        for (;;) {
          const drain = await fast.query<{ ready: boolean }>(
            `SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::xid8 AS ready`,
            [late.txid],
          );
          if (drain.rows[0].ready) break;
          if (Date.now() > drainDeadline) break;
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
        const visibleAfter = await fast.query<{ id: string }>(
          `SELECT id::text FROM sync_events
            WHERE txid > $1::xid8 AND txid < pg_snapshot_xmin(pg_current_snapshot())
            ORDER BY txid, id`,
          [cursor],
        );
        expect(visibleAfter.rows.map((row) => row.id)).toEqual([early.id, late.id]);
      } finally {
        await slow.query("ROLLBACK").catch(() => {});
        slow.release();
        fast.release();
      }
    });
  });
});
