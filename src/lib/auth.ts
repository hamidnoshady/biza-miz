import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_COOKIE,
  sessionCookieOptions,
  sessionHours,
  signSession as signSessionEdge,
  verifySession,
  type Role,
  type SessionPayload,
} from "./auth-edge";
import { appForApiPath } from "./app-availability";
import { isAppAvailable } from "./app-availability-service";
import { appServiceActivationState, appServiceCommercialRestriction } from "./service-activation/app-gate-service";
import { serviceGateDecision } from "./service-activation/app-gate";
import { query, withoutTenantScope } from "./db";
import { sessionStatus } from "./employee";
import { featuresForApiPath, isAnyFeatureEnabled, isFeatureEnabled } from "./features";
import { isModuleEnabled } from "./industry-guard";
import { moduleForApiPath } from "./industry-profile";
import { holooGuardedEntityType, holooLocalIdFromPath, holooOwnedIds, HOLOO_GUARDED_PREFIXES } from "./integrations/holoo/holoo-ownership";
import { PERMISSIONS, type Permission } from "./permissions";
import { authorize, denialResponse, withAuthorizationMemo } from "./authorize";
import { activeGrant } from "./platform-service";
import { platformAudit } from "./platform-auth";
import { businessScope, enterTenantScope, NO_SCOPE, runInTenantScope } from "./tenant-context";
import { capabilityForApiPath, capabilityHttpStatus, resolveCapability } from "./capabilities";
import { readDeploymentProfile } from "./deployment-mode";
import { deploymentRole } from "./deployment-role";
import { checkLocalInstallationLockGate } from "./local-activation-site-service";
import { isSupportSessionExitRequest, supportMutationAllowed } from "./support-session";
import { isTelegramIdentitySessionActive } from "./telegram-service";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Phase 17 security review — `imp.grantId`'s own doc comment (auth-edge.ts)
 * says it is "re-checked live on the server, never trusted alone," but
 * nothing ever actually called `activeGrant` outside its own definition:
 * ending or revoking an impersonation window stamped the grant row but the
 * already-minted tenant token kept working, completely unaffected, until its
 * own SESSION_HOURS expiry. This is what makes the revoke "kill switch"
 * (Phase 15's exit criterion) actually kill something — a session whose
 * grant is no longer live is treated exactly like an invalid token.
 */
async function checkImpersonation(session: SessionPayload | null): Promise<SessionPayload | null> {
  if (!session?.imp) return session;
  const grant = await activeGrant(session.imp.grantId, session.imp.adminId, session.businessId);
  if (!grant || grant.mode !== session.imp.mode) return null;
  return { ...session, imp: { ...session.imp, allowedCapabilities: grant.allowedCapabilities } };
}

/**
 * Phase 20 Wave 2 — the counterpart of checkImpersonation for
 * `employeeSessionId`: a JWT alone is not enough to keep using a session once
 * its `employee_sessions` row has been revoked or has expired, so that row is
 * re-checked live on every request rather than trusted for the token's full
 * 12-hour lifetime. (Written for PIN logins; since the #854 follow-up every
 * tenant session other than a support session has such a row.) Runs with
 * `withoutTenantScope` for the same
 * structural reason `checkImpersonation`'s `activeGrant` call does: this is
 * called from `getSession()` before `enterTenantScope` has run for the
 * request, so there is no ambient tenant scope yet to run an ordinary query
 * in — see the "employee-session-auth" entry in db.ts's `withoutTenantScope`
 * doc comment.
 */
async function checkEmployeeSession(session: SessionPayload | null): Promise<SessionPayload | null> {
  if (!session) return null;
  // A support session is bound to its grant, which checkImpersonation (run
  // before this) has just re-checked live; it never has a row of its own.
  if (session.imp) return session;
  // Issue #854 follow-up (third pass): no row, no session. Six doors used to
  // mint tenant tokens without one — the business switch, bootstrap, signup,
  // pairing, and the desktop and company hand-offs — and nothing on the
  // server could end those: «خروج» could only clear the cookie, every
  // revocation path (security center, deactivation, sign-out everywhere,
  // password reset) works on rows, and the re-mint routes re-signed such a
  // token with a fresh expiry. Every door now opens a row, so a token without
  // one was minted before that change. It is refused rather than trusted for
  // the rest of its life: the member signs in once more, into a session that
  // can be ended.
  if (!session.employeeSessionId) return null;
  const sessionId = session.employeeSessionId;

  // Bound to its own business *and* its own member: every door signs the id
  // of the row it just opened for that member, so a token naming anyone
  // else's row — in another business or the same one — names no session.
  const status = await withoutTenantScope("employee-session-auth", async () => {
    const { rows } = await query<{ expires_at: Date; revoked_at: Date | null }>(
      `SELECT expires_at, revoked_at FROM employee_sessions
        WHERE id = $1 AND business_id = $2 AND employee_id = $3`,
      [sessionId, session.businessId, session.sub],
    );
    if (!rows[0]) return null;
    return sessionStatus({ expiresAt: rows[0].expires_at, revokedAt: rows[0].revoked_at });
  });
  if (status !== "active") return null;

  // Best-effort activity marker for the sessions list — never blocks the request.
  void withoutTenantScope("employee-session-auth", () =>
    query(`UPDATE employee_sessions SET last_seen_at = now() WHERE id = $1`, [sessionId]),
  ).catch(() => {});

  return session;
}

/**
 * Issue #884 — the counterpart of `checkEmployeeSession` for
 * `nativeDeviceId`: a JWT alone must not keep an Android installation's
 * session usable once an owner/admin has revoked `native_app_devices`, so
 * that row is re-checked live on every request rather than trusted for the
 * token's full life. This is the enforcement half of the owner decision that
 * revoking a device "loses authenticated access associated with that
 * installation" — denying the next request this cheaply (no per-route code,
 * no header, nothing the installation has to be online to receive) is
 * exactly what makes it work even against a device that is offline at the
 * moment it is revoked.
 *
 * Checking `revoked_at` alone is not enough to cover a revoke -> reactivate
 * cycle: reactivating clears `revoked_at`, and a session JWT minted *before*
 * the revocation (one that was never otherwise invalidated — a backgrounded
 * tab whose token has not expired) would start resolving again the instant
 * that happens, with no login in between. `session_generation` (migration
 * 0217) is what actually makes "reactivation requires fresh authentication"
 * hold: every session is stamped with the generation that was current when
 * it was minted (`nativeDeviceGeneration`), both revoking and reactivating
 * bump the column, and a session whose stamped generation no longer matches
 * is denied regardless of what `revoked_at` currently says — the same shape
 * `checkPlatformIdentity`'s `token_version` comparison already has for a
 * password change.
 *
 * Runs under `withoutTenantScope` for the same timing reason
 * `checkEmployeeSession` does — see the "native-device-auth" entry in
 * db.ts's `withoutTenantScope` doc comment.
 */
async function checkNativeDevice(session: SessionPayload | null): Promise<SessionPayload | null> {
  if (!session?.nativeDeviceId) return session;
  const deviceId = session.nativeDeviceId;

  const valid = await withoutTenantScope("native-device-auth", async () => {
    const { rows } = await query<{ revoked_at: Date | null; session_generation: number }>(
      `SELECT revoked_at, session_generation FROM native_app_devices WHERE id = $1 AND business_id = $2`,
      [deviceId, session.businessId],
    );
    const row = rows[0];
    // A row that no longer exists behaves exactly like a revoked one: there is
    // nothing left for this session to be bound to.
    if (!row || row.revoked_at !== null) return false;
    return row.session_generation === session.nativeDeviceGeneration;
  });
  if (!valid) return null;

  // Best-effort activity marker for the device list — never blocks the request.
  void withoutTenantScope("native-device-auth", () =>
    query(`UPDATE native_app_devices SET last_seen_at = now() WHERE id = $1`, [deviceId]),
  ).catch(() => {});

  return session;
}

/**
 * Issue #976 Phase 1 — a Telegram Mini App session is valid only while its
 * globally linked Telegram identity remains active and the tenant remains a
 * Cloud business with the integrations entitlement. Re-read current membership
 * as well; this makes link revocation, deactivation, role changes and tenant
 * suspension take effect on page loads as well as guarded API calls.
 */
async function checkTelegramIdentitySession(session: SessionPayload | null): Promise<SessionPayload | null> {
  if (!session) return null;
  const linkId = session.telegramIdentityLinkId;
  const generation = session.telegramIdentityGeneration;
  const hasTelegramClaim = linkId != null || generation != null;
  if (!hasTelegramClaim) return session;
  if (
    !linkId ||
    typeof generation !== "number" ||
    !Number.isInteger(generation) ||
    generation < 1 ||
    !session.platformUserId
  ) {
    return null;
  }

  const linkActive = await isTelegramIdentitySessionActive({
    linkId,
    platformUserId: session.platformUserId,
    generation,
    businessId: session.businessId,
  }).catch(() => false);
  if (!linkActive) return null;

  const currentMembership = await authorize(session);
  return currentMembership.ok ? currentMembership.session : null;
}

/**
 * Re-check `platform_users.token_version` and `is_active` on every token
 * resolution so a password change/reset or global sign-out invalidates
 * existing sessions even on routes that call `getSession()` directly without
 * going through `authorize()`.
 */
async function checkPlatformIdentity(session: SessionPayload | null): Promise<SessionPayload | null> {
  if (!session || !session.platformUserId || session.imp) return session;
  if (typeof session.tokenVersion !== "number") return null;

  const valid = await withoutTenantScope("authorization-membership", async () => {
    const { rows } = await query<{ token_version: number; is_active: boolean }>(
      `SELECT token_version, is_active FROM platform_users WHERE id = $1`,
      [session.platformUserId],
    );
    const row = rows[0];
    return Boolean(row && row.is_active && row.token_version === session.tokenVersion);
  });

  return valid ? session : null;
}

/**
 * Signs a tenant session JWT, automatically populating `tokenVersion` from
 * `platform_users` whenever `platformUserId` is present and `tokenVersion`
 * was omitted by the caller.
 */
export async function signSession(payload: SessionPayload): Promise<string> {
  let nextPayload = payload;
  if (payload.platformUserId && typeof payload.tokenVersion !== "number") {
    try {
      const { rows } = await withoutTenantScope("login", () =>
        query<{ token_version: number }>(
          `SELECT token_version FROM platform_users WHERE id = $1`,
          [payload.platformUserId],
        ),
      );
      nextPayload = {
        ...payload,
        tokenVersion: rows[0]?.token_version ?? 1,
      };
    } catch {
      nextPayload = { ...payload, tokenVersion: 1 };
    }
  }
  return signSessionEdge(nextPayload);
}

// Re-exported so the ~93 route handlers that import these from "@/lib/auth"
// keep working; the definitions live in auth-edge.ts because src/middleware.ts
// needs them without dragging in the tenant context or the database pool.
export {
  SESSION_COOKIE,
  sessionCookieOptions,
  sessionHours,
  verifySession,
  type Role,
  type SessionPayload,
};

/**
 * Reads and verifies the session cookie, and — since Phase 12 — establishes
 * the tenant context for the rest of the request.
 *
 * The context is set on EVERY call, including to `none` when there is no valid
 * session. That unconditional set is what makes it safe to establish the scope
 * here rather than wrapping every handler body: a request can never inherit
 * whatever business the previous request on this worker happened to be for.
 * See the header comment in src/lib/tenant-context.ts.
 *
 * Server components / route handlers only.
 */
export async function resolveSessionFromToken(token: string | null | undefined): Promise<SessionPayload | null> {
  if (!token) return null;
  const verified = await verifySession(token);
  const afterImpersonation = await checkImpersonation(verified);
  const afterEmployeeSession = await checkEmployeeSession(afterImpersonation);
  const afterPlatformIdentity = await checkPlatformIdentity(afterEmployeeSession);
  const afterNativeDevice = await checkNativeDevice(afterPlatformIdentity);
  return checkTelegramIdentitySession(afterNativeDevice);
}

export async function getSession(): Promise<SessionPayload | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  const session = await resolveSessionFromToken(token);

  enterTenantScope(
    session ? businessScope(session.businessId, session.locationId, session.sub) : NO_SCOPE,
  );

  return session;
}

