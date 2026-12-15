/**
 * The account statement route's HTTP contract (issue #1319): explicit
 * direct/consolidated scope, validated date/dimension/UUID inputs, branch
 * permission enforcement and tenant-scoped lookups.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import * as auth from "@/lib/auth";
import * as reports from "@/lib/reports-service";
import * as setupState from "@/lib/setup-state";
import { PERMISSIONS } from "@/lib/permissions";
import { GET } from "./route";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
  };
});

vi.mock("@/lib/reports-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports-service")>();
  return { ...actual, getAccountStatement: vi.fn() };
});

vi.mock("@/lib/setup-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-state")>();
  return { ...actual, accessibleLocationIdsForUserIncludingInactive: vi.fn() };
});

const SESSION = { businessId: "biz-1", sub: "user-1" };
const ACCOUNT_ID = randomUUID();
const STATEMENT = {
  accountId: ACCOUNT_ID,
  accountCode: "1100",
  accountName: "صندوق",
  accountType: "asset",
  normalBalance: "debit",
  isContra: false,
  level: "moein",
  path: [],
  scope: "direct",
  descendants: [],
  linkedFinancialAccounts: [],
  openingBalance: "0",
  periodDebit: "100",
  periodCredit: "0",
  lines: [],
  closingBalance: "100",
};

function request(qs = ""): NextRequest {
  return { url: `http://localhost:3000/api/ledger/accounts/${ACCOUNT_ID}/statement${qs}` } as unknown as NextRequest;
}

function ctx(id: string = ACCOUNT_ID) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, error: null } as never);
  vi.mocked(reports.getAccountStatement).mockResolvedValue(STATEMENT as never);
  vi.mocked(setupState.accessibleLocationIdsForUserIncludingInactive).mockResolvedValue(["loc-1"]);
});

describe("GET /api/ledger/accounts/[id]/statement", () => {
  it("gates on ledger.view before touching the service", async () => {
    const denied = NextResponse.json({ error: "forbidden" }, { status: 403 });
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: null, error: denied } as never);
    expect(await GET(request(), ctx())).toBe(denied);
    expect(auth.requirePermission).toHaveBeenCalledWith(PERMISSIONS.ledgerView);
    expect(reports.getAccountStatement).not.toHaveBeenCalled();
  });

  it("defaults to direct scope and preserves existing date-range calls", async () => {
    const response = await GET(request("?dateFrom=2026-03-01&dateTo=2026-03-31"), ctx());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(STATEMENT);
    expect(reports.getAccountStatement).toHaveBeenCalledWith(
      SESSION.businessId,
      ACCOUNT_ID,
      {
        dateFrom: "2026-03-01",
        dateTo: "2026-03-31",
        scope: "direct",
        locationId: undefined,
        projectId: undefined,
      },
      null,
    );
  });

  it("passes an explicit consolidated scope through", async () => {
    await GET(request("?scope=consolidated"), ctx());
    expect(reports.getAccountStatement).toHaveBeenCalledWith(
      SESSION.businessId,
      ACCOUNT_ID,
      expect.objectContaining({ scope: "consolidated" }),
      null,
    );
  });

  it("400s an unknown scope instead of silently downgrading it", async () => {
    const response = await GET(request("?scope=everything"), ctx());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_scope" });
    expect(reports.getAccountStatement).not.toHaveBeenCalled();
  });

  it("404s a malformed account id without reaching Postgres", async () => {
    const response = await GET(request(), ctx("not-a-uuid"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "account_not_found" });
    expect(reports.getAccountStatement).not.toHaveBeenCalled();
  });

  it.each([
    "?dateFrom=2026-02-30",
    "?dateTo=banana",
    "?dateFrom=2026-03-31&dateTo=2026-03-01",
  ])("400s a malformed or reversed range: %s", async (qs) => {
    const response = await GET(request(qs), ctx());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_date_range" });
  });

  it("400s an invalid dimension filter", async () => {
    const response = await GET(request("?dimension=cost_center&value=not-a-uuid"), ctx());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_dimension" });
  });

  it("403s a branch the member cannot reach and accepts an accessible one", async () => {
    const denied = await GET(request(`?locationId=${randomUUID()}`), ctx());
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "location_not_permitted" });
    expect(reports.getAccountStatement).not.toHaveBeenCalled();

    const allowedId = randomUUID();
    vi.mocked(setupState.accessibleLocationIdsForUserIncludingInactive).mockResolvedValue([allowedId]);
    await GET(request(`?locationId=${allowedId}`), ctx());
    expect(reports.getAccountStatement).toHaveBeenCalledWith(
      SESSION.businessId,
      ACCOUNT_ID,
      expect.objectContaining({ locationId: allowedId }),
      null,
    );
  });

  it("400s a malformed project id and maps the service's tenant-ownership refusal", async () => {
    expect((await GET(request("?projectId=nope"), ctx())).status).toBe(400);

    vi.mocked(reports.getAccountStatement).mockRejectedValueOnce(new Error("invalid_project"));
    const response = await GET(request(`?projectId=${randomUUID()}`), ctx());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_project" });
  });

  it("returns 404 for an account outside this business", async () => {
    vi.mocked(reports.getAccountStatement).mockResolvedValueOnce(null);
    const response = await GET(request(), ctx());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "account_not_found" });
  });
});
