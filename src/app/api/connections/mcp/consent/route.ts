import { isLegacyGrants, parseMcpGrants } from "@/lib/mcp/grants";
import { withTenantTransaction } from "@/lib/db";
import { readSharedMcpConsent } from "@/lib/mcp/shared-oauth";
import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission, requireRole } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { isFeatureEnabled } from "@/lib/features";
import { resolveActiveLocation } from "@/lib/setup-state";
import { listBranches } from "@/lib/branch-service";
import { getMcpClient, issueAuthorizationCode, resolveSharedTenantMcpClient, validateAuthorizationRequest } from "@/lib/mcp/oauth-service";
import { parseMcpScopes, isMcpWriteMode } from "@/lib/mcp/scopes";

/**
 * The owner's "allow" on the consent screen.
 *
 * This is the *only* place in the OAuth flow where a decision is made, and it is
 * the only one that requires a tenant session — which is the point of splitting
 * it out from `/api/mcp/oauth/*` (all public by necessity) and putting it under
 * `/api/connections`, where middleware already demands a session and this handler
 * demands the Owner role.
 *
 * Everything the query string carries is re-validated here against the
 * registered client before anything is minted, so a tampered `redirect_uri` or
 * `code_challenge` on the consent URL can only produce a refusal.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.integrationsView);
  if (error) return error;

  if (!(await isFeatureEnabled(session.businessId, "api_platform"))) {
    return NextResponse.json({ error: "feature_disabled" }, { status: 403 });
  }

  const clientId = request.nextUrl.searchParams.get("client_id") ?? "";
  const sharedTicket = request.nextUrl.searchParams.get("shared");
  const shared = await readSharedMcpConsent(sharedTicket);
  if (sharedTicket !== null) {
    if (!shared || !session.platformUserId || session.imp) {
      return NextResponse.json({ error: "invalid_client" }, { status: 403 });
    }
    const owner = await requireRole("owner");
    if (owner.error) return owner.error;
  }
  const client = shared
    ? { clientId: shared.clientHash, clientName: shared.clientName }
    : await getMcpClient(session.businessId, clientId);
  if (!client) return NextResponse.json({ error: "invalid_client" }, { status: 404 });

  const location = await resolveActiveLocation(session);
  // Issue #883 §1 — the consent screen needs the branch vocabulary to let
  // the owner narrow the connection: every active branch this member could
  // name (id + name only — the picker shows no other data).
  const branches = await listBranches(session.businessId);
  return NextResponse.json({
    client: { clientId: client.clientId, clientName: client.clientName },
    branch: location ? { id: location.id, name: location.name } : null,
    branches: branches
      .filter((branch) => branch.isActive)
      .map((branch) => ({ id: branch.id, name: branch.name })),
    requestedScopes: shared?.scopes ?? parseMcpScopes(
      (request.nextUrl.searchParams.get("scope") ?? "").split(/\s+/).filter(Boolean),
    ),
  });
});

interface ConsentBody {
  shared?: string;
  sharedBusinessId?: string;
  clientId?: string;
  redirectUri?: string;
  codeChallenge?: string;
  state?: string | null;
  requestedScopes?: unknown;
  approvedScopes?: unknown;
  writeMode?: unknown;
  connectionName?: string;
  /**
   * Issue #883 §1 — the app/branch grants the owner ticked on the consent
   * screen. Passed through verbatim; the service validates shape + that every
   * named branch is real, and fails closed with `invalid_grants` otherwise.
   */
  grants?: unknown;
}

export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.mcpManage);
  if (error) return error;

  if (!(await isFeatureEnabled(session.businessId, "api_platform"))) {
    return NextResponse.json({ error: "feature_disabled" }, { status: 403 });
  }

  let body: ConsentBody;
  try {
    const value = await request.json() as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid body");
    body = value as ConsentBody;
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const writeMode = body.writeMode ?? "approve";
  if (!isMcpWriteMode(writeMode)) {
    return NextResponse.json({ error: "invalid_write_mode" }, { status: 400 });
  }

  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

  if (body.shared !== undefined) {
    const shared = await readSharedMcpConsent(body.shared);
    if (!shared || !session.platformUserId || session.imp) {
      return NextResponse.json({ error: "invalid_client" }, { status: 403 });
    }
    const owner = await requireRole("owner");
    if (owner.error) return owner.error;
    if (body.sharedBusinessId !== session.businessId) {
      return NextResponse.json({ error: "wrong_business" }, { status: 403 });
    }
    if (isLegacyGrants(parseMcpGrants(body.grants))) {
      return NextResponse.json({ error: "invalid_grants" }, { status: 400 });
    }
    const result = await withTenantTransaction(session.businessId, async () => {
      const client = await resolveSharedTenantMcpClient(session.businessId, shared.clientHash, shared.redirectUri);
      if (!client) return { ok: false, error: "invalid_client" } as const;
      return issueAuthorizationCode({
        businessId: session.businessId,
        clientId: client.clientId,
        redirectUri: shared.redirectUri,
        codeChallenge: shared.codeChallenge,
        state: shared.state,
        requestedScopes: shared.scopes,
        approvedScopes: parseMcpScopes(body.approvedScopes),
        writeMode,
        locationId: location.id,
        userId: session.sub,
        connectionName: typeof body.connectionName === "string" ? body.connectionName : client.clientName,
        grants: body.grants,
        sharedClientHash: shared.clientHash,
      });
    }, { locationId: location.id, userId: session.sub });
    return consentResult(result);
  }

  // Re-run the full authorization-request validation from the values the page
  // is echoing back, rather than trusting that /authorize already passed them:
  // the browser has held them in a URL in between.
  const params = new URLSearchParams({
    response_type: "code",
    client_id: body.clientId ?? "",
    redirect_uri: body.redirectUri ?? "",
    code_challenge: body.codeChallenge ?? "",
    code_challenge_method: "S256",
  });
  const validation = await validateAuthorizationRequest(session.businessId, params);
  if (!validation.ok) {
    return NextResponse.json(
      { error: "error" in validation ? validation.error : "invalid_request" },
      { status: 400 },
    );
  }

  const result = await issueAuthorizationCode({
    businessId: session.businessId,
    clientId: validation.request.clientId,
    redirectUri: validation.request.redirectUri,
    codeChallenge: validation.request.codeChallenge,
    state: body.state ?? null,
    requestedScopes: parseMcpScopes(body.requestedScopes),
    approvedScopes: parseMcpScopes(body.approvedScopes),
    writeMode,
    locationId: location.id,
    // Every write this connection ever makes runs under this owner's authority.
    userId: session.sub,
    connectionName: body.connectionName ?? validation.client.clientName,
    grants: body.grants,
  });
  return consentResult(result);
});

function consentResult(result: { ok: true; redirectTo: string } | { ok: false; error: string }) {
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

  const response = NextResponse.json({ redirectTo: result.redirectTo });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