/**
 * The support-session claims on this request's tenant cookie, verified for
 * signature and expiry only — *not* for whether the grant is still live.
 *
 * Exactly one caller needs the unvalidated view: ending the session. Leaving
 * must still work (and still clear the cookie) after the grant has expired or
 * been revoked elsewhere, which is precisely when `getSession()` returns null.
 * The ids come from a token this server signed, never from the request body,
 * so a browser cannot point the close at somebody else's grant.
 */
export async function supportSessionClaims(): Promise<(SessionPayload & { imp: NonNullable<SessionPayload["imp"]> }) | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const claims = token ? await verifySession(token) : null;
  return claims?.imp ? { ...claims, imp: claims.imp } : null;
}

/** A support cookie whose grant is over: the page should send the operator back to the console, not to /login. */
export async function endedSupportSessionClaims() {
  const claims = await supportSessionClaims();
  if (!claims) return null;
  const live = await activeGrant(claims.imp.grantId, claims.imp.adminId, claims.businessId);
  return live && live.mode === claims.imp.mode ? null : claims;
}

/**
 * Wraps a route handler so its tenant scope survives for its *entire*
 * execution, including every query any guard or service call makes along the
 * way — not just the moment `getSession()` runs.
 *
 * `getSession()`'s own `enterTenantScope()` call (via `AsyncLocalStorage.enterWith`)
 * only reliably affects code that runs before this request's continuation is
 * next interrupted by a concurrent `AsyncLocalStorage.run()` elsewhere in the
 * process — and the background ticks in `server.ts` (rollup, backup,
 * server-sync) call `withTenant()`/`withoutTenantScope()` (`.run()`) on a timer
 * for the whole lifetime of the server. The instant one of those fires while
 * this request is in flight, `enterWith()`'s effect is lost for the rest of
 * the request: reads silently come back empty (RLS fails closed) and writes
 * throw a row-level-security violation — non-deterministically, since it
 * depends on exactly when a tick happens to interleave.
 *
 * `run()` does not have this problem — establishing the scope for a route
 * handler's whole execution here, once, up front, is what everything else
 * (`getSession()`'s later `enterTenantScope()` calls included) then correctly
 * inherits for the rest of the request, tick interleaving or not. Every route
 * handler that reaches `getSession()`, `requireRole()`, `requirePermission()`,
 * or `requireManager()` needs to be wrapped in this (or the platform
 * equivalent, `withPlatformScope` in platform-auth.ts) for that reason — see
 * docs/phases/Phase-17-Feature-Gating-Hardening.md.
 */
