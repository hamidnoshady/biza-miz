import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { runMigrations } from "../scripts/migrate";
import { PERMISSIONS } from "../src/lib/permissions";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

const databaseName = `pos_ai_standing_${randomUUID().replaceAll("-", "")}`;
const appRole = `${databaseName}_app`;
const appPassword = randomUUID();
const actionType = "task.status";
const permissions = new Set([PERMISSIONS.workspaceManage]);
const pastGrant = "2000-01-01T00:00:00.000Z";
const pastExpiry = "2000-01-02T00:00:00.000Z";

type Actor = { businessId: string; actorUserId: string };
type Scope = Actor & { locationId: string | null };

let owner: Client;
let db: typeof import("../src/lib/db");
let proposals: typeof import("../src/lib/ai-action-audit");
let consent: typeof import("../src/lib/ai-standing-consent");
let alpha: Awaited<ReturnType<typeof seedBusiness>>;
let beta: Awaited<ReturnType<typeof seedBusiness>>;

function urlFor(database: string): URL {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url;
}

beforeAll(async () => {
  const maintenance = new Client({ connectionString: urlFor("postgres").toString() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }

  const ownerUrl = urlFor(databaseName).toString();
  await runMigrations({ databaseUrl: ownerUrl, quiet: true });
  await createAppRole({ databaseUrl: ownerUrl, roleName: appRole, password: appPassword, quiet: true });
  owner = new Client({ connectionString: ownerUrl });
  await owner.connect();

  // Raw RLS assertions and the real service both use the same restricted role.
  const appUrl = urlFor(databaseName);
  appUrl.username = appRole;
  appUrl.password = appPassword;
  process.env.DATABASE_URL = appUrl.toString();
  db = await import("../src/lib/db");
  proposals = await import("../src/lib/ai-action-audit");
  consent = await import("../src/lib/ai-standing-consent");
}, 120_000);

afterAll(async () => {
  await db?.closeDatabasePool();
  await owner?.end();
  process.env.DATABASE_URL = rootDatabaseUrl;

  const maintenance = new Client({ connectionString: urlFor("postgres").toString() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await dropAppRole(maintenance, appRole);
  } finally {
    await maintenance.end();
  }
});

async function seedBusiness(name: string) {
  const slug = `${name.toLowerCase()}-${randomUUID().slice(0, 8)}`;
  const business = await owner.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id",
    [name, slug],
  );
  const businessId = business.rows[0].id;
  const user = await owner.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, email, password_hash)
     VALUES ($1, 'owner', 'Owner', $2, 'x') RETURNING id`,
    [businessId, `owner-${slug}@example.test`],
  );
  const branches = await owner.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Main'), ($1, 'Annex') RETURNING id",
    [businessId],
  );
  return {
    businessId,
    actorUserId: user.rows[0].id,
    locationId: branches.rows[0].id,
    otherLocationId: branches.rows[1].id,
  };
}

beforeEach(async () => {
  alpha = await seedBusiness("Alpha");
  beta = await seedBusiness("Beta");
});

function createProposal(actor: Actor) {
  return db.withTenant(actor.businessId, () => proposals.createAiActionAudit({
    businessId: actor.businessId,
    actorUserId: actor.actorUserId,
    actorName: "Owner",
    prompt: "Mark the task done",
    proposal: { type: actionType, title: "Task status", summary: "Mark done", payload: { taskId: randomUUID(), status: "done" } },
  }));
}

async function claimProposal(actor: Actor, id: string) {
  const claimed = await db.withTenant(actor.businessId, () => proposals.claimAiActionAudit({
    businessId: actor.businessId, actorUserId: actor.actorUserId, id, canManage: false,
  }));
  if (!claimed) throw new Error(`Could not claim the test proposal ${id}`);
  return claimed;
}

function hasConsent(scope: Scope, auditId: string) {
  return db.withTenant(scope.businessId, () => consent.hasStandingConsent(scope, auditId, actionType, permissions));
}

async function readConsentAudit(actor: Actor) {
  const { rows } = await db.withTenant(actor.businessId, () => db.query(
    `SELECT business_id, user_id, action, entity_id, payload FROM audit_log
      WHERE entity = 'ai_standing_action_grant' ORDER BY id`,
  ));
  return rows;
}

describe("AI standing consent (migration 0346)", () => {
  it("rejects forbidden actions and expiry at or before grant time with SQLSTATE 23514", async () => {
    const insert = (type: string, expiresAt: string | null) => db.withTenant(alpha.businessId, () => db.query(
      `INSERT INTO ai_standing_action_grants (business_id, actor_user_id, action_type, granted_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [alpha.businessId, alpha.actorUserId, type, pastGrant, expiresAt],
    ));
    await expect(insert("payment.create", null)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(actionType, pastGrant)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(actionType, "1999-12-31T00:00:00.000Z")).rejects.toMatchObject({ code: "23514" });
    await expect(insert(actionType, pastExpiry)).resolves.toMatchObject({ rowCount: 1 });
  });

  it("uses the expression conflict target for both NULL and branch scopes, even after revocation", async () => {
    const auditId = await createProposal(alpha);
    const tenantWide = { ...alpha, locationId: null };
    const annex = { ...alpha, locationId: alpha.otherLocationId };
    const grant = (scope: Scope) => consent.grantStandingConsent(scope, auditId, permissions, null);
    const tenantGrant = await grant(tenantWide);
    const branchGrant = await grant(alpha);
    const annexGrant = await grant(annex);
    expect([tenantGrant, branchGrant, annexGrant]).toEqual([expect.any(String), expect.any(String), expect.any(String)]);
    expect(new Set([tenantGrant, branchGrant, annexGrant]).size).toBe(3);

    for (const [scope, id] of [[tenantWide, tenantGrant], [alpha, branchGrant]] as const) {
      if (!id) throw new Error("Expected a persisted standing grant");
      expect(await grant(scope)).toBe(id);
      await consent.revokeStandingConsent(alpha, id);
      // A revoked row still occupies its scope; the index is not partial.
      expect(await grant(scope)).toBe(id);
    }
    const { rows } = await db.withTenant(alpha.businessId, () => db.query(
      "SELECT id, location_id, revoked_at FROM ai_standing_action_grants",
    ));
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      { id: tenantGrant, location_id: null, revoked_at: null },
      { id: branchGrant, location_id: alpha.locationId, revoked_at: null },
      { id: annexGrant, location_id: annex.locationId, revoked_at: null },
    ]));
  });

  it("enforces ENABLE/FORCE RLS and tenant_isolation for unfiltered reads and writes", async () => {
    const role = await db.query(
      "SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(role.rows).toEqual([{ role: appRole, rolsuper: false, rolbypassrls: false }]);
    const policy = await db.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname
         FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
        WHERE c.oid = 'public.ai_standing_action_grants'::regclass`,
    );
    expect(policy.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, polname: "tenant_isolation" }]);

    const insert = (scope: Actor, target: Actor) => db.withTenant(scope.businessId, () => db.query(
      `INSERT INTO ai_standing_action_grants (business_id, actor_user_id, action_type) VALUES ($1, $2, $3)`,
      [target.businessId, target.actorUserId, actionType],
    ));
    await insert(alpha, alpha);
    await insert(beta, beta);
    const visible = (actor: Actor) => db.withTenant(actor.businessId, () =>
      db.query("SELECT business_id FROM ai_standing_action_grants"),
    );
    expect((await visible(alpha)).rows).toEqual([{ business_id: alpha.businessId }]);
    expect((await visible(beta)).rows).toEqual([{ business_id: beta.businessId }]);
    expect((await db.query("SELECT business_id FROM ai_standing_action_grants")).rows).toEqual([]);
    await expect(db.withTenant(beta.businessId, () => db.query(
      "UPDATE ai_standing_action_grants SET revoked_at = now() WHERE business_id = $1", [alpha.businessId],
    ))).resolves.toMatchObject({ rowCount: 0 });
    await expect(insert(beta, { ...alpha, actorUserId: beta.actorUserId })).rejects.toMatchObject({ code: "42501" });
  });

  it("grants, authorizes a claimed proposal, audits both, and denies use after revocation", async () => {
    const grantProposal = await createProposal(alpha);
    const useProposal = await createProposal(alpha);
    expect(await hasConsent(alpha, useProposal)).toBe(false);
    const id = await consent.grantStandingConsent(alpha, grantProposal, permissions, null);
    if (!id) throw new Error("Expected a persisted standing grant");
    expect(await hasConsent(alpha, useProposal)).toBe(true);
    expect(await consent.authorizeStandingConsentUse(alpha, await claimProposal(alpha, useProposal), permissions)).toBe(true);

    await consent.revokeStandingConsent(alpha, id);
    const laterProposal = await createProposal(alpha);
    expect(await hasConsent(alpha, laterProposal)).toBe(false);
    expect(await consent.authorizeStandingConsentUse(alpha, await claimProposal(alpha, laterProposal), permissions)).toBe(false);
    const audited = (verb: string, payload: Record<string, unknown>) => ({
      business_id: alpha.businessId,
      user_id: alpha.actorUserId,
      action: `ai.standing_consent.${verb}`,
      entity_id: id,
      payload: { actionType, locationId: alpha.locationId, ...payload },
    });
    expect(await readConsentAudit(alpha)).toEqual([
      audited("granted", { auditId: grantProposal, expiresAt: null }),
      audited("used", { auditId: useProposal }),
      audited("revoked", {}),
    ]);
  });

  it("denies both preflight and claimed use for an expired, unrevoked grant without sleeping", async () => {
    const auditId = await createProposal(alpha);
    const id = await consent.grantStandingConsent(alpha, auditId, permissions, null);
    expect(id).toEqual(expect.any(String));
    expect(await hasConsent(alpha, auditId)).toBe(true);
    // Use fixed, ordered timestamps so the CHECK still passes and expiry is deterministic.
    const expired = await db.withTenant(alpha.businessId, () => db.query(
      "UPDATE ai_standing_action_grants SET granted_at = $2, expires_at = $3 WHERE id = $1 AND revoked_at IS NULL",
      [id, pastGrant, pastExpiry],
    ));
    expect(expired.rowCount).toBe(1);
    expect(await hasConsent(alpha, auditId)).toBe(false);
    expect(await consent.authorizeStandingConsentUse(alpha, await claimProposal(alpha, auditId), permissions)).toBe(false);
    expect((await readConsentAudit(alpha)).map((row) => row.action)).toEqual(["ai.standing_consent.granted"]);
  });

  it("does not lend an exact-branch grant to a sibling branch, NULL scope, or another tenant", async () => {
    const alphaProposal = await createProposal(alpha);
    const betaProposal = await createProposal(beta);
    const id = await consent.grantStandingConsent(alpha, alphaProposal, permissions, null);
    if (!id) throw new Error("Expected a persisted standing grant");
    const sibling = { ...alpha, locationId: alpha.otherLocationId };
    const tenantWide = { ...alpha, locationId: null };
    expect(await hasConsent(alpha, alphaProposal)).toBe(true);
    expect(await hasConsent(sibling, alphaProposal)).toBe(false);
    expect(await hasConsent(tenantWide, alphaProposal)).toBe(false);
    expect(await hasConsent(beta, alphaProposal)).toBe(false);
    expect(await hasConsent(beta, betaProposal)).toBe(false);

    await consent.revokeStandingConsent(beta, id);
    const alphaClaim = await claimProposal(alpha, alphaProposal);
    expect(await consent.authorizeStandingConsentUse(sibling, alphaClaim, permissions)).toBe(false);
    expect(await consent.authorizeStandingConsentUse(tenantWide, alphaClaim, permissions)).toBe(false);
    expect(await consent.authorizeStandingConsentUse(beta, await claimProposal(beta, betaProposal), permissions)).toBe(false);
    expect(await consent.authorizeStandingConsentUse(alpha, alphaClaim, permissions)).toBe(true);
    expect(await readConsentAudit(beta)).toEqual([]);
  });
});
