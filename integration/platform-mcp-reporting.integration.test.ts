/**
 * Issue #1429 — Superadmin MCP per-business usage and reporting families.
 *
 * Real Postgres with RLS enforced by a non-superuser runtime role: the MCP
 * tools must return exactly what the console reporting boundary returns for
 * the same inputs, stay inside the explicitly selected tenant/branch, refuse
 * unauthorized/unscoped/malformed calls, and expose explicit Rial/display-unit
 * metadata without converting amounts.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { parseReportQuery } from "../src/lib/platform-report-request";
import type { PlatformReportingContext } from "../src/lib/platform-business-reporting";

// Only the external CMS HTTP boundary is replaced; connection lookup,
// decryption, tenant selection and overview composition are the real services.
vi.mock("../src/lib/cms/client", async (load) => {
  const actual = await load<typeof import("../src/lib/cms/client")>();
  const docs = async (config: { siteDomain?: string }) => ({
    docs: [{ id: config.siteDomain, title: config.siteDomain, _status: "published", privateToken: "do-not-forward" }],
  });
  return {
    ...actual,
    fetchSiteDescriptor: async (config: { siteDomain?: string }) => ({
      type: "store",
      domain: config.siteDomain,
    }),
    fetchPages: docs,
    fetchPosts: docs,
    fetchProducts: docs,
    fetchOrders: async () => ({ docs: [] }),
  };
});

const root = process.env.DATABASE_URL;
if (!root) throw new Error("DATABASE_URL is required");
const database = `pos_platform_mcp_reporting_${randomUUID().replaceAll("-", "")}`;
const role = `mcpreport_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

function url(db: string, app = false) {
  const u = new URL(root!);
  u.pathname = `/${db}`;
  if (app) {
    u.username = role;
    u.password = "test-password";
  }
  return u.toString();
}

const REPORT_TOOL_NAMES = [
  "get_business_usage",
  "list_business_reports",
  "get_business_report_day",
  "get_business_report_overview",
  "run_business_report",
  "run_business_report_query",
  "get_business_report_branches",
  "get_business_report_crm",
  "get_business_report_growth",
  "get_business_report_websites",
  "get_business_report_cms",
  "get_business_report_health",
] as const;

let owner: Client;
let db: typeof import("../src/lib/db");
let platformMcp: typeof import("../src/lib/mcp/platform-mcp");
let route: typeof import("../src/app/api/platform/mcp/route");
let reports: typeof import("../src/lib/platform-business-reporting");
let adminId: string;
let token: string;
let readOnlyToken: string;
let scopedToken: string;
let a: Awaited<ReturnType<typeof seed>>;
let b: typeof a;

const normalize = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const previousDeploymentRole = process.env.DEPLOYMENT_ROLE;

async function seed(name: string, count: number, customers: number, currency: string) {
  const id = (
    await owner.query("INSERT INTO businesses (name, slug) VALUES ($1::text, $1::text) RETURNING id", [name])
  ).rows[0].id as string;
  const locationId = (
    await owner.query(
      "INSERT INTO locations (business_id, name, business_day_start_minutes) VALUES ($1, $2, 360) RETURNING id",
      [id, name],
    )
  ).rows[0].id as string;
  const customerId = (
    await owner.query(
      "INSERT INTO parties (business_id, name, role) SELECT $1, $2 || g, 'customer' FROM generate_series(1, $3::int) g RETURNING id",
      [id, name, customers],
    )
  ).rows[0].id;
  await owner.query(
    `INSERT INTO orders (location_id, order_number, type, status, total, subtotal, opened_at, closed_at, customer_id)
     SELECT $1, g, 'takeaway', 'completed', 100000, 100000, now() - interval '2 hours', now() - interval '1 hour', $3
       FROM generate_series(1, $2::int) g`,
    [locationId, count, customerId],
  );
  // One open order + two menu items + one active member so every usage metric
  // has a discriminating non-zero figure.
  await owner.query(
    `INSERT INTO orders (location_id, order_number, type, status, total, subtotal, opened_at)
     VALUES ($1, 9001, 'takeaway', 'open', 50000, 50000, now() - interval '30 minutes')`,
    [locationId],
  );
  await owner.query(
    "INSERT INTO menu_items (location_id, name, price) SELECT $1, $2 || g, 100 FROM generate_series(1, 2) g",
    [locationId, name],
  );
  await owner.query(
    "INSERT INTO users (business_id, location_id, role, full_name, pin_hash) VALUES ($1, $2, 'owner', $3, 'test-pin')",
    [id, locationId, `${name}-owner`],
  );
  const accounts = (
    await owner.query(
      `INSERT INTO accounts (business_id, code, name, type)
       VALUES ($1, '1100', 'Cash', 'asset'), ($1, '4100', 'Sales', 'revenue') RETURNING id, code`,
      [id],
    )
  ).rows;
  const entry = (
    await owner.query(
      "INSERT INTO journal_entries (business_id, location_id, entry_date, memo) VALUES ($1, $2, CURRENT_DATE, 'report fixture') RETURNING id",
      [id, locationId],
    )
  ).rows[0].id;
  await owner.query(
    "INSERT INTO journal_lines (entry_id, account_id, debit, credit) VALUES ($1, $2, $4, 0), ($1, $3, 0, $4)",
    [
      entry,
      accounts.find((r) => r.code === "1100").id,
      accounts.find((r) => r.code === "4100").id,
      count * 100000,
    ],
  );
  await owner.query(
    "INSERT INTO promotions (business_id, name, kind, value) SELECT $1, $2 || g, 'percent', 10 FROM generate_series(1, $3::int) g",
    [id, name, customers],
  );
  await owner.query("INSERT INTO gift_cards (business_id, code, initial_value) VALUES ($1, $2, 100000)", [
    id,
    `secret-${name}`,
  ]);
  const connection = (
    await owner.query(
      `INSERT INTO integration_connections
         (business_id, name, base_url, consumer_key_ciphertext, consumer_secret_ciphertext, webhook_secret_ciphertext)
       VALUES ($1, $2, 'https://store.example.test', 'private-key', 'private-secret', 'private-webhook')
       RETURNING id`,
      [id, name],
    )
  ).rows[0].id;
  await owner.query(
    `INSERT INTO integration_mappings (business_id, connection_id, entity_type, remote_id, local_id)
     SELECT $1, $2, 'order', g::text, gen_random_uuid() FROM generate_series(1, $3::int) g`,
    [id, connection, count],
  );
  await owner.query(
    "INSERT INTO settings (business_id, key, value) VALUES ($1, 'business.prefs', $2)",
    [id, JSON.stringify({ currencyDisplay: currency })],
  );
  await owner.query(
    "INSERT INTO settings (business_id, key, value) VALUES ($1, 'deployment.profile', '{\"profile\":\"cloud\"}')",
    [id],
  );
  await owner.query(
    `INSERT INTO integration_webhook_events (business_id, connection_id, event_topic, remote_id, delivery_id, payload)
     SELECT $1, $2, 'order.created', g::text, g::text, '{}' FROM generate_series(1, $3::int) g`,
    [id, connection, customers],
  );
  await owner.query(
    `INSERT INTO integration_woo_terms (business_id, connection_id, taxonomy, remote_id, name)
     SELECT $1,$2,'product_cat',g::text,'Category ' || g FROM generate_series(1,$3::int) g`,
    [id, connection, customers],
  );
  if (name === "report-alpha") {
    await owner.query(
      "UPDATE integration_connections SET link_mode='plugin', link_token_hash='private-hash', link_token_ciphertext='private-token' WHERE id=$1",
      [connection],
    );
  }
  return { id, locationId, count, customers, currency };
}

beforeAll(async () => {
  process.env.DEPLOYMENT_ROLE = "central";
  const maintenance = new Client({ connectionString: url("postgres") });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE "${database}"`);
  await maintenance.end();
  await runMigrations({ databaseUrl: url(database), quiet: true });
  await createAppRole({ databaseUrl: url(database), roleName: role, password: "test-password", quiet: true });
  owner = new Client({ connectionString: url(database) });
  await owner.connect();
  a = await seed("report-alpha", 10, 2, "toman");
  b = await seed("report-beta", 100, 7, "rial");
  const admin = (
    await owner.query(
      "INSERT INTO platform_admins (email, password_hash, full_name, role) VALUES ('reports-mcp@example.test', 'x', 'Support', 'owner') RETURNING id",
    )
  ).rows[0].id as string;
  adminId = admin;

  process.env.DATABASE_URL = url(database, true);
  db = await import("../src/lib/db");
  platformMcp = await import("../src/lib/mcp/platform-mcp");
  route = await import("../src/app/api/platform/mcp/route");
  reports = await import("../src/lib/platform-business-reporting");
  const connections = await import("../src/lib/cms/connections");
  for (const tenant of [a, b]) {
    await db.withTenant(tenant.id, () =>
      connections.saveCmsConnection({
        businessId: tenant.id,
        siteId: tenant.id,
        siteDomain: `${tenant.id}.example.test`,
        baseUrl: "https://cms.example.test",
        apiKey: `private-${tenant.id}`,
      }),
    );
  }

  const mint = async (name: string, capabilities: string[], businessIds: string[] | null) =>
    (
      await platformMcp.createPlatformMcpConnection({
        adminId,
        name,
        capabilities: capabilities as never,
        businessIds,
      })
    ).token;
  token = await mint("full", ["business.reports.read"], null);
  readOnlyToken = await mint("no-report-cap", ["businesses.read"], null);
  scopedToken = await mint("scoped-alpha", ["business.reports.read"], [a.id]);
}, 180_000);

afterAll(async () => {
  if (previousDeploymentRole === undefined) delete process.env.DEPLOYMENT_ROLE;
  else process.env.DEPLOYMENT_ROLE = previousDeploymentRole;
  await db?.closeDatabasePool();
  await owner?.end();
  process.env.DATABASE_URL = root;
  const maintenance = new Client({ connectionString: url("postgres") });
  await maintenance.connect();
  await maintenance.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await dropAppRole(maintenance, role);
  await maintenance.end();
});

function platformRpc(bearer: string, message: object) {
  const request = new NextRequest("https://console.example.com/api/platform/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
  });
  return route.POST(request);
}

async function callTool(bearer: string, name: string, args: Record<string, unknown>) {
  const response = await platformRpc(bearer, {
    method: "tools/call",
    params: { name, arguments: args },
  });
  const body = await response.json();
  const text = body.result?.content?.[0]?.text ?? "";
  try {
    return { text, data: JSON.parse(text) };
  } catch {
    return { text, data: text };
  }
}

/** Read the same console reporting boundary directly, outside MCP. */
async function consoleRead<T>(
  businessId: string,
  options: Record<string, unknown>,
  read: (context: PlatformReportingContext) => Promise<T>,
): Promise<T> {
  return db.withoutTenantScope("platform", () =>
    reports.withBusinessReporting(businessId, options as never, read),
  );
}