export function withTenantScope<Args extends unknown[]>(
  handler: (...args: Args) => Promise<NextResponse>,
): (...args: Args) => Promise<NextResponse> {
  return async (...args: Args) => {
    const store = await cookies();
    const token = store.get(SESSION_COOKIE)?.value;
    const unvalidatedSession = token ? await verifySession(token) : null;
    const session = await checkImpersonation(unvalidatedSession);
    const scope = session
      ? businessScope(session.businessId, session.locationId, session.sub)
      : NO_SCOPE;
    return runInTenantScope(scope, () => withAuthorizationMemo(async () => {
      const request = args[0] as NextRequest | undefined;

      if (session?.imp && request && MUTATING_METHODS.has(request.method) && !supportMutationAllowed(session, request.method, request.nextUrl.pathname)) {
        return NextResponse.json(
          { error: session.imp.mode === "read_only" ? "impersonation_read_only" : "support_capability_denied" },
          { status: 403 },
        );
      }

      // Phase 17 — feature-flag enforcement. Only checked once a session
      // exists: an unauthenticated request still gets its ordinary 401 from
      // the handler's own requireRole/requirePermission call, unchanged.
      if (session) {
        const pathname = request?.nextUrl.pathname ?? "";

        // Issue #974 — server/API boundary lock enforcement for Full Offline
        // (`local`) installations across both Electron and LAN clients. When
        // Cloud has confirmed denial (`locked_invalid`) or an enforced signed
        // offline lease has expired, operational APIs answer 423 Locked while
        // recovery/diagnostic/backup/audit paths remain accessible.
        if (pathname.startsWith("/api/")) {
          const lockGate = await checkLocalInstallationLockGate(
            session.businessId,
            pathname,
            request?.method ?? "GET",
          );
          if (lockGate.locked && !lockGate.allowed) {
            return NextResponse.json(
              {
                error: "local_installation_locked",
                lockReason: lockGate.lockReason,
              },
              { status: 423 },
            );
          }
        }

        // Deployment support is independent from plan entitlement. Resolve it
        // first so Local-only says "connect to cloud", never "upgrade plan".
        const capability = capabilityForApiPath(pathname);
        const deployment = capability ? await readDeploymentProfile(session.businessId) : null;
        if (capability && deployment) {
          const resolved = resolveCapability(capability, { deployment: deployment.profile, runtimeRole: deploymentRole() });
          if (!resolved.available) {
            return NextResponse.json(
              { error: "capability_unavailable", code: resolved.code, capability, status: resolved.status },
              { status: capabilityHttpStatus(resolved.code) },
            );
          }
        }

        // Any-of: a path may serve more than one entitlement (the table/floor
        // surface is `dine_in` or `reservations` — ESH-147), so it is refused
        // only when every flag it names is off.
        const flags = request ? featuresForApiPath(pathname) : [];
        // One flag uses the single-flag resolver unchanged; a list is any-of.
        const featureOn =
          flags.length === 0
            ? true
            : flags.length === 1
              ? await isFeatureEnabled(session.businessId, flags[0])
              : await isAnyFeatureEnabled(session.businessId, flags);
        if (flags.length > 0 && !featureOn) {
          return NextResponse.json(
            {
              error: "feature_disabled",
              code: "FEATURE_NOT_IN_PLAN",
              flag: flags[0],
              flags,
            },
            { status: 403 },
          );
        }

        // Phase 25 — the same enforcement, keyed on the industry's module set
        // rather than a togglable flag. A feature flag is something an
        // operator turns off; a module a trade does not have is something it
        // never had, so a jewellery business asking /api/tables is refused
        // here rather than relying on the nav not linking to it.
        const module = request ? moduleForApiPath(request.nextUrl.pathname) : null;
        if (module && !(await isModuleEnabled(session.businessId, module))) {
          return NextResponse.json({ error: "module_unavailable", module }, { status: 403 });
        }

        // App availability — the third axis, and the newest (migration 0128).
        // A flag answers "is this business entitled to it", a module "does this
        // trade have it at all"; this answers "is the app working right now" —
        // «به‌زودی», «در حال تعمیر», «غیرفعال». Refused here rather than left to
        // the UI for the same reason the two guards above are: an app that is
        // down for maintenance must be down for the fetch a page fires on
        // mount, not merely badged in the sidebar. `beta` is usable and so
        // never reaches this branch.
        const app = request ? appForApiPath(request.nextUrl.pathname) : null;
        if (app && !(await isAppAvailable(session.businessId, app))) {
          return NextResponse.json({ error: "app_unavailable", app }, { status: 503 });
        }

        // Issue #1041 — the fourth axis: the business's own *paid activation* of
        // this app. Deliberately narrow (see service-activation/app-gate.ts):
        // only a deliberate customer disable refuses anything, only mutating
        // methods are refused, and a business with no activation row is never
        // touched — so turning the feature on cannot lock an existing customer
        // out of an app they are already using. Reads stay open because the
        // issue requires a working read/export path until the retention
        // deadline actually passes; low-credit suspension is NOT a disable and
        // does not lock the app.
        if (request && app && MUTATING_METHODS.has(request.method)) {
          let activationState;
          let unpaid = false;
          try {
            activationState = await appServiceActivationState(session.businessId, app);
            // ESH-193: only an explicitly enrolled tenant whose paid service is
            // suspended is restricted. This is one extra query only in the
            // suspension state, and it is false for every legacy business.
            if (app === "accounting" || app === "website" || activationState === "suspended_insufficient_credit") {
              unpaid = await appServiceCommercialRestriction(session.businessId, app);
            }
          } catch {
            // A failed read is not "no activation row". Fail closed with a
            // retryable 503, rather than letting the mutation slip past an
            // activation state we could not read.
            return NextResponse.json(
              { error: "service_activation_check_unavailable", app },
              { status: 503 },
            );
          }
          const decision = serviceGateDecision({
            method: request.method,
            app,
            state: activationState,
            unpaid,
          });
          if (decision) {
            return NextResponse.json(
              {
                error: decision.error,
                app: decision.app,
                state: decision.state,
                ...(decision.error === "service_unpaid" ? { topUpUrl: "/settings/billing" } : {}),
              },
              { status: decision.status },
            );
          }
        }

        // Phase 26 Wave 7 — Holoo ownership guard. A row the companion mirror
        // pulled from Holoo is owned by Holoo: mutating it from this app would
        // fork the books away from Holoo. Answered from integration_mappings,
        // enforced here — one guard in one file, no CRUD route edited. When the
        // companion flag is off this short-circuits before any lookup.
        if (
          request &&
          MUTATING_METHODS.has(request.method) &&
          (await isFeatureEnabled(session.businessId, "holoo_companion"))
        ) {
          const entityType = holooGuardedEntityType(request.nextUrl.pathname);
          if (entityType) {
            const prefix = HOLOO_GUARDED_PREFIXES.find(
              ([p]) => request.nextUrl.pathname === p || request.nextUrl.pathname.startsWith(`${p}/`),
            )![0];
            const localId = holooLocalIdFromPath(request.nextUrl.pathname, prefix);
            if (localId) {
              const owned = await holooOwnedIds(session.businessId, entityType, [localId]);
              if (owned.has(localId)) {
                return NextResponse.json({ error: "holoo_owned", entityType }, { status: 409 });
              }
            }
          }
        }
      }

      // Phase 17 security review — "every impersonated action tagged in
      // platform_audit_log" (Phase 15's stated goal) previously only covered
      // the start/end/revoke of a grant, not what was actually done with it.
      // read_only mode never reaches here for a mutating method (middleware
      // 403s it first), so this fires only for the higher-trust `full` mode —
      // exactly the case that can change a customer's data.
      if (
        session?.imp &&
        request &&
        MUTATING_METHODS.has(request.method) &&
        !isSupportSessionExitRequest(request.method, request.nextUrl.pathname)
      ) {
        await platformAudit({
          adminId: session.imp.adminId,
          businessId: session.businessId,
          action: "impersonation.request",
          entity: null,
          entityId: null,
          payload: { method: request.method, path: request.nextUrl.pathname },
        });
      }

      return handler(...args);
    }));
  };
}

