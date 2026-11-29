import { SignJWT } from "jose";
import { requestHost } from "../host";
import { getRealmSecret, verifyWithRealmSecret } from "../jwt-secret";
import { hashMcpToken, MCP_ACCESS_TOKEN_PREFIX, MCP_CODE_PREFIX, MCP_REFRESH_TOKEN_PREFIX } from "./oauth";
import { parseMcpScopes } from "./scopes";

export const SHARED_MCP_ISSUER = "https://app.bizamiz.ir";
export const SHARED_MCP_RESOURCE = `${SHARED_MCP_ISSUER}/api/mcp`;

export function isSharedMcpHost(headers: Headers): boolean {
  return requestHost(headers) === new URL(SHARED_MCP_ISSUER).host;
}

export function matchesSharedResource(resource: string | null | undefined): boolean {
  return resource == null || resource === SHARED_MCP_RESOURCE;
}

async function sign(purpose: string, claims: Record<string, unknown>, expiresIn?: string) {
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(SHARED_MCP_ISSUER)
    .setAudience(purpose);
  if (expiresIn) jwt.setExpirationTime(expiresIn);
  return jwt.sign(await getRealmSecret("mcp"));
}

async function verify(purpose: string, token: unknown): Promise<Record<string, unknown> | null> {
  if (typeof token !== "string" || token.length > 2048 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  try {
    const claims = await verifyWithRealmSecret<Record<string, unknown>>(token, "mcp");
    if (claims?.iss === SHARED_MCP_ISSUER && claims.aud === purpose) return claims;
  } catch {
    // Invalid, expired or signed in another realm.
  }
  return null;
}

export function isSharedMcpCallback(uri: unknown): uri is string {
  return typeof uri === "string" && /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]{1,128})$/.test(uri);
}

/** DCR is stateless on the shared host. Only consent can create a tenant client row. */
export async function registerSharedMcpClient(input: unknown) {
  if (!Array.isArray(input) || input.length !== 1 || !isSharedMcpCallback(input[0])) return null;
  const redirectUris = [input[0]];
  const clientId = await sign("bizamiz-mcp-client", { redirectUri: redirectUris[0] });
  return { clientId, clientName: "ChatGPT", redirectUris, createdAt: new Date().toISOString() };
}

export async function readSharedMcpClient(clientId: string) {
  const claims = await verify("bizamiz-mcp-client", clientId);
  if (!isSharedMcpCallback(claims?.redirectUri)) return null;
  return { clientId, clientName: "ChatGPT", redirectUris: [claims.redirectUri], createdAt: "" };
}

export async function createSharedMcpConsent(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scopes: readonly string[];
}) {
  // Retain the original client and grant request through login. The ticket
  // carries no membership or authority until an owner approves it.
  return sign("bizamiz-mcp-consent", {
    clientHash: hashMcpToken(input.clientId),
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    state: input.state,
    scopes: input.scopes,
  }, "15m");
}

export async function readSharedMcpConsent(ticket: unknown) {
  const claims = await verify("bizamiz-mcp-consent", ticket);
  if (!claims || !isSharedMcpCallback(claims.redirectUri) ||
      typeof claims.clientHash !== "string" || typeof claims.codeChallenge !== "string") return null;
  return {
    clientHash: claims.clientHash,
    clientName: "ChatGPT",
    redirectUri: claims.redirectUri,
    codeChallenge: claims.codeChallenge,
    state: typeof claims.state === "string" ? claims.state : null,
    scopes: parseMcpScopes(claims.scopes),
  };
}

const sharedPrefix = {
  code: `${MCP_CODE_PREFIX}shared.`,
  refresh: `${MCP_REFRESH_TOKEN_PREFIX}shared.`,
  access: `${MCP_ACCESS_TOKEN_PREFIX}shared.`,
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface SharedMcpGrant {
  businessId: string;
  tenantClientId: string;
  clientHash: string;
}

export function isSharedMcpCredential(token: string, kind: keyof typeof sharedPrefix): boolean {
  return token.startsWith(sharedPrefix[kind]);
}

export async function createSharedMcpGrant(kind: keyof typeof sharedPrefix, grant: SharedMcpGrant, nonce: string) {
  // The whole credential is hashed in the tenant tables, including the prefix
  // and routing claims. Its contents are never accepted as a standalone grant.
  return sharedPrefix[kind] + await sign(`bizamiz-mcp-${kind}`, { ...grant, nonce });
}

export async function readSharedMcpGrant(kind: keyof typeof sharedPrefix, token: string): Promise<SharedMcpGrant | null> {
  if (!isSharedMcpCredential(token, kind)) return null;
  const claims = await verify(`bizamiz-mcp-${kind}`, token.slice(sharedPrefix[kind].length));
  if (!claims || typeof claims.businessId !== "string" || !uuid.test(claims.businessId) ||
      typeof claims.tenantClientId !== "string" || !uuid.test(claims.tenantClientId) ||
      typeof claims.clientHash !== "string") return null;
  return { businessId: claims.businessId, tenantClientId: claims.tenantClientId, clientHash: claims.clientHash };
}
