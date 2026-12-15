/**
 * Issue #1573 — desktop branch selection and the site/branch pairing guard.
 *
 * A paired Hybrid or Full-Offline install is one branch. This suite drives the
 * real route handlers against a migrated schema as a site process and proves:
 *
 *  - the active/accessible branch list is pinned to the paired branch;
 *  - a forged or stale `activeLocationId`/request body cannot move a local
 *    write to another branch, even for an owner;
 *  - a branch the member cannot reach is a refusal, never a fallback;
 *  - deactivating the paired branch fails closed with an explanation;
 *  - an open shift blocks a switch in an unpinned install (the existing rule,
 *    re-proven beside the new guard);
 *  - revocation of an assignment removes the branch on the next read;
 *  - a cross-tenant branch id is refused; and
 *  - the sync push guard refuses an unresolved pairing before claiming rows.
 */
import { randomUUID } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) throw new Error("DATABASE_URL is required for database integration tests");

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
  }),
  headers: async () => new Headers(),
}));

let databaseName: string;
let db: Client;

let dbLib: typeof import("../src/lib/db");
let authLib: typeof import("../src/lib/auth");
let employeeService: typeof import("../src/lib/employee-service");
let settingsLib: typeof import("../src/lib/settings");
let setupState: typeof import("../src/lib/setup-state");
let serverSync: typeof import("../src/lib/server-sync");
let switchLocationRoute: typeof import("../src/app/api/auth/switch-location/route");

const previousDeploymentRole = process.env.DEPLOYMENT_ROLE;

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

beforeAll(async () => {
  process.env.DEPLOYMENT_ROLE = "site";
  databaseName = `pos_desktop_branch_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();

  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  authLib = await import("../src/lib/auth");
  employeeService = await import("../src/lib/employee-service");
  settingsLib = await import("../src/lib/settings");
  setupState = await import("../src/lib/setup-state");
  serverSync = await import("../src/lib/server-sync");
  switchLocationRoute = await import("../src/app/api/auth/switch-location/route");
}, 300_000);

afterAll(async () => {
  if (previousDeploymentRole === undefined) delete process.env.DEPLOYMENT_ROLE;
  else process.env.DEPLOYMENT_ROLE = previousDeploymentRole;
  await db?.end();
  await dbLib?.getPool().end().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
});

beforeEach(async () => {
  cookieJar.clear();
  await db.query("DELETE FROM businesses");
});

interface Seeded {
  businessId: string;
  main: string;
  north: string;
}

function randomLabel(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

async function seedBusiness(
  profile: "local" | "hybrid",
  options: { locations?: string[] } = {},
): Promise<Seeded> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO businesses (name, slug, subdomain) VALUES ($1, $2, $2) RETURNING id`,
    [`Desktop Branch ${randomUUID().slice(0, 6)}`, randomLabel("db")],
  );
  const businessId = rows[0].id;
  const names = options.locations ?? ["Main", "North"];
  const ids: string[] = [];
  for (const name of names) {
    const created = await db.query<{ id: string }>(
      `INSERT INTO locations (business_id, name, color)
       VALUES ($1, $2, CASE WHEN $2 = 'Main' THEN 'slate' ELSE 'rose' END) RETURNING id`,
      [businessId, name],
    );
    ids.push(created.rows[0].id);
  }
  // The first row is main; the second (when present) is north.
  await db.query(
    `INSERT INTO settings (business_id, location_id, key, value)
     VALUES ($1, NULL, $2, $3)`,
    [
      businessId,
      settingsLib.SETTING_KEYS.deploymentProfile,
      JSON.stringify({ profile, pairedAt: new Date().toISOString() }),
    ],
  );
  return { businessId, main: ids[0], north: ids[1] ?? ids[0] };
}

async function pinHybrid(seeded: Seeded, locationId: string | null): Promise<void> {
  await dbLib.withTenant(seeded.businessId, () =>
    settingsLib.setSetting(seeded.businessId, settingsLib.SETTING_KEYS.serverSyncConfig, {
      enabled: true,
      remoteUrl: "https://cloud.example.test",
      token: "POS1-stub-token-0000000000000000",
      siteDeviceId: randomUUID(),
      locationId,
      batchSize: 100,
    }),
  );
}

