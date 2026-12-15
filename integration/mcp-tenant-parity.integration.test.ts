/**
 * #1673 — tenant MCP functional parity against a real database.
 *
 * Exercises the new read tools through `runReadTool` (the same dispatcher the
 * in-app assistant and MCP use) and the new write executors through
 * `AUTOPILOT_EXECUTORS`, asserting that each reaches the canonical service,
 * keeps permission/industry/tenant boundaries, and preserves the route's
 * cost-redaction and validation behaviour.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { PERMISSIONS, type Permission } from "../src/lib/permissions";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let provisioning: typeof import("../src/lib/business-provisioning");
let aiTools: typeof import("../src/lib/ai-tools");
let executors: typeof import("../src/lib/ai-autopilot-executors");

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
  databaseName = `mcp_parity_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }

  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });
  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  provisioning = await import("../src/lib/business-provisioning");
  aiTools = await import("../src/lib/ai-tools");
  executors = await import("../src/lib/ai-autopilot-executors");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
}, 180_000);

afterAll(async () => {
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

let seq = 0;

async function provision(industry: "advertising_agency" | "automotive") {
  seq += 1;
  const result = await provisioning.provisionBusiness({
    businessName: `کسب‌وکار آزمایشی ${seq}`,
    ownerName: "مالک",
    email: `mcp-parity-${seq}@example.test`,
    password: "correct-horse",
    subdomain: `mcpparity${seq}`,
    industry,
    seedChartOfAccounts: true,
  });
  return { businessId: result.businessId, userId: result.userId, locationId: result.locationId };
}

async function seedParty(businessId: string, name: string): Promise<string> {
  const id = randomUUID();
  await db.query(`INSERT INTO parties (id, business_id, name) VALUES ($1,$2,$3)`, [id, businessId, name]);
  return id;
}

const perms = (...values: Permission[]) => new Set<Permission>(values);

describe("#1673 tenant MCP parity (real database)", () => {
  it("serves client briefs through canonical read/write tools with tenant isolation and permission refusal", async () => {
    const agency = await provision("advertising_agency");
    const other = await provision("automotive");
    const client = await seedParty(agency.businessId, "کارفرمای نمونه");

    const created = await executors.AUTOPILOT_EXECUTORS.crmClientBriefSave({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { record: { partyId: client, title: "بریف کمپین پاییز" } },
    });
    expect(created.ok).toBe(true);
    const briefId = String((created.result as { id: string }).id);

    const listed = await aiTools.runReadTool(
      "get_client_briefs",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.crmView),
    );
    expect(listed.ok).toBe(true);
    expect((listed.data as { briefs: { id: string }[] }).briefs.map((b) => b.id)).toContain(briefId);

    const detail = await aiTools.runReadTool(
      "get_client_briefs",
      { id: briefId },
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.crmView),
    );
    expect(detail.ok).toBe(true);
    expect((detail.data as { brief: { title: string } }).brief.title).toBe("بریف کمپین پاییز");

    // Another tenant can never read this brief by id.
    const crossTenant = await aiTools.runReadTool(
      "get_client_briefs",
      { id: briefId },
      other.businessId,
      undefined,
      other.userId,
      perms(PERMISSIONS.crmView),
    );
    expect(crossTenant).toMatchObject({ ok: false, data: { error: "brief_not_found" } });

    // Missing the tool's own permission fails closed before any query.
    const refused = await aiTools.runReadTool(
      "get_client_briefs",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ordersView),
    );
    expect(refused.ok).toBe(false);
  });

  it("reads accounting registers and validates the new accounting write tools", async () => {
    const agency = await provision("advertising_agency");
    const accounts = await db.query<{ id: string }>(
      `SELECT a.id FROM accounts a
        WHERE a.business_id = $1 AND a.is_active
          AND NOT EXISTS (SELECT 1 FROM accounts c WHERE c.parent_id = a.id)
        ORDER BY a.code LIMIT 2`,
      [agency.businessId],
    );
    expect(accounts.rows.length).toBe(2);
    const [debitAccount, creditAccount] = accounts.rows.map((r) => r.id);

    const saved = await executors.AUTOPILOT_EXECUTORS.recurringVoucherManage({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: {
        action: "save",
        record: {
          name: "اجاره ماهانه",
          memo: "اجاره",
          frequency: "monthly",
          monthEndPolicy: "clamp",
          startDate: "2026-12-01",
          lines: [
            { accountId: debitAccount, debit: 1_000_000, credit: 0 },
            { accountId: creditAccount, debit: 0, credit: 1_000_000 },
          ],
        },
      },
    });
    expect(saved.ok).toBe(true);

    const listed = await aiTools.runReadTool(
      "list_recurring_vouchers",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(listed.ok).toBe(true);
    expect((listed.data as { templates: { name: string }[] }).templates.some((t) => t.name === "اجاره ماهانه")).toBe(true);

    const currencies = await aiTools.runReadTool(
      "list_currencies",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(currencies.ok).toBe(true);
    expect((currencies.data as { config: unknown }).config).toBeTruthy();

    const ar = await aiTools.runReadTool(
      "get_ar_details",
      { view: "customers" },
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(ar.ok).toBe(true);

    const dimension = await executors.AUTOPILOT_EXECUTORS.dimensionManage({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { action: "value_create", record: { kind: "cost_center", code: "CC-1", name: "مرکز الف" } },
    });
    expect(dimension.ok).toBe(true);
    const registers = await aiTools.runReadTool(
      "get_accounting_registers",
      { register: "dimensions", kind: "cost_center" },
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(registers.ok).toBe(true);
    expect(
      (registers.data as { values: { code: string }[] }).values.some((v) => v.code === "CC-1"),
    ).toBe(true);

    // Validation bounds stay those of the canonical service.
    const badRate = await executors.AUTOPILOT_EXECUTORS.currencyRateManage({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { action: "record", currencyCode: "USD", rate: "not-a-rate" },
    });
    expect(badRate).toMatchObject({ ok: false, errorCode: "invalid_rate" });

    const badEntry = await executors.AUTOPILOT_EXECUTORS.multicurrencyManage({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { action: "post_entry", record: {} },
    });
    expect(badEntry.ok).toBe(false);
  });

  it("serves agency proposals and campaigns through canonical read/write tools", async () => {
    const agency = await provision("advertising_agency");
    const client = await seedParty(agency.businessId, "کارفرمای دوم");

    const proposalResult = await executors.AUTOPILOT_EXECUTORS.crmClientProposalSave({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { record: { partyId: client, title: "پیشنهاد پاییز" } },
    });
    expect(proposalResult.ok).toBe(true);
    const proposalId = String((proposalResult.result as { id: string }).id);
    const proposal = await aiTools.runReadTool(
      "get_client_proposals",
      { id: proposalId },
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.crmView),
    );
    expect(proposal.ok).toBe(true);
    expect((proposal.data as { proposal: { title: string } }).proposal.title).toBe("پیشنهاد پاییز");

    const campaignResult = await executors.AUTOPILOT_EXECUTORS.crmClientCampaignSave({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { record: { partyId: client, title: "کمپین پاییز", startDate: "2026-12-01" } },
    });
    expect(campaignResult.ok).toBe(true);
    const campaignId = String((campaignResult.result as { id: string }).id);
    const started = await executors.AUTOPILOT_EXECUTORS.crmClientCampaignLifecycle({
      businessId: agency.businessId,
      authorizedByUserId: agency.userId,
      payload: { campaignId, action: "start" },
    });
    expect(started.ok).toBe(true);
    const campaign = await aiTools.runReadTool(
      "get_client_campaigns",
      { id: campaignId },
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.crmView),
    );
    expect(campaign.ok).toBe(true);
    expect((campaign.data as { campaign: { status: string } }).campaign.status).toBe("running");
  });

  it("exposes agency reimbursable reads only inside the agency industry", async () => {
    const agency = await provision("advertising_agency");
    const auto = await provision("automotive");
    const agencyView = await aiTools.runReadTool(
      "get_reimbursable_costs",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(agencyView.ok).toBe(true);

    const wrongIndustry = await aiTools.runReadTool(
      "get_reimbursable_costs",
      {},
      auto.businessId,
      undefined,
      auto.userId,
      perms(PERMISSIONS.ledgerView),
    );
    expect(wrongIndustry.ok).toBe(false);
    expect((wrongIndustry.data as { error: string }).error).toBe("not_agency");
  });

  it("gates automotive reads by industry and redacts cost fields without vehicles.cost_view", async () => {
    const agency = await provision("advertising_agency");
    const auto = await provision("automotive");

    const wrongIndustry = await aiTools.runReadTool(
      "get_automotive_overview",
      {},
      agency.businessId,
      undefined,
      agency.userId,
      perms(PERMISSIONS.vehiclesView),
    );
    expect(wrongIndustry).toMatchObject({ ok: false, data: { error: "industry_mismatch" } });

    const redacted = await aiTools.runReadTool(
      "get_automotive_overview",
      {},
      auto.businessId,
      undefined,
      auto.userId,
      perms(PERMISSIONS.vehiclesView),
    );
    expect(redacted.ok).toBe(true);
    const redactedData = redacted.data as {
      canSeeCost: boolean;
      summary: Record<string, unknown>;
    };
    expect(redactedData.canSeeCost).toBe(false);
    expect(redactedData.summary.stockValueRial).toBeUndefined();

    const full = await aiTools.runReadTool(
      "get_automotive_overview",
      {},
      auto.businessId,
      undefined,
      auto.userId,
      perms(PERMISSIONS.vehiclesView, PERMISSIONS.vehiclesCostView),
    );
    expect(full.ok).toBe(true);
    expect((full.data as { canSeeCost: boolean }).canSeeCost).toBe(true);

    const missing = await aiTools.runReadTool(
      "get_vehicle_detail",
      { vehicleId: randomUUID() },
      auto.businessId,
      undefined,
      auto.userId,
      perms(PERMISSIONS.vehiclesView),
    );
    expect(missing).toMatchObject({ ok: false, data: { error: "vehicle_not_found" } });
  });
});