type GuardResult =
  | { session: SessionPayload; error: null; membership: import("./authorize").MembershipContext }
  | { session: null; error: NextResponse; membership?: never };

/**
 * Session guard with no role restriction — any signed-in member of a business.
 *
 * Deliberately narrow in what it may be used for: endpoints where every member
 * acts only on **their own** rows, so the role that would gate the screen has
 * nothing left to gate. Phase 35's notification devices, rules and inbox are
 * the case it exists for — a kitchen member choosing which of their own alerts
 * reach their own phone is not a manager-level act, and listing all six roles
 * to say "everyone" reads as an oversight rather than as a decision.
 *
 * The handler is still responsible for scoping every query to
 * `session.sub`; this guard proves who is asking, not what they may touch.
 */
export async function requireMember(): Promise<GuardResult> {
  // Goes through `authorize()` with no capability requirement so that "any
  // signed-in member" still means an *active* member of an *active* business
  // holding a *non-revoked* identity. Before the consolidation it meant only
  // "a token that verifies", which let a deactivated member keep managing
  // their notification rules and reading their own inbox.
  const decision = await authorize(await getSession());
  if (!decision.ok) return { session: null, error: denialResponse(decision) };
  return { session: decision.session, membership: decision.membership, error: null };
}

/**
 * Session + role guard for API routes.
 *
 * ## This is no longer a role comparison against the JWT
 *
 * It used to be, and that was the single largest security hole in the
 * platform: `session.role` is the role that was baked into the token *at
 * login*, so across the ~500 endpoints guarded this way a member who had since
 * been deactivated, demoted, or whose business had been suspended kept the
 * access they had that morning until their token expired. The guard never
 * looked at `users.is_active`, never looked at `businesses.status`, and never
 * re-read the role.
 *
 * It now delegates to `authorize()` like every other guard, which re-reads the
 * membership and enforces the full chain (identity → membership → tenant →
 * role/permission). The `roles` list still does what it always did — the
 * signature and the semantics of the *allow* case are unchanged, so no call
 * site needed editing — but the *deny* cases it was missing are now covered.
 *
 * New code should prefer `requirePermission`. This remains for role identity
 * that is genuinely semantic, and for the legacy endpoints not yet migrated;
 * both are inventoried in docs/architecture/authorization/ARCHITECTURE.md.
 */