async function enrollLocal(seeded: Seeded, cloudLocationId: string): Promise<void> {
  await db.query(
    `INSERT INTO local_cloud_activations
       (business_id, installation_id, cloud_business_id, cloud_location_id,
        cloud_origin, cloud_installation_public_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      seeded.businessId,
      `install-${randomUUID()}`,
      seeded.businessId,
      cloudLocationId,
      "https://cloud.example.test",
      `pub-${randomUUID()}`,
    ],
  );
}

interface SeededMember {
  id: string;
  businessId: string;
  role: "owner" | "manager" | "cashier";
  locationId: string | null;
}

async function createMember(
  seeded: Seeded,
  role: SeededMember["role"],
  options: {
    locationId?: string | null;
    locationScope?: "all" | "selected" | "home" | "none";
    assigned?: string[];
  } = {},
): Promise<SeededMember> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, location_id, location_scope)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      seeded.businessId,
      role,
      `${role}-${randomUUID().slice(0, 4)}`,
      options.locationId ?? null,
      options.locationScope ?? (role === "owner" ? "all" : "home"),
    ],
  );
  const id = rows[0].id;
  for (const locationId of options.assigned ?? []) {
    await db.query(`INSERT INTO user_locations (user_id, location_id) VALUES ($1, $2)`, [
      id,
      locationId,
    ]);
  }
  return { id, businessId: seeded.businessId, role, locationId: options.locationId ?? null };
}

async function sessionToken(
  member: SeededMember,
  activeLocationId?: string,
): Promise<string> {
  const { session } = await dbLib.withTenant(member.businessId, () =>
    employeeService.createSession(member.id, member.businessId, {
      loginMethod: "pin",
      locationId: member.locationId,
    }),
  );
  return authLib.signSession({
    sub: member.id,
    role: member.role,
    businessId: member.businessId,
    locationId: member.locationId,
    ...(activeLocationId ? { activeLocationId } : {}),
    fullName: "Member",
    employeeSessionId: session.id,
    recentAuthAt: Math.floor(Date.now() / 1000),
  });
}

async function callSwitch(locationId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = new NextRequest("http://localhost/api/auth/switch-location", {
    method: "POST",
    body: JSON.stringify({ locationId }),
    headers: { "content-type": "application/json", "user-agent": "Vitest Browser" },
  });
  try {
    const response = (await switchLocationRoute.POST(request)) as NextResponse;
    const body = (await response.clone().json().catch(() => ({}))) as Record<string, unknown>;
    return { status: response.status, body };
  } catch (error) {
    console.error(error);
    return { status: 500, body: {} };
  }
}

describe("a paired Hybrid site is one branch", () => {
  it("clamps reads and forged switches to the paired branch", async () => {
    const seeded = await seedBusiness("hybrid");
    await pinHybrid(seeded, seeded.main);
    const owner = await createMember(seeded, "owner");
    const token = await sessionToken(owner, seeded.north);
    cookieJar.set(authLib.SESSION_COOKIE, token);

    const forgedSession = {
      sub: owner.id,
      role: "owner" as const,
      businessId: seeded.businessId,
      locationId: null,
      activeLocationId: seeded.north,
      fullName: "Owner",
      platformUserId: null,
    };

    await dbLib.withTenant(seeded.businessId, async () => {
      const resolved = await setupState.resolveActiveLocation(forgedSession);
      expect(resolved?.id).toBe(seeded.main);

      const accessible = await setupState.accessibleLocationsFor(forgedSession);
      expect(accessible.locations.map((location) => location.id)).toEqual([seeded.main]);
      expect(accessible.canSwitch).toBe(false);
      expect(accessible.businessLocationCount).toBe(2);
      expect(accessible.sitePinned).toBe(true);
      expect(accessible.siteBranchError).toBeNull();

      const ids = await setupState.accessibleLocationIdsForUser(seeded.businessId, owner.id);
      expect(ids).toEqual([seeded.main]);

      // An explicit requested branch is ignored too: the route that asks for
      // one gets the pinned branch back, which its own `resolved.id ===
      // requestedLocation` check turns into a 403.
      const requested = await setupState.resolveActiveLocationForUser(
        seeded.businessId,
        owner.id,
        seeded.north,
      );
      expect(requested?.id).toBe(seeded.main);
    });

    const otherBranch = await callSwitch(seeded.north);
    expect(otherBranch.status).toBe(409);
    expect(otherBranch.body).toMatchObject({
      error: "site_branch_mismatch",
      locationId: seeded.main,
    });

    // A forged / foreign branch id is refused for the same reason.
    const forged = await callSwitch(randomUUID());
    expect(forged.status).toBe(409);
    expect(forged.body).toMatchObject({ error: "site_branch_mismatch" });

    const sameBranch = await callSwitch(seeded.main);
    expect(sameBranch.status).toBe(200);
  });

  it("refuses a branch the member cannot reach instead of falling back", async () => {
    const seeded = await seedBusiness("hybrid");
    await pinHybrid(seeded, seeded.main);
    const cashier = await createMember(seeded, "cashier", {
      locationId: seeded.north,
      locationScope: "home",
    });
    const token = await sessionToken(cashier);
    cookieJar.set(authLib.SESSION_COOKIE, token);

    const session = {
      sub: cashier.id,
      role: "cashier" as const,
      businessId: seeded.businessId,
      locationId: seeded.north,
      fullName: "Cashier",
      platformUserId: null,
    };

    await dbLib.withTenant(seeded.businessId, async () => {
      expect(await setupState.resolveActiveLocation(session)).toBeNull();
      const accessible = await setupState.accessibleLocationsFor(session);
      expect(accessible.locations).toEqual([]);
      expect(accessible.canSwitch).toBe(false);
      expect(accessible.sitePinned).toBe(true);
      expect(accessible.siteBranchError).toBe("branch_not_accessible");
    });

    const attempt = await callSwitch(seeded.north);
    expect(attempt.status).toBe(409);
    expect(attempt.body).toMatchObject({ error: "site_branch_mismatch" });
  });

  it("fails closed when the paired branch is deactivated", async () => {
    const seeded = await seedBusiness("hybrid");
    await pinHybrid(seeded, seeded.main);
    const owner = await createMember(seeded, "owner");
    const token = await sessionToken(owner);
    cookieJar.set(authLib.SESSION_COOKIE, token);
    await db.query("UPDATE locations SET is_active = false WHERE id = $1", [seeded.main]);

    const session = {
      sub: owner.id,
      role: "owner" as const,
      businessId: seeded.businessId,
      locationId: null,
      fullName: "Owner",
      platformUserId: null,
    };

    await dbLib.withTenant(seeded.businessId, async () => {
      expect(await setupState.resolveActiveLocation(session)).toBeNull();
      const accessible = await setupState.accessibleLocationsFor(session);
      expect(accessible.locations).toEqual([]);
      expect(accessible.sitePinned).toBe(true);
      expect(accessible.siteBranchError).toBe("branch_not_local");
    });

    const attempt = await callSwitch(seeded.north);
    expect(attempt.status).toBe(409);
    expect(attempt.body).toMatchObject({
      error: "site_branch_unresolved",
      reason: "branch_not_local",
    });
  });

  it("refuses a cross-tenant branch id", async () => {
    const seeded = await seedBusiness("local");
    const foreign = await seedBusiness("local");
    const owner = await createMember(seeded, "owner");
    const token = await sessionToken(owner);
    cookieJar.set(authLib.SESSION_COOKIE, token);

    const attempt = await callSwitch(foreign.main);
    expect(attempt.status).toBe(403);
    expect(attempt.body).toMatchObject({ error: "forbidden" });
  });
});

