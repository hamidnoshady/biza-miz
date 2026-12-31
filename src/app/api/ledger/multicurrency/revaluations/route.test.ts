import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { query } from "@/lib/db";
import { accessibleLocationsFor } from "@/lib/setup-state";
import { MulticurrencyError, previewFxRevaluation, runFxRevaluation } from "@/lib/multicurrency-service";
import { GET as preview } from "./preview/route";
import { GET as list, POST as post } from "./route";

vi.mock("@/lib/auth", () => ({
  requirePermission: async () => ({
    session: { businessId: "tenant", sub: "member", locationId: "current" },
    membership: { locationScope: "all" },
    error: null,
  }),
  withTenantScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/db", async (original) => ({ ...(await original<typeof import("@/lib/db")>()), query: vi.fn() }));
vi.mock("@/lib/setup-state", async (original) => ({
  ...(await original<typeof import("@/lib/setup-state")>()),
  accessibleLocationsFor: vi.fn(),
}));
vi.mock("@/lib/multicurrency-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/multicurrency-service")>()),
  previewFxRevaluation: vi.fn(),
  runFxRevaluation: vi.fn(),
}));

const url = "https://tenant.example/api/ledger/multicurrency/revaluations";
const previewUrl = `${url}/preview?currency=USD&asOf=2026-03-31`;
const selection = { currencyCode: "USD", asOf: "2026-03-31" };
const review = { ...selection, reviewVersion: "a".repeat(64), expiresAt: Date.now() + 60_000, idempotencyKey: "review-1" };
const actor = { businessId: "tenant", actorId: "member" };
const locations = [{ id: "current", name: "Current", address: null, phone: null, timezone: "UTC", color: "slate" }];
const unrestricted = { locations, businessLocationCount: 1, canSwitch: false, sitePinned: false, siteBranchError: null };

function submit(body: object) {
  return post(new NextRequest(url, { method: "POST", body: JSON.stringify(body) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(accessibleLocationsFor).mockResolvedValue(unrestricted);
});

describe("business-wide FX review", () => {
  it("refuses empty or partial scopes, and a site pin even when it covers the only local branch", async () => {
    for (const scope of [
      { ...unrestricted, locations: [], businessLocationCount: 0 },
      { ...unrestricted, businessLocationCount: 2 },
      { ...unrestricted, sitePinned: true },
    ]) {
      vi.mocked(accessibleLocationsFor).mockResolvedValue(scope);
      expect((await list(new NextRequest(url))).status).toBe(403);
      expect((await preview(new NextRequest(previewUrl))).status).toBe(403);
      expect((await submit(review)).status).toBe(403);
    }
    expect(query).not.toHaveBeenCalled();
    expect(previewFxRevaluation).not.toHaveBeenCalled();
    expect(runFxRevaluation).not.toHaveBeenCalled();
  });

  it("binds both calls to the session identity and passes the review unchanged", async () => {
    const rate = { rateId: "rate", rate: "123.45", totalGain: "0", totalLoss: "0", lines: [] };
    const result = { ...selection, ...rate, revaluationId: "run", entryId: null };
    vi.mocked(previewFxRevaluation).mockResolvedValueOnce({ ...review, ...rate });
    const response = await preview(new NextRequest(previewUrl));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(previewFxRevaluation).toHaveBeenCalledWith({ ...selection, ...actor, rateId: null });
    vi.mocked(runFxRevaluation).mockResolvedValueOnce({ ...result, duplicate: false });
    expect((await submit({ ...review, businessId: "ignored", actorId: "ignored" })).status).toBe(201);
    expect(runFxRevaluation).toHaveBeenCalledWith({ ...review, ...actor, rateId: null });
    vi.mocked(runFxRevaluation).mockResolvedValueOnce({ ...result, duplicate: true });
    expect((await submit(review)).status).toBe(200);
  });

  it("rejects a rate pin on preview without selecting a rate", async () => {
    const response = await preview(new NextRequest(`${previewUrl}&rateId=rate`));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "stale_revaluation_preview" });
    expect(previewFxRevaluation).not.toHaveBeenCalled();
  });

  it.each([
    { reviewVersion: undefined }, { reviewVersion: "invalid" }, { expiresAt: undefined },
    { expiresAt: 1.5 }, { idempotencyKey: undefined }, { idempotencyKey: 123 },
    { idempotencyKey: "   " }, { idempotencyKey: "a".repeat(129) }, { rateId: "rate" },
  ])("rejects an incomplete or malformed review with 409: %o", async (patch) => {
    const response = await submit({ ...review, ...patch });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "stale_revaluation_preview" });
    expect(runFxRevaluation).not.toHaveBeenCalled();
  });

  it("maps the service's stale decision to the same conflict response", async () => {
    vi.mocked(runFxRevaluation).mockRejectedValueOnce(new MulticurrencyError("stale_revaluation_preview", 409));
    const response = await submit(review);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "stale_revaluation_preview" });
  });
});
