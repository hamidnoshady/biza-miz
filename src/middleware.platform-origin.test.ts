import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PLATFORM_SESSION_COOKIE, signPlatformSession } from "./lib/platform-auth-edge";
import { middleware } from "./middleware";

const host = "admin.app.example.com:8443";
const sameOrigin = `https://${host}`;
let nextIp = 20;

function call(method: string, path: string, origin?: string, token?: string) {
  // Model the public host and protocol forwarded by a TLS-terminating proxy.
  return middleware(new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      host,
      "x-forwarded-proto": "https",
      "x-forwarded-for": `203.0.113.${nextIp++}`,
      ...(origin === undefined ? {} : { origin }),
      ...(token ? { cookie: `${PLATFORM_SESSION_COOKIE}=${token}` } : {}),
    },
  }));
}

function session() {
  return signPlatformSession({ padmin: "test-admin", role: "owner", fullName: "Admin", email: "admin@example.com" });
}

async function expectBadOrigin(response: Response) {
  expect(response.status).toBe(403);
  expect(response.headers.get("x-middleware-next")).toBeNull();
  expect(await response.json()).toEqual({ error: "bad_origin" });
}

beforeEach(() => {
  vi.stubEnv("DEPLOYMENT_ROLE", "central");
  vi.stubEnv("ROOT_DOMAIN", "app.example.com");
  vi.stubEnv("SUBDOMAIN_ROUTING", "on");
  vi.stubEnv("TRUST_FORWARDED_HOST", "off");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in unit tests"); }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("platform API Origin policy", () => {
  it.each(["/api/platform/auth/login", "/api/platform/auth/mfa/verify", "/api/platform/auth/logout"])(
    "requires a matching browser Origin before %s can run without a session",
    async (path) => {
      await expectBadOrigin(await call("POST", path));
      await expectBadOrigin(await call("POST", path, "https://shop.app.example.com:8443"));
      expect((await call("POST", path, sameOrigin)).headers.get("x-middleware-next")).toBe("1");
    },
  );

  it.each(["POST", "PUT", "PATCH", "DELETE"])("requires a matching Origin on authenticated %s", async (method) => {
    const token = await session();
    const path = "/api/platform/ai/gateway";
    await expectBadOrigin(await call(method, path, undefined, token));
    await expectBadOrigin(await call(method, path, "https://shop.app.example.com:8443", token));
    expect((await call(method, path, sameOrigin, token)).headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["null", "not-an-origin", "http://admin.app.example.com:8443", "https://admin.app.example.com"])(
    "rejects a malformed or different origin: %s",
    async (origin) => expectBadOrigin(await call("POST", "/api/platform/auth/login", origin)),
  );

  it("does not require Origin for platform reads or replace the session check", async () => {
    expect((await call("GET", "/api/platform/ai/gateway", undefined, await session())).headers.get("x-middleware-next")).toBe("1");
    const response = await call("POST", "/api/platform/ai/gateway", sameOrigin);
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/platform/login");
  });

  it("does not apply the tenant Origin opt-out to platform browser mutations", async () => {
    vi.stubEnv("ORIGIN_CHECK", "off");
    await expectBadOrigin(await call("POST", "/api/platform/auth/login"));
  });

  it("keeps desktop pairing redemption reachable without Origin or cookies", async () => {
    expect((await call("POST", "/api/platform/pairing/redeem")).headers.get("x-middleware-next")).toBe("1");
  });
});