describe("a paired Full Offline install is one branch", () => {
  it("pins an activated install to its bound local branch and refuses another", async () => {
    const seeded = await seedBusiness("local");
    await enrollLocal(seeded, seeded.main);
    const owner = await createMember(seeded, "owner");
    const token = await sessionToken(owner);
    cookieJar.set(authLib.SESSION_COOKIE, token);

    const session = {
      sub: owner.id,
      role: "owner" as const,
      businessId: seeded.businessId,
      locationId: null,
      activeLocationId: seeded.north,
      fullName: "Owner",
      platformUserId: null,
    };

    await dbLib.withTenant(seeded.businessId, async () => {
      expect((await setupState.resolveActiveLocation(session))?.id).toBe(seeded.main);
      const accessible = await setupState.accessibleLocationsFor(session);
      expect(accessible.locations.map((location) => location.id)).toEqual([seeded.main]);
      expect(accessible.canSwitch).toBe(false);
      expect(accessible.sitePinned).toBe(true);
      expect(accessible.siteBranchError).toBeNull();
    });

    const otherBranch = await callSwitch(seeded.north);
    expect(otherBranch.status).toBe(409);
    expect(otherBranch.body).toMatchObject({
      error: "site_branch_mismatch",
      locationId: seeded.main,
    });
  });
});