export async function requireRole(...roles: Role[]): Promise<GuardResult> {
  const decision = await authorize(await getSession(), { roles });
  if (!decision.ok) return { session: null, error: denialResponse(decision) };
  return { session: decision.session, membership: decision.membership, error: null };
}

/**
 * Fine-grained guard: does this member hold `permission` right now?
 *
 * The preferred guard. It re-reads the membership through `authorize()`, so a
 * revocation, a role change, a suspended tenant and a reset password all take
 * effect on the next request.
 */
export async function requirePermission(permission: Permission): Promise<GuardResult> {
  const decision = await authorize(await getSession(), { permission });
  if (!decision.ok) return { session: null, error: denialResponse(decision) };
  return { session: decision.session, membership: decision.membership, error: null };
}

/** All listed capabilities are required; useful for bulk transfer boundaries. */
export async function requirePermissions(...permissions: Permission[]): Promise<GuardResult> {
  const decision = await authorize(await getSession(), { allPermissions: permissions });
  if (!decision.ok) return { session: null, error: denialResponse(decision) };
  return { session: decision.session, membership: decision.membership, error: null };
}


/**
 * As `requirePermission`, but any one of `permissions` is enough.
 *
 * For endpoints that serve both a reader and an editor: `GET /api/team` wants
 * `team.view`, but a member who holds only the broader `team.manage` must not
 * be locked out of the list they are allowed to edit.
 */
export async function requireAnyPermission(...permissions: Permission[]): Promise<GuardResult> {
  const decision = await authorize(await getSession(), { anyPermission: permissions });
  if (!decision.ok) return { session: null, error: denialResponse(decision) };
  return { session: decision.session, membership: decision.membership, error: null };
}

/**
 * Wave 3 floor-assistant guard. It is intentionally separate from
 * requireManager: only current cashier/waiter memberships with menu-view
 * access may use the narrow, read-only assistant.
 */
export async function requireFloorAssistant(): Promise<GuardResult> {
  const guard = await requirePermission(PERMISSIONS.menuView);
  if (guard.error) return guard;
  if (guard.session.role !== "cashier" && guard.session.role !== "waiter") {
    return { session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return guard;
}
