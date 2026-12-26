import { describe, expect, it, vi } from "vitest";
import { query } from "./db";
import { parseIncomeFilters, readIncomeRegister } from "./income-register";

vi.mock("./db", () => ({ query: vi.fn() }));
const period = { from: "2026-03-21", to: "2026-04-20" };
const filters = { ...period, page: 1 };

describe("income register filters", () => {
  it("keeps ISO dates and bounds the page without trusting URL arrays", () => {
    expect(parseIncomeFilters({}, period)).toEqual(filters);
    expect(parseIncomeFilters({ from: "2026-02-30" }, period)).toBeNull();
    expect(parseIncomeFilters({ from: "2026-04-21" }, period)).toBeNull();
    expect(parseIncomeFilters({ page: ["1", "2"] }, period)).toBeNull();
    expect(parseIncomeFilters({ page: "10001" }, period)).toBeNull();
    expect(parseIncomeFilters({ page: "0" }, period)).toBeNull();
    expect(parseIncomeFilters({ page: "01" }, period)).toBeNull();
    expect(parseIncomeFilters({ to: [period.to] }, period)).toBeNull();
    expect(parseIncomeFilters({ from: "2024-01-01", to: "2024-12-31" }, period)).not.toBeNull();
    expect(parseIncomeFilters({ from: "2024-01-01", to: "2025-01-01" }, period)).toBeNull();
  });
});

describe("income register ledger boundary", () => {
  it("requires a verified branch and never silently falls back to all branches", async () => {
    await expect(readIncomeRegister("biz", { mode: "branch", locationId: "" }, filters, false)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it("uses one tenant-and-branch revenue query and preserves exact signed Rial", async () => {
    const result = { recognized: "9007199254740993", contra: "-10", closing: "0", lines: [], more: false };
    vi.mocked(query).mockResolvedValueOnce({ rows: [result] } as never);
    expect(await readIncomeRegister("biz", { mode: "branch", locationId: "loc" }, filters, false)).toEqual(result);
    const [sql, params] = vi.mocked(query).mock.lastCall!;
    expect(params).toEqual(["biz", "loc", period.from, period.to, 30, 0, false]);
    expect(sql).toContain("a.type = 'revenue'");
    expect(sql).toContain("jl.credit::numeric - jl.debit");
    expect(sql).toContain("je.business_id = $1 AND je.location_id = $2");
    expect(sql).toContain("NOT is_carry_forward_snapshot(je)");
    expect(sql).not.toContain("is_active");
    expect(sql).not.toContain("o.business_id");
    expect(sql).toContain("AND o.location_id = $2");
    expect(sql).toContain("l.id = o.location_id AND l.business_id = $1");
  });
});