describe("an unpinned local install keeps the ordinary guards", () => {
  it("refuses a switch while the member has an open shift at the current branch", async () => {
    const seeded = await seedBusiness("local");
    const owner = await createMember(seeded, "owner");
    const token = await sessionToken(owner, seeded.main);
    cookieJar.set(authLib.SESSION_COOKIE, token);
    // `sessionToken` → `createSession` already ensured the employees profile.
    const shift = await db.query<{ id: string }>(
      `INSERT INTO employee_shifts (employee_id, business_id, location_id, business_date)
       VALUES ($1, $2, $3, current_date) RETURNING id`,
      [owner.id, seeded.businessId, seeded.main],
    );

    const blocked = await callSwitch(seeded.north);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({
      error: "shift_open_at_branch",
      shiftId: shift.rows[0].id,
      locationId: seeded.main,
    });

    await db.query("UPDATE employee_shifts SET ended_at = now() WHERE id = $1", [shift.rows[0].id]);
    const allowed = await callSwitch(seeded.north);
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ ok: true, locationId: seeded.north });
  });

  it("drops a branch from the live set when its assignment is revoked", async () => {
    const seeded = await seedBusiness("local");
    const manager = await createMember(seeded, "manager", {
      locationId: seeded.main,
      locationScope: "selected",
      assigned: [seeded.main],
    });
    const token = await sessionToken(manager);
    cookieJar.set(authLib.SESSION_COOKIE, token);
    const session = {
      sub: manager.id,
      role: "manager" as const,
      businessId: seeded.businessId,
      locationId: seeded.main,
      fullName: "Manager",
      platformUserId: null,
    };

    await dbLib.withTenant(seeded.businessId, async () => {
      const before = await setupState.accessibleLocationsFor(session);
      expect(before.locations.map((location) => location.id)).toEqual([seeded.main]);
    });

    await db.query("DELETE FROM user_locations WHERE user_id = $1", [manager.id]);
    await dbLib.withTenant(seeded.businessId, async () => {
      const after = await setupState.accessibleLocationsFor(session);
      expect(after.locations).toEqual([]);
      expect(after.canSwitch).toBe(false);
    });

    const attempt = await callSwitch(seeded.main);
    expect(attempt.status).toBe(403);
    expect(attempt.body).toMatchObject({ error: "forbidden" });
  });
});

describe("pending sync under a broken site pairing", () => {
  it("fails closed before claiming rows when the paired branch is unresolved", async () => {
    const seeded = await seedBusiness("hybrid");
    await pinHybrid(seeded, null);
    const result = await dbLib.withTenant(seeded.businessId, () =>
      serverSync.runServerPush(seeded.businessId),
    );
    expect(result).toEqual({ status: "error", error: "site_branch_branch_unresolved" });
  });

  it("fails closed when the paired branch is not one of this install's branches", async () => {
    const seeded = await seedBusiness("hybrid");
    await pinHybrid(seeded, randomUUID());
    const result = await dbLib.withTenant(seeded.businessId, () =>
      serverSync.runServerPush(seeded.businessId),
    );
    expect(result).toEqual({ status: "error", error: "site_branch_branch_not_local" });
  });
});
