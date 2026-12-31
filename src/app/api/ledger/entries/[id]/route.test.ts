import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { accessibleLocationsFor } from "@/lib/setup-state";
import { readPostedVoucher } from "@/lib/journal-service";
import { query } from "@/lib/db";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({ requirePermission: vi.fn(), withTenantScope: (handler: unknown) => handler }));
vi.mock("@/lib/setup-state", () => ({ accessibleLocationsFor: vi.fn() }));
vi.mock("@/lib/journal-service", () => ({ readPostedVoucher: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const request = (entry: string, search: string) => GET({
  nextUrl: new URL(`http://localhost/api/ledger/entries/${entry}${search}`),
} as NextRequest, { params: Promise.resolve({ id: entry }) });
const session = { businessId: "business-a", sub: "member", role: "accountant" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requirePermission).mockResolvedValue({ session, error: null } as never);
  vi.mocked(accessibleLocationsFor).mockResolvedValue({ locations: [{ id: "allowed-branch" }] } as never);
});

describe("individual voucher detail", () => {
  it("enforces ledger.view before branching into voucher and tenant data", async () => {
    vi.mocked(requirePermission).mockResolvedValue({ error: new Response(null, { status: 403 }) } as never);
    expect((await request(id, "?voucher=1")).status).toBe(403);
    expect(requirePermission).toHaveBeenCalledWith("ledger.view");
    expect(accessibleLocationsFor).not.toHaveBeenCalled();
    expect(readPostedVoucher).not.toHaveBeenCalled();
  });

  it("does not enter the database for malformed IDs", async () => {
    expect((await request("invalid", "?voucher=1")).status).toBe(404);
    expect(accessibleLocationsFor).not.toHaveBeenCalled();
  });

  it("passes the session tenant and allowed branches, not URL values, and does not cache", async () => {
    const entry = { id, lines: [{ debit: "9007199254740993", credit: "0" }] };
    vi.mocked(readPostedVoucher).mockResolvedValue(entry as never);
    const response = await request(id, "?voucher=1&businessId=spoof&locationId=spoof");
    expect(accessibleLocationsFor).toHaveBeenCalledWith(session);
    expect(readPostedVoucher).toHaveBeenCalledWith("business-a", id, ["allowed-branch"]);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ entry });
    expect(query).not.toHaveBeenCalled();
  });

  it("does not distinguish a foreign or inaccessible voucher from a missing voucher", async () => {
    vi.mocked(readPostedVoucher).mockResolvedValue(null);
    const response = await request(id, "?voucher=1");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "entry_not_found" });
  });

  it("hides an inaccessible compact entry before reading its lines", async () => {
    vi.mocked(query).mockResolvedValueOnce({ rows: [] } as never);
    const response = await request(id, "?locationId=spoof&businessId=spoof");
    expect(accessibleLocationsFor).toHaveBeenCalledWith(session);
    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(/WHERE je\.business_id = \$1 AND je\.id = \$2\s+AND \(je\.location_id IS NULL OR je\.location_id = ANY\(\$3::uuid\[\]\)\)/),
      [session.businessId, id, ["allowed-branch"]],
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "entry_not_found" });
    expect(readPostedVoucher).not.toHaveBeenCalled();
  });

  it.each([null, "Allowed branch"])("keeps the compact drill-down for location %s", async (locationName) => {
    vi.mocked(query).mockResolvedValueOnce({ rows: [{ id, location_name: locationName }] } as never)
      .mockResolvedValueOnce({ rows: [] } as never);
    const response = await request(id, "");
    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.any(String), [session.businessId, id, ["allowed-branch"]]);
    expect(await response.json()).toEqual({ entry: { id, locationName, lines: [] } });
    expect(readPostedVoucher).not.toHaveBeenCalled();
  });
});
