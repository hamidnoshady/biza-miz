import { beforeAll, describe, expect, it, vi } from "vitest";
import { __clearJwtCache } from "../jwt-secret";
import { safeLoginNextPath } from "../login-contract";
import {
  createSharedMcpConsent,
  createSharedMcpGrant,
  isSharedMcpHost,
  matchesSharedResource,
  readSharedMcpClient,
  readSharedMcpConsent,
  readSharedMcpGrant,
  registerSharedMcpClient,
  SHARED_MCP_RESOURCE,
} from "./shared-oauth";

const redirectUri = "https://chatgpt.com/connector/oauth/valid_callback";
const grant = {
  businessId: "01de2597-75d4-42dd-8b4c-8cc4065cc82a",
  tenantClientId: "9d62c796-9f61-4444-8f47-4f90c6342eb9",
  clientHash: "client-digest",
};

beforeAll(() => {
  vi.stubEnv("JWT_SECRET_MCP", "tests-only-bizamiz-shared-key-00249");
  __clearJwtCache();
});

describe("shared tenant MCP OAuth", () => {
  it("recognizes exactly the configured service host and audience", () => {
    expect(isSharedMcpHost(new Headers({ host: "app.bizamiz.ir" }))).toBe(true);
    expect(isSharedMcpHost(new Headers({ host: "zaniziba.app.eshobe.com" }))).toBe(false);
    expect(isSharedMcpHost(new Headers({ host: "app.bizamiz.ir.example.com" }))).toBe(false);
    expect(matchesSharedResource(SHARED_MCP_RESOURCE)).toBe(true);
    expect(matchesSharedResource("https://zaniziba.app.eshobe.com/api/mcp")).toBe(false);
  });

  it("registers an exact ChatGPT callback without storing an anonymous tenant client", async () => {
    expect(await registerSharedMcpClient(["https://chatgpt.com.example.com/connector/oauth/a"])).toBeNull();
    expect(await registerSharedMcpClient([`${redirectUri}?next=evil`])).toBeNull();
    expect(await registerSharedMcpClient([redirectUri, "https://example.com/callback"])).toBeNull();
    const client = await registerSharedMcpClient([redirectUri]);
    expect(client).not.toBeNull();
    expect(await readSharedMcpClient(client!.clientId)).toMatchObject({ redirectUris: [redirectUri] });
    expect(await readSharedMcpClient(client!.clientId + "abc")).toBeNull();
  });

  it("preserves the original callback, state and scopes through the login redirect", async () => {
    const state = "s".repeat(512);
    const ticket = await createSharedMcpConsent({
      clientId: "client",
      redirectUri,
      codeChallenge: "c".repeat(43),
      state,
      scopes: ["pos.read"],
    });
    const next = `/mcp/consent?shared=${ticket}`;
    expect(safeLoginNextPath(next)).toBe(next);
    expect(await readSharedMcpConsent(ticket)).toMatchObject({ redirectUri, state, scopes: ["pos.read"] });
    expect(await readSharedMcpClient(ticket)).toBeNull();
  });

  it("verifies purpose and signed tenant routing claims", async () => {
    const code = await createSharedMcpGrant("code", grant, "random");
    const refresh = await createSharedMcpGrant("refresh", grant, "random");
    expect(await readSharedMcpGrant("code", code)).toEqual(grant);
    expect(await readSharedMcpGrant("refresh", refresh)).toEqual(grant);
    expect(await readSharedMcpGrant("refresh", code)).toBeNull();
    expect(await readSharedMcpGrant("code", code + "abc")).toBeNull();
  });
});
