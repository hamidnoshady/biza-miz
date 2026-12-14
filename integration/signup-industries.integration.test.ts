/**
 * Issue #1578 / ESH-225 — public signup business-type visibility, against a
 * real database.
 *
 * Proves:
 *  - defaults: no stored row means every canonical type is visible;
 *  - hiding excludes a type from the public catalogue and both public
 *    provisioning doors, including a stale draft at final submission;
 *  - re-enabling restores it;
 *  - internal provisioning and an existing tenant stay on a hidden type;
 *  - the empty-catalogue rule blocks a save only while public signup is open,
 *    and a refused bulk edit writes nothing;
 *  - each changed type is audited with actor and old/new flag.
 *
 * The database is disposable and dropped afterwards. All data is synthetic.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL ?? "postgres://pos:pos@localhost:5432/pos";

let databaseName: string;
let db: typeof import("../src/lib/db");
let controls: typeof import("../src/lib/iam/signup-controls");
let industries: typeof import("../src/lib/industries");
let visibility: typeof import("../src/lib/iam/signup-industries");
let visibilityService: typeof import("../src/lib/iam/signup-industries-service");
let onboarding: typeof import("../src/lib/onboarding");
let identities: typeof import("../src/lib/iam/global-identity-service");
let provisioning: typeof import("../src/lib/business-provisioning");
let adminId: string;
let phoneSequence = 0;

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl);
  url.pathname = "/postgres";
  return url.toString();
}

function uniquePhone(): string {
  phoneSequence += 1;
  const tail = String((Date.now() + phoneSequence) % 10_000_000).padStart(7, "0");
  return `+98914${tail}`;
}

function uniqueEmail(label: string): string {
  return `${label}-${randomUUID().slice(0, 8)}@example.invalid`;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await db.withoutTenantScope("platform", () =>
    db.query<{ count: string }>(sql, params),
  );
  return Number(rows[0].count);
}

async function newIdentity(): Promise<string> {
  const created = await identities.createVerifiedPersonalIdentity({
    fullName: "نگار احمدی",
    phone: uniquePhone(),
  });
  if (!created.ok) throw new Error(`identity creation failed: ${created.error}`);
  return created.platformUserId;
}

async function setSignupEnabled(enabled: boolean): Promise<void> {
  await controls.saveSignupControls(
    { publicSignupEnabled: enabled, maintenanceMode: false, maintenanceMessage: null },
    adminId,
  );
}

beforeAll(async () => {
  databaseName = `pos_signup_industries_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });

  process.env.DATABASE_URL = urlFor(databaseName);
  process.env.JWT_SECRET = "signup-industries-integration-secret-".padEnd(64, "x");
  process.env.POS_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.ALLOW_PUBLIC_SIGNUP = "true";
  delete (globalThis as { pgPool?: unknown }).pgPool;

  db = await import("../src/lib/db");
  controls = await import("../src/lib/iam/signup-controls");
  industries = await import("../src/lib/industries");
  visibility = await import("../src/lib/iam/signup-industries");
  visibilityService = await import("../src/lib/iam/signup-industries-service");
  onboarding = await import("../src/lib/onboarding");
  identities = await import("../src/lib/iam/global-identity-service");
  provisioning = await import("../src/lib/business-provisioning");

  const { rows } = await db.withoutTenantScope("platform", () =>
    db.query<{ id: string }>(
      `INSERT INTO platform_admins (email, password_hash, full_name)
       VALUES ('signup-industries@example.invalid', 'x', 'مدیر آزمون')
       RETURNING id`,
    ),
  );
  adminId = rows[0].id;
}, 600_000);

afterAll(async () => {
  await db?.getPool().end().catch(() => {});
  delete (globalThis as { pgPool?: unknown }).pgPool;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
  delete process.env.POS_MASTER_KEY;
  process.env.DATABASE_URL = rootDatabaseUrl;
});

beforeEach(async () => {
  process.env.ALLOW_PUBLIC_SIGNUP = "true";
  await setSignupEnabled(true);
  await db.withoutTenantScope("platform", () =>
    db.query("DELETE FROM platform_signup_industry_visibility"),
  );
});

describe("visibility defaults", () => {
  it("shows every canonical type when no decision is stored", async () => {
    const catalog = await visibility.loadSignupIndustryCatalog();
    expect(catalog.readable).toBe(true);
    expect(catalog.total).toBe(industries.ENABLED_INDUSTRIES.length);
    expect(catalog.visible).toBe(industries.ENABLED_INDUSTRIES.length);
    expect(catalog.industries.every((entry) => entry.ownVisible)).toBe(true);
    expect(catalog.industries.every((entry) => entry.configured === false)).toBe(true);

    const publicList = await visibility.loadPublicSignupIndustries();
    expect(publicList.map((item) => item.key)).toEqual(industries.ENABLED_INDUSTRIES);
    expect(await visibility.isIndustryVisibleForSignup("watch")).toBe(true);
    expect(await count("SELECT count(*)::text AS count FROM platform_signup_industry_visibility")).toBe(
      0,
    );
  });
});

describe("hiding and restoring a type", () => {
  it("removes a hidden type from the public catalogue and refuses onboarding it", async () => {
    const hidden = await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "watch", visible: false }],
      adminId,
    );
    expect(hidden.ok).toBe(true);
    if (!hidden.ok) return;
    expect(hidden.catalog.visible).toBe(industries.ENABLED_INDUSTRIES.length - 1);
    expect(hidden.catalog.industries.find((entry) => entry.key === "watch")).toMatchObject({
      ownVisible: false,
      effectiveVisible: false,
      configured: true,
    });

    const publicList = await visibility.loadPublicSignupIndustries();
    expect(publicList.map((item) => item.key)).not.toContain("watch");
    expect(await visibility.isIndustryVisibleForSignup("watch")).toBe(false);
    expect(await visibility.isIndustryVisibleForSignup("jewelry")).toBe(true);

    const platformUserId = await newIdentity();
    const state = await onboarding.loadOnboardingState(platformUserId);
    expect(state!.industries.map((item) => item.key)).not.toContain("watch");
    expect(state!.industryVisible).toBe(true);

    expect(
      await onboarding.saveOnboardingStep(platformUserId, {
        step: "industry",
        industry: "watch",
      }),
    ).toEqual({ ok: false, error: "industry_hidden" });

    expect(
      (await onboarding.saveOnboardingStep(platformUserId, {
        step: "industry",
        industry: "jewelry",
      })).ok,
    ).toBe(true);
  });

  it("restores a type when it is shown again", async () => {
    await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "watch", visible: false }],
      adminId,
    );
    const restored = await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "watch", visible: true }],
      adminId,
    );
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.catalog.visible).toBe(industries.ENABLED_INDUSTRIES.length);
    expect(restored.catalog.industries.find((entry) => entry.key === "watch")).toMatchObject({
      ownVisible: true,
      effectiveVisible: true,
      configured: true,
    });
    expect(await visibility.isIndustryVisibleForSignup("watch")).toBe(true);
  });

  it("rejects a stale hidden selection at final submission without creating a business", async () => {
    const platformUserId = await newIdentity();
    expect(
      (await onboarding.saveOnboardingStep(platformUserId, {
        step: "industry",
        industry: "watch",
      })).ok,
    ).toBe(true);

    await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "watch", visible: false }],
      adminId,
    );

    const state = await onboarding.loadOnboardingState(platformUserId);
    expect(state!.draft.industry).toBe("watch");
    expect(state!.industryVisible).toBe(false);
    expect(state!.industries.map((item) => item.key)).not.toContain("watch");

    expect(
      await onboarding.saveOnboardingStep(platformUserId, {
        step: "basics",
        businessName: "ساعت‌فروشی زمان",
      }),
    ).toEqual({ ok: false, error: "industry_hidden" });

    expect(await onboarding.submitOnboarding(platformUserId)).toEqual({
      ok: false,
      error: "industry_hidden",
    });
    expect(
      await count(
        "SELECT count(*)::text AS count FROM businesses WHERE name = $1",
        ["ساعت‌فروشی زمان"],
      ),
    ).toBe(0);
  });
});

describe("existing tenants and internal provisioning", () => {
  it("leaves an existing business untouched and still lets the console provision a hidden type", async () => {
    const existing = await provisioning.provisionBusiness({
      businessName: "ساعت‌فروشی قدیمی",
      ownerName: "مالک قدیمی",
      email: uniqueEmail("existing"),
      password: "correct-horse",
      ownerPhone: "09121234567",
      industry: "watch",
    });

    await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "watch", visible: false }],
      adminId,
    );

    const { rows: existingRows } = await db.withoutTenantScope("platform", () =>
      db.query<{ industry: string }>("SELECT industry FROM businesses WHERE id = $1", [
        existing.businessId,
      ]),
    );
    expect(existingRows[0]?.industry).toBe("watch");

    const internal = await provisioning.provisionBusiness({
      businessName: "ساعت‌فروشی داخلی",
      ownerName: "مالک داخلی",
      email: uniqueEmail("internal"),
      password: "correct-horse",
      ownerPhone: "09121234568",
      industry: "watch",
    });
    expect(internal.businessId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("empty catalogue and atomic batches", () => {
  it("refuses to leave zero visible types while public signup is open, and allows it while closed", async () => {
    const hideAll = industries.ENABLED_INDUSTRIES.map((industry) => ({
      industry,
      visible: false,
    }));

    const refused = await visibilityService.saveSignupIndustryVisibility(hideAll, adminId);
    expect(refused).toEqual({ ok: false, error: "no_visible_industries" });
    expect(await count("SELECT count(*)::text AS count FROM platform_signup_industry_visibility")).toBe(
      0,
    );

    await setSignupEnabled(false);
    const allowed = await visibilityService.saveSignupIndustryVisibility(hideAll, adminId);
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;
    expect(allowed.catalog.visible).toBe(0);
    expect((await visibility.loadPublicSignupIndustries()).length).toBe(0);

    // Closing the door was the only reason the empty catalogue was allowed;
    // showing one type again is accepted while it is closed.
    await setSignupEnabled(true);
    const restored = await visibilityService.saveSignupIndustryVisibility(
      [{ industry: "food_service", visible: true }],
      adminId,
    );
    expect(restored.ok).toBe(true);
  });

  it("writes nothing when one item in a bulk batch is invalid", async () => {
    const auditBefore = await count(
      "SELECT count(*)::text AS count FROM platform_audit_log WHERE action = $1",
      ["signup.industry_visibility.update"],
    );
    const invalid = await visibilityService.saveSignupIndustryVisibility(
      [
        { industry: "watch", visible: false },
        { industry: "not_a_real_industry", visible: false },
      ],
      adminId,
    );
    expect(invalid).toEqual({ ok: false, error: "unknown_industry" });
    expect(await count("SELECT count(*)::text AS count FROM platform_signup_industry_visibility")).toBe(
      0,
    );
    expect(
      await count(
        "SELECT count(*)::text AS count FROM platform_audit_log WHERE action = $1",
        ["signup.industry_visibility.update"],
      ),
    ).toBe(auditBefore);
  });
});

describe("auditing", () => {
  it("records the actor and old/new flag once per changed type", async () => {
    await db.withoutTenantScope("platform", () =>
      db.query("DELETE FROM platform_audit_log WHERE action = $1", [
        "signup.industry_visibility.update",
      ]),
    );

    const saved = await visibilityService.saveSignupIndustryVisibility(
      [
        { industry: "watch", visible: false },
        { industry: "jewelry", visible: false },
      ],
      adminId,
    );
    expect(saved.ok).toBe(true);

    const { rows } = await db.withoutTenantScope("platform", () =>
      db.query<{
        platform_admin_id: string;
        action: string;
        entity: string;
        entity_id: string;
        payload: {
          industry: string;
          visible: { from: boolean; to: boolean };
          changedAt: string;
        };
        created_at: Date;
      }>(
        `SELECT platform_admin_id, action, entity, entity_id, payload, created_at
           FROM platform_audit_log
          WHERE action = $1
          ORDER BY entity_id`,
        ["signup.industry_visibility.update"],
      ),
    );
    expect(rows.map((row) => row.entity_id)).toEqual(["jewelry", "watch"]);
    for (const row of rows) {
      expect(row.platform_admin_id).toBe(adminId);
      expect(row.entity).toBe("platform_signup_industry_visibility");
      expect(row.payload.visible).toEqual({ from: true, to: false });
      expect(Number.isNaN(Date.parse(row.payload.changedAt))).toBe(false);
      expect(row.created_at).toBeInstanceOf(Date);
    }

    // Saving the same values again is a no-op and adds no audit rows.
    await visibilityService.saveSignupIndustryVisibility(
      [
        { industry: "watch", visible: false },
        { industry: "jewelry", visible: false },
      ],
      adminId,
    );
    expect(
      await count(
        "SELECT count(*)::text AS count FROM platform_audit_log WHERE action = $1",
        ["signup.industry_visibility.update"],
      ),
    ).toBe(2);
  });
});
