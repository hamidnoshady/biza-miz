/**
 * GitHub #1586 — the persisted setup form draft, against a real PostgreSQL
 * under the unprivileged app role (so the tenant_isolation policy is really
 * enforced, not bypassed).
 *
 * Covers:
 *  - manual and AI patches both land in one row per (business, step);
 *  - revision is the optimistic-concurrency clock (a stale tab/AI patch gets a
 *    conflict with the newer draft instead of overwriting it);
 *  - AI patches are sanitized against the step schema (unknown field, invalid
 *    option, credential field all rejected; valid sibling fields still apply);
 *  - credentials are never persisted in the draft;
 *  - another tenant cannot read or write the draft.
 */
import { randomUUID } from "node:crypto";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { withTenant } from "../src/lib/db";
import {
  applySetupDraftPatch,
  getSetupDraft,
} from "../src/lib/setup-draft-service";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

const APP_ROLE = "pos_setup_draft_test_role";
const APP_PASSWORD = "setup-draft-test-password";

let databaseName: string;
let ownerClient: Client;
let alphaId: string;
let betaId: string;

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

const globalForPg = globalThis as unknown as { pgPool?: Pool };

async function seedBusiness(name: string): Promise<string> {
  const slug = `draft-${randomUUID().slice(0, 8)}`;
  const { rows } = await ownerClient.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id",
    [name, slug],
  );
  return rows[0].id;
}

beforeAll(async () => {
  databaseName = `pos_setup_draft_${randomUUID().replaceAll("-", "")}`;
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
  ownerClient = new Client({ connectionString: ownerUrl });
  await ownerClient.connect();
  alphaId = await seedBusiness("Alpha");
  betaId = await seedBusiness("Beta");

  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = urlFor(databaseName, { name: APP_ROLE, password: APP_PASSWORD });
}, 120_000);

afterAll(async () => {
  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = rootDatabaseUrl;
  await ownerClient?.end();
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await dropAppRole(maintenance, APP_ROLE);
  } finally {
    await maintenance.end();
  }
});