async function auditRows(tool: string) {
  const result = await db.withoutTenantScope("platform", () =>
    db.query<{
      business_id: string | null;
      outcome: string | null;
      error_code: string | null;
      correlation_id: string | null;
    }>(
      `SELECT business_id,
              payload->>'outcome' AS outcome,
              payload->>'errorCode' AS error_code,
              payload->>'correlationId' AS correlation_id
         FROM platform_audit_log
        WHERE action = 'platform_mcp.call' AND payload->>'tool' = $1
        ORDER BY created_at DESC`,
      [tool],
    ),
  );
  return result.rows;
}

describe("issue #1429 — Superadmin MCP usage and reporting", () => {
  it("runs as a non-superuser / non-BYPASSRLS database role", async () => {
    const result = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(result.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("lists the new tools only for a credential holding business.reports.read", async () => {
    const allowed = await (await platformRpc(token, { method: "tools/list" })).json();
    const allowedNames = allowed.result.tools.map((t: { name: string }) => t.name);
    for (const name of REPORT_TOOL_NAMES) expect(allowedNames).toContain(name);

    const denied = await (await platformRpc(readOnlyToken, { method: "tools/list" })).json();
    const deniedNames = denied.result.tools.map((t: { name: string }) => t.name);
    for (const name of REPORT_TOOL_NAMES) expect(deniedNames).not.toContain(name);

    const refused = await callTool(readOnlyToken, "get_business_usage", { businessId: a.id });
    expect(refused.text).toContain("denied");
    expect(refused.text).toContain("capability");
    const audit = await auditRows("get_business_usage");
    expect(audit[0]).toMatchObject({ outcome: "denied_capability" });
  });

  it("fails closed when the business is missing, ambiguous or not a UUID", async () => {
    for (const name of REPORT_TOOL_NAMES) {
      const missing = await callTool(token, name, {});
      expect(missing.text, name).toMatch(/businessId/);
      const ambiguous = await callTool(token, name, { businessIds: [a.id, b.id] });
      expect(ambiguous.data, name).toMatchObject({ error: "invalid_arguments" });
      expect(ambiguous.text, name).toMatch(/exactly one business/);
    }
    const nonUuid = await callTool(token, "get_business_usage", { businessId: "not-a-uuid" });
    expect(nonUuid.data).toMatchObject({ error: "invalid_arguments" });
    const missingId = randomUUID();
    const missingBusiness = await callTool(token, "get_business_usage", { businessId: missingId });
    expect(missingBusiness.data).toEqual({
      ok: true,
      businessId: missingId,
      found: false,
      usage: null,
    });
  });

  it("returns get_business_usage parity with businessUsage for the selected business", async () => {
    const platformService = await import("../src/lib/platform-service");
    for (const tenant of [a, b]) {
      const actual = await callTool(token, "get_business_usage", { businessId: tenant.id });
      const expected = await db.withTenant(tenant.id, () => platformService.businessUsage(tenant.id));
      expect(actual.data).toEqual({
        ok: true,
        businessId: tenant.id,
        found: true,
        usage: normalize(expected),
      });
      expect(actual.data.usage).toMatchObject({
        orders: tenant.count + 1,
        openOrders: 1,
        members: 1,
        locations: 1,
        menuItems: 2,
        journalEntries: 1,
      });
      expect(actual.data.usage.lastActivity).toBeTruthy();
    }
  });

  it("returns catalog and every report family with exact service parity and currency metadata", async () => {
    const families: [string, string, Record<string, unknown>, Record<string, unknown>][] = [
      ["list_business_reports", "catalog", { locationId: a.locationId }, { locationId: a.locationId, compare: false }],
      ["get_business_report_day", "day", { locationId: a.locationId }, { locationId: a.locationId, compare: false }],
      ["get_business_report_overview", "overview", { locationId: a.locationId }, { locationId: a.locationId, compare: false }],
      ["get_business_report_branches", "branches", { locationId: a.locationId }, { locationId: a.locationId, compare: false }],
      ["get_business_report_crm", "crm", {}, { compare: false }],
      ["get_business_report_growth", "growth", { locationId: a.locationId }, { locationId: a.locationId, compare: false }],
      ["get_business_report_websites", "websites", {}, { compare: false }],
      ["get_business_report_cms", "cms", {}, { compare: false }],
      ["get_business_report_health", "health", {}, { compare: false }],
    ];
    for (const [tool, family, args, options] of families) {
      const actual = await callTool(token, tool, { businessId: a.id, ...args });
      const expected = await consoleRead(a.id, options, (context) =>
        reports.platformReportSection(context, family),
      );
      expect(actual.data, tool).toMatchObject({
        ok: true,
        businessId: a.id,
        family,
        currency: {
          storageUnit: "rial",
          displayUnit: "toman",
          rialPerDisplayUnit: 10,
          conversionRule: "Toman display = trunc(Rial / 10); 1 Toman = 10 Rial",
          note: expect.stringContaining("integer Rial"),
        },
      });
      expect(actual.data.data, tool).toEqual(normalize(expected));
    }

    // Beta's display unit is Rial, and neither tenant's output leaks the other.
    const betaCatalog = await callTool(token, "list_business_reports", { businessId: b.id });
    expect(betaCatalog.data.data.currencyDisplay).toBe("rial");
    expect(betaCatalog.data.currency).toMatchObject({
      storageUnit: "rial",
      displayUnit: "rial",
      rialPerDisplayUnit: 1,
    });
    expect(betaCatalog.data.data.locations.map((row: { id: string }) => row.id)).toEqual([b.locationId]);
    const alphaGrowth = await callTool(token, "get_business_report_growth", { businessId: a.id });
    expect(JSON.stringify(alphaGrowth)).not.toContain("secret-");
    expect(JSON.stringify(alphaGrowth)).not.toContain(b.id);
    const alphaCms = await callTool(token, "get_business_report_cms", { businessId: a.id });
    expect(JSON.stringify(alphaCms)).not.toContain("private-");
    expect(JSON.stringify(alphaCms)).not.toContain("do-not-forward");
    expect(JSON.stringify(alphaCms)).not.toContain(b.id);
  });

  it("runs standard reports and custom queries with exact service parity and Rial amounts untouched", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const dateFrom = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const dateTo = today;
    const standardArgs = {
      businessId: a.id,
      reportKey: "daily_sales_summary",
      locationId: a.locationId,
      dateFrom,
      dateTo,
    };
    const standardActual = await callTool(token, "run_business_report", standardArgs);
    const standardExpected = await consoleRead(
      a.id,
      { locationId: a.locationId, dateFrom, dateTo, compare: false },
      (context) => reports.platformStandardReport(context, "daily_sales_summary"),
    );
    expect(standardActual.data).toMatchObject({
      ok: true,
      family: "standard",
      currency: { storageUnit: "rial", displayUnit: "toman", rialPerDisplayUnit: 10 },
    });
    expect(standardActual.data.data).toEqual(normalize(standardExpected));
    const rows = standardActual.data.data.rows as { value: string }[];
    expect(rows.reduce((sum, row) => sum + Number(row.value), 0)).toBe(a.count * 100000);

    const pnlActual = await callTool(token, "run_business_report", {
      businessId: a.id,
      reportKey: "profit_and_loss",
    });
    const pnlExpected = await consoleRead(a.id, { compare: false }, (context) =>
      reports.platformStandardReport(context, "profit_and_loss"),
    );
    expect(pnlActual.data.data).toEqual(normalize(pnlExpected));
    expect(pnlActual.data.data.report.totalRevenue).toBe(a.count * 100000);

    const rawQuery = {
      view: "v_sales_by_day",
      metric: "order_count",
      aggregation: "sum",
      dimension: "day",
    };
    const queryActual = await callTool(token, "run_business_report_query", {
      businessId: a.id,
      locationId: a.locationId,
      reportQuery: rawQuery,
    });
    const queryExpected = await consoleRead(
      a.id,
      { locationId: a.locationId, compare: false },
      (context) => reports.platformCustomReport(context, parseReportQuery(rawQuery)),
    );
    expect(queryActual.data).toMatchObject({
      ok: true,
      family: "query",
      currency: { storageUnit: "rial", displayUnit: "toman", rialPerDisplayUnit: 10 },
    });
    expect(queryActual.data.data).toEqual(normalize(queryExpected));
    expect(
      (queryActual.data.data.rows as { value: string }[]).reduce((sum, row) => sum + Number(row.value), 0),
    ).toBe(a.count);
  });

  it("refuses unknown reports, excessive ranges, malformed queries and cross-tenant branches", async () => {
    const logsBefore = (await auditRows("run_business_report")).length;

    const unknownKey = await callTool(token, "run_business_report", {
      businessId: a.id,
      reportKey: "not_a_report",
    });
    expect(unknownKey.data).toMatchObject({ ok: false, error: "not_found" });

    const excessive = await callTool(token, "run_business_report", {
      businessId: a.id,
      reportKey: "daily_sales_summary",
      dateFrom: "2025-01-01",
      dateTo: "2026-01-02",
    });
    expect(excessive.data).toMatchObject({ error: "invalid_arguments" });
    expect(excessive.text).toContain("366");

    const badQuery = await callTool(token, "run_business_report_query", {
      businessId: a.id,
      reportQuery: {
        view: "orders; SELECT * FROM users",
        metric: "total",
        aggregation: "sum",
        dimension: "day",
      },
    });
    expect(badQuery.data).toMatchObject({ error: "invalid_arguments" });

    const tooLarge = await callTool(token, "run_business_report_query", {
      businessId: a.id,
      reportQuery: {
        view: "v_sales_by_day",
        metric: "total",
        aggregation: "sum",
        dimension: "day",
        limit: 1001,
      },
    });
    expect(tooLarge.data).toMatchObject({ error: "invalid_arguments" });

    const siblingBranch = await callTool(token, "get_business_report_branches", {
      businessId: a.id,
      locationId: b.locationId,
    });
    expect(siblingBranch.data).toMatchObject({
      error: "invalid_arguments",
      message: "invalid_location",
    });

    const audit = await auditRows("run_business_report");
    expect(audit.length).toBeGreaterThan(logsBefore);
    expect(audit.some((row) => row.outcome === "invalid_arguments")).toBe(true);
    expect(audit.some((row) => row.outcome === "failed" && row.error_code === "not_found")).toBe(true);
  });

  it("enforces the credential bridge list and records explicit tenant attribution/correlation in audit", async () => {
    const denied = await callTool(scopedToken, "get_business_report_overview", { businessId: b.id });
    expect(denied.text).toContain("outside this credential's bridge list");
    const deniedAudit = await auditRows("get_business_report_overview");
    expect(deniedAudit[0]).toMatchObject({ business_id: b.id, outcome: "denied_scope" });

    const allowed = await callTool(scopedToken, "get_business_report_overview", {
      businessId: a.id,
      correlationId: "mcp-report-corr-1",
    });
    expect(allowed.data).toMatchObject({ ok: true, businessId: a.id, family: "overview" });
    const allowedAudit = await auditRows("get_business_report_overview");
    expect(allowedAudit[0]).toMatchObject({
      business_id: a.id,
      outcome: "ok",
      correlation_id: "mcp-report-corr-1",
    });

    const usage = await callTool(scopedToken, "get_business_usage", {
      businessId: a.id,
      correlationId: "mcp-usage-corr-1",
    });
    expect(usage.data).toMatchObject({ ok: true, businessId: a.id, found: true });
    const usageAudit = await auditRows("get_business_usage");
    expect(usageAudit[0]).toMatchObject({
      business_id: a.id,
      outcome: "ok",
      correlation_id: "mcp-usage-corr-1",
    });
  });
});
