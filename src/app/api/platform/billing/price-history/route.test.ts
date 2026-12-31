import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  read: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.guard,
  withPlatformScope: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
}));
vi.mock("@/lib/billing/price-history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/price-history")>();
  return { ...actual, readPriceHistory: mocks.read };
});

import { GET } from "./route";

function request(query: string) {
  return new Request(`http://localhost/api/platform/billing/price-history${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue({ session: { padmin: "admin-1" }, error: null });
  mocks.read.mockResolvedValue({
    readOnly: true,
    asOf: "2026-12-31T00:00:00.000Z",
    target: { type: "plan", key: "pro", label: null },
    versions: [],
    current: null,
    affected: {
      basis: "plan_subscription",
      asOf: "2026-12-31T00:00:00.000Z",
      totalBusinesses: 0,
      limit: 100,
      businesses: [],
      truncated: false,
      caveats: [],
    },
  });
});

describe("GET /api/platform/billing/price-history", () => {
  it("requires billing.view before reading price history", async () => {
    mocks.guard.mockResolvedValue({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    });
    const res = await GET(request("?targetType=plan&targetKey=pro"));
    expect(res.status).toBe(403);
    expect(mocks.guard).toHaveBeenCalledWith("billing.view");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("reads a plan history and affected-business preview without writes", async () => {
    const res = await GET(request("?targetType=plan&targetKey=%20pro%20"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ readOnly: true, target: { type: "plan", key: "pro" } });
    expect(mocks.read).toHaveBeenCalledWith({ targetType: "plan", targetKey: "pro" });
  });

  it("passes a validated service-term months value", async () => {
    const res = await GET(
      request("?targetType=service_term&targetKey=app%3Aaccounting&termMonths=3"),
    );
    expect(res.status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith({
      targetType: "service_term",
      targetKey: "app:accounting",
      termMonths: 3,
    });
  });

  it("rejects invalid target types, keys, services and terms without reading", async () => {
    for (const query of [
      "?targetType=unknown&targetKey=pro",
      "?targetType=plan&targetKey=",
      "?targetType=service&targetKey=accounting",
      "?targetType=service&targetKey=app%3Ano-such-app",
      "?targetType=service_term&targetKey=app%3Aaccounting",
      "?targetType=service_term&targetKey=app%3Aaccounting&termMonths=6",
    ]) {
      const res = await GET(request(query));
      expect(res.status).toBe(400);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
