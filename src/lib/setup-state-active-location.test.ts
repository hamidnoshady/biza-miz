/**
 * `resolveActiveLocation` and the tenant scope. A Server Component render has
 * no HTTP `withTenantScope` wrapper, so the branch lookup owns the explicit
 * scope for its RLS-protected reads; otherwise it comes back empty and the
 * jewellery/watch add-product page redirects to `/accounting/overview`.
 * Owns the scope itself rather than trusting whatever ambient scope the caller
 * happens to have, every read runs under the caller's business.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as db from "./db";
import { getTenantScope, runInTenantScope, NO_SCOPE } from "./tenant-context";
import { resolveActiveLocation, resolveActiveLocationForUser } from "./setup-state";

vi.mock("./db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./db")>();
  return { ...actual, query: vi.fn() };
});

const ORIGINAL_ROLE = process.env.DEPLOYMENT_ROLE;

function mockRlsReads(member: { role: string; locationId: string | null; locationScope: string }) {
  vi.mocked(db.query).mockImplementation(async (sql: string, params?: unknown[]) => {
    const scope = getTenantScope();
    const scoped = scope.kind === "business" && scope.businessId === "biz-1";
    // RLS fails closed: a read outside the business scope returns no rows.
    if (sql.includes("FROM locations")) {
      return ({
        rows: scoped
          ? [{ id: "branch-1", name: "گالری مرکزی", address: null, phone: null, timezone: "Asia/Tehran", color: null }]
          : [],
      } as never);
    }
    if (sql.includes("FROM users")) {
      return ({
        rows: scoped
          ? [{ role: member.role, location_id: member.locationId, location_scope: member.locationScope }]
          : [],
      } as never);
    }
    if (sql.includes("FROM user_locations")) {
      return { rows: [] } as never;
    }
    if (sql.includes("FROM settings")) {
      // A central deployment answers `paired: false` before reading settings.
      return { rows: [] } as never;
    }
    throw new Error(`unexpected query: ${sql} (${JSON.stringify(params)})`);
  });
}

beforeEach(() => {
  process.env.DEPLOYMENT_ROLE = "central";
  vi.mocked(db.query).mockReset();
});

afterEach(() => {
  if (ORIGINAL_ROLE === undefined) delete process.env.DEPLOYMENT_ROLE;
  else process.env.DEPLOYMENT_ROLE = ORIGINAL_ROLE;
});

describe("resolveActiveLocation tenant scope", () => {
  it("resolves the active branch with no ambient tenant scope (a Server Component render)", async () => {
    mockRlsReads({ role: "owner", locationId: null, locationScope: "all" });
    expect(getTenantScope()).toEqual(NO_SCOPE);

    const location = await resolveActiveLocationForUser("biz-1", "member-1");

    expect(location).toMatchObject({ id: "branch-1", name: "گالری مرکزی" });
    // The helper's `run` scope must not leak past the call.
    expect(getTenantScope()).toEqual(NO_SCOPE);
  });

  it("still resolves through the session entry point", async () => {
    mockRlsReads({ role: "owner", locationId: null, locationScope: "all" });
    const location = await resolveActiveLocation({
      businessId: "biz-1",
      sub: "member-1",
      locationId: null,
      activeLocationId: null,
    } as never);
    expect(location).toMatchObject({ id: "branch-1" });
  });

  it("still refuses a member whose branch policy is none - the fix is the read's scope, not authorisation", async () => {
    mockRlsReads({ role: "cashier", locationId: null, locationScope: "none" });
    await expect(resolveActiveLocationForUser("biz-1", "member-1")).resolves.toBeNull();
  });

  it("owns the business scope even when an ambient scope names another business", async () => {
    mockRlsReads({ role: "owner", locationId: null, locationScope: "all" });
    const location = await runInTenantScope({ kind: "business", businessId: "biz-other", locationId: null, userId: null }, () =>
      resolveActiveLocationForUser("biz-1", "member-1"),
    );
    expect(location).toMatchObject({ id: "branch-1" });
  });
});
