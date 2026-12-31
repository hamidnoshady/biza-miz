import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewFxRevaluation, runFxRevaluation } from "./multicurrency-service";

const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn() }));
vi.mock("./db", () => ({
  query: mocks.query,
  withTenantTransaction: mocks.transaction,
  isPinnedToTransaction: () => false,
}));

const selection = {
  businessId: "00000000-0000-4000-8000-000000000001",
  actorId: "00000000-0000-4000-8000-000000000002",
  currencyCode: "USD",
  asOf: "2026-03-31",
};
const rateId = "00000000-0000-4000-8000-000000000003";
const runId = "00000000-0000-4000-8000-000000000004";
const idempotencyKey = "review-test";

beforeEach(() => {
  mocks.query.mockReset();
  mocks.transaction.mockReset();
  mocks.transaction.mockImplementation((_tenant: string, callback: () => Promise<unknown>) => callback());
});

function mockSnapshot() {
  mocks.query
    .mockResolvedValueOnce({ rows: [{ precision: 2, is_active: true, base_currency_code: "IRR", allowed: true }] })
    .mockResolvedValueOnce({ rows: [{ id: rateId, rate: "600000" }] })
    .mockResolvedValueOnce({ rows: [] });
}

async function reviewed() {
  mockSnapshot();
  const { reviewVersion, expiresAt } = await previewFxRevaluation(selection);
  return { ...selection, reviewVersion, expiresAt, idempotencyKey };
}

describe("reviewed FX revaluation", () => {
  it("rejects a genuine unused review at its expiration boundary", async () => {
    const request = await reviewed();
    mocks.query.mockClear();
    const clock = vi.spyOn(Date, "now").mockReturnValue(request.expiresAt);
    try {
      await expect(runFxRevaluation(request)).rejects.toMatchObject({ status: 409, message: "stale_revaluation_preview" });
      expect(mocks.query).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["40001", "23505"])("requires a matching persisted payload when recovering from %s", async (code) => {
    const request = await reviewed();
    // Simulate the loser seeing a committed winner only after rollback.
    let persistedHash: string;
    mocks.query.mockResolvedValueOnce({ rows: [] }) // lock timeout
      .mockResolvedValueOnce({ rows: [] }) // business advisory lock
      .mockResolvedValueOnce({ rows: [] }) // key not visible
      .mockResolvedValueOnce({ rows: [] }) // review not consumed in snapshot
      .mockResolvedValueOnce({ rows: [] }) // business input lock (exclusive)
      .mockResolvedValueOnce({ rows: [] }); // currency-config lock (shared)
    mockSnapshot();
    mocks.query.mockImplementationOnce(async (_sql: string, params: unknown[]) => {
      persistedHash = String(params[9]);
      throw Object.assign(new Error("concurrent write"), { code, constraint: "uq_fx_revaluations_idempotency" });
    });
    mocks.query.mockImplementationOnce(async () => ({ rows: [{ id: runId, idempotency_payload_hash: `${persistedHash}-different` }] }));
    await expect(runFxRevaluation(request)).rejects.toMatchObject({ status: 409, message: "idempotency_payload_mismatch" });
    expect(mocks.transaction).toHaveBeenNthCalledWith(2, selection.businessId, expect.any(Function), {
      userId: selection.actorId,
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls.some(([sql, params]) =>
      String(sql) === "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))" &&
      Array.isArray(params) && params[0] === `fx-revaluation:inputs:${selection.businessId}`,
    )).toBe(true);
    expect(mocks.query.mock.calls.some(([sql, params]) =>
      String(sql) === "SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))" &&
      Array.isArray(params) && params[0] === "fx-revaluation:currency-config",
    )).toBe(true);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("LOCK TABLE"))).toBe(false);
    expect(mocks.query.mock.calls.filter(([sql]) => String(sql).startsWith("INSERT"))).toHaveLength(1);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("journal_entries\n"))).toBe(false);
  });
});