describe("setup form drafts", () => {
  it("writes manual and AI patches to the same revisioned draft with provenance", async () => {
    const manual = await applySetupDraftPatch({
      businessId: alphaId,
      step: "business",
      expectedRevision: 0,
      patch: { businessName: "کافه بهار", phone: "۰۹۱۲۱۲۳۴۵۶۷" },
      source: "manual",
      actorUserId: "user-1",
    });
    expect(manual.ok).toBe(true);
    if (!manual.ok) return;
    expect(manual.draft.revision).toBe(1);
    expect(manual.draft.values).toMatchObject({
      businessName: "کافه بهار",
      phone: "09121234567",
    });

    // A model patch is sanitized: unknown/invalid keys are rejected, valid
    // ones still apply, and the sensitive value is flagged for review.
    const ai = await applySetupDraftPatch({
      businessId: alphaId,
      step: "business",
      expectedRevision: 1,
      patch: {
        locationName: "شعبهٔ مرکزی",
        endpoint: "/api/evil",
        currencyDisplay: "usd",
        email: "owner@example.ir",
      },
      source: "ai",
      actorUserId: "user-1",
    });
    expect(ai.ok).toBe(true);
    if (!ai.ok) return;
    expect(ai.draft.revision).toBe(2);
    expect(ai.draft.values).toMatchObject({
      businessName: "کافه بهار",
      locationName: "شعبهٔ مرکزی",
      email: "owner@example.ir",
    });
    expect(ai.draft.values).not.toHaveProperty("endpoint");
    expect(ai.draft.values).not.toHaveProperty("currencyDisplay");
    expect(ai.rejected).toEqual([
      { field: "endpoint", code: "unknown_field" },
      { field: "currencyDisplay", code: "invalid_option" },
    ]);
    expect(ai.needsReview).toContain("email");
    expect(ai.draft.fieldMeta.locationName?.source).toBe("ai");
    expect(ai.draft.fieldMeta.businessName?.source).toBe("manual");

    const loaded = await withTenant(alphaId, () => getSetupDraft(alphaId, "business"));
    expect(loaded.revision).toBe(2);
    expect(loaded.values).toMatchObject({ locationName: "شعبهٔ مرکزی" });
  });

  it("refuses a stale revision and returns the newer draft instead of overwriting it", async () => {
    const first = await applySetupDraftPatch({
      businessId: alphaId,
      step: "tax",
      expectedRevision: 0,
      patch: { defaultRate: "10" },
      source: "manual",
      actorUserId: "user-1",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const submitted = await applySetupDraftPatch({
      businessId: alphaId,
      step: "tax",
      expectedRevision: 0,
      patch: { defaultRate: "9" },
      source: "ai",
      actorUserId: "user-1",
    });
    expect(submitted.ok).toBe(false);
    if (submitted.ok || !submitted.conflict) return;
    expect(submitted.draft.revision).toBe(1);
    expect(submitted.draft.values).toEqual({ defaultRate: 10 });
  });

  it("serializes two concurrent patches with the same expected revision", async () => {
    const results = await Promise.all([
      applySetupDraftPatch({
        businessId: alphaId,
        step: "costing",
        expectedRevision: 0,
        patch: { method: "fifo", system: "perpetual" },
        source: "manual",
        actorUserId: "user-1",
      }),
      applySetupDraftPatch({
        businessId: alphaId,
        step: "costing",
        expectedRevision: 0,
        patch: { method: "lifo", system: "perpetual" },
        source: "ai",
        actorUserId: "user-1",
      }),
    ]);
    const ok = results.filter((r) => r.ok);
    const conflicts = results.filter((r) => !r.ok && "conflict" in r && r.conflict);
    expect(ok).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
  });

  it("never persists credentials and rejects credential AI fills", async () => {
    // Issue #1581 — the users draft is phone-first: role, name and mobile are
    // the only persisted fields; member credentials never reach the owner's
    // draft and the invitee sets their own PIN/password after verified login.
    const users = await applySetupDraftPatch({
      businessId: alphaId,
      step: "users",
      expectedRevision: 0,
      patch: {
        role: "manager",
        fullName: "سارا",
        phone: "09121234567",
        password: "super-secret",
        pin: "1234",
      },
      source: "manual",
      actorUserId: "user-1",
    });
    expect(users.ok).toBe(true);
    if (!users.ok) return;
    expect(users.draft.values).toEqual({
      role: "manager",
      fullName: "سارا",
      phone: "09121234567",
    });
    expect(users.draft.values).not.toHaveProperty("password");
    expect(users.draft.values).not.toHaveProperty("pin");

    const ai = await applySetupDraftPatch({
      businessId: alphaId,
      step: "users",
      expectedRevision: users.draft.revision,
      patch: {
        email: "sara@example.ir",
        phone: "09129876543",
        password: "leak",
        pin: "9999",
      },
      source: "ai",
      actorUserId: "user-1",
    });
    expect(ai.ok).toBe(true);
    if (!ai.ok) return;
    expect(ai.rejected).toEqual([
      { field: "email", code: "unknown_field" },
      { field: "password", code: "unknown_field" },
      { field: "pin", code: "unknown_field" },
    ]);
    expect(ai.draft.values).toMatchObject({ phone: "09129876543" });
    expect(ai.draft.values).not.toHaveProperty("email");
    expect(ai.draft.values).not.toHaveProperty("password");
    expect(ai.draft.values).not.toHaveProperty("pin");
    expect(ai.needsReview).toContain("phone");
  });

  it("isolates one tenant's draft from another under RLS", async () => {
    const beta = await applySetupDraftPatch({
      businessId: betaId,
      step: "business",
      expectedRevision: 0,
      patch: { businessName: "فروشگاه بتا" },
      source: "manual",
      actorUserId: "user-2",
    });
    expect(beta.ok).toBe(true);
    const betaDraft = await withTenant(betaId, () => getSetupDraft(betaId, "business"));
    expect(betaDraft.values).toEqual({ businessName: "فروشگاه بتا" });
    // Reading with the wrong tenant scope sees nothing.
    const cross = await withTenant(alphaId, () => getSetupDraft(betaId, "business"));
    expect(cross.values).toEqual({});
  });
});
