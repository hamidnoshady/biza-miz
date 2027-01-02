import { NextRequest, NextResponse } from "next/server";
import {
  cspMode,
  cspReportingEndpoints,
  generateNonce,
  contentSecurityPolicy,
  staticSecurityHeaders,
  telegramFrameAncestorsDirective,
} from "@/lib/security-headers";
import { ROOT_LANDING_PATH, rewritesToRootLanding } from "@/lib/root-landing";

// Imported from auth-edge, not auth: middleware runs in the Edge runtime,
// where the tenant context (node:async_hooks) and the pg pool that @/lib/auth
// now pulls in cannot load.
import { SESSION_COOKIE, verifySession } from "@/lib/auth-edge";
import {
  PLATFORM_SESSION_COOKIE,
  verifyPlatformSession,
} from "@/lib/platform-auth-edge";
import {
  checkRateLimit,
  hashKey,
  sweepExpired,
  clientIpFrom,
  positiveIntFromEnv,
  type RateLimitEntry,
} from "@/lib/rate-limit";
import { isInternalCall } from "@/lib/internal-auth";
import { legacyRedirectTarget } from "@/lib/app-routes";
import { deploymentRole } from "@/lib/deployment-role";
import { supportMutationAllowed } from "@/lib/support-session";
import {
  ADMIN_HOST_LABEL,
  configuredRootDomains,
  hostRoutingEnabled,
  parseHostAny,
  preferredProto,
  primaryRootDomain,
  requestHost,
  swapHostLabel,
  type HostEnv,
  type ParsedHost,
} from "@/lib/host";

const CENTRAL_EXECUTION_PATHS = [
  "/api/rollup/ingest",
  "/api/server-sync/push",
  "/api/server-sync/pull",
  "/api/server-sync/media",
  "/api/server-sync/update-check",
  "/api/server-sync/runtime-status",
  "/api/server-sync/master",
  "/api/server-sync/digest",
  "/api/server-sync/site-profile",
  // Migration 0318 — a paired till reserves its next block of order numbers
  // from the cloud's per-location sequence. Bearer site credential; the
  // credential, never the body, names the branch and install.
  "/api/server-sync/order-number-lease",
  // Phase 46 — «ورود با حساب ابری»: the cloud half (the page the desktop opens
  // in the browser, its code-minting POST, the install's redemption and the
  // embedded pane's session hand-off). The desktop half lives under
  // /api/auth/cloud-login and runs on the site.
  "/api/server-sync/desktop-login",
  "/api/auth/desktop-login",
  "/api/auth/desktop-session",
  "/desktop-login",
  // Issue #1115 §A.3 — browser enrollment is a Cloud surface: the reservation
  // and its approval live on the central runtime, never on a site process.
  "/api/desktop-enroll",
  "/desktop-enroll",
  // The desktop release pipeline posts an Ed25519-signed manifest with a bearer
  // token of its own. It has no tenant session, so middleware must let it reach
  // the route's authorization instead of answering 401 first.
  "/api/desktop-releases/promote",
  "/api/server-sync/config/generate-token",
  "/api/peer/backup",
  "/api/v1",
  "/api/ai",
  "/api/workspace",
  "/api/billing",
  "/api/messaging",
  "/api/notifications/devices",
  "/api/notifications/public-key",
  "/api/notifications/test",
  "/api/growth",
  "/api/cms",
  "/api/website",
  "/api/connections/website",
  "/api/telegram",
  "/telegram",
  "/api/integrations",
  "/api/integrations/wordpress",
  "/api/integrations/woocommerce/webhook",
  // Tax provider/TSP callbacks verify a tenant-bound HMAC in their handler.
  "/api/integrations/tax-invoices/webhook",
  "/api/mcp",
  "/api/connections/mcp",
  "/api/well-known/oauth-",
  "/.well-known/oauth-",
  "/api/cms/revalidate",
  "/api/cms/order-events",
  "/api/pairing/redeem",
  "/api/pairing/initial-sync",
  "/api/pairing/acknowledge",
  "/api/pairing/activate",
  // Issue #1115 §A.3 — browser enrollment. The unpaired Windows app has no
  // session and no code to type: it registers a reservation (`start`) and
  // polls it (`poll`) with a device secret that never leaves the machine, and
  // the signed-in owner approves on `/desktop-enroll` (which stays
  // session-guarded, exactly like `/desktop-login`). Neither endpoint is
  // reachable without that secret, and neither names a tenant in its body.
  "/api/desktop-enroll/start",
  "/api/desktop-enroll/poll",
  "/api/local-activation/cloud",
  "/api/server-sync/credential-rotation",
  "/api/iam/snapshot",
  "/api/iam/events",
  "/api/iam/status",
  "/api/iam/commands",
  "/api/iam/detach",
  "/api/iam/login-credentials",
  "/mcp",
] as const;

export function isCentralExecutionPath(pathname: string): boolean {
  return CENTRAL_EXECUTION_PATHS.some(
    (prefix) =>
      pathname === prefix ||
      pathname.startsWith(`${prefix}/`) ||
      (prefix.endsWith("-") && pathname.startsWith(prefix)),
  );
}

/**
 * The super-admin realm: the console's pages and its API.
 *
 * Segment-aware, not a bare `startsWith("/api/platform")`: that spelling also
 * matched an unrelated future path such as `/api/platform-settings`, which a
 * site would then have answered 404 for no reason. The realm is exactly
 * `/api/platform` and everything below it (issue #1194 asserts the boundary).
 */
export function isPlatformRealmPath(pathname: string): boolean {
  return (
    pathname === "/platform" ||
    pathname.startsWith("/platform/") ||
    pathname === "/api/platform" ||
    pathname.startsWith("/api/platform/")
  );
}

/**
 * The 404 a Local or Hybrid site process gives the surfaces only the central
 * runtime has, or null when this runtime serves the path.
 *
 *  - Cloud execution APIs (`isCentralExecutionPath`). Public/bearer
 *    authentication does not imply that a site process is an execution
 *    target; their central counterparts remain reachable on the Cloud origin.
 *  - The platform realm (`isPlatformRealmPath`). The console is a
 *    central-runtime application, not merely a hidden tenant page: a site
 *    process must never expose it, its sign-in or its MFA steps, even to
 *    somebody who knows the route or has copied a platform cookie.
 *
 * Exported for src/middleware.issue-1003.test.ts. `handle()` asks before the rate limits,
 * so a probe of either costs no bucket (issue #1003).
 */
export function unsupportedOnThisRuntime(pathname: string): NextResponse | null {
  if (deploymentRole() === "central") return null;
  if (isCentralExecutionPath(pathname)) {
    return pathname.startsWith("/api/") || pathname.startsWith("/.well-known/")
      ? NextResponse.json({ error: "not_found" }, { status: 404 })
      : new NextResponse("Not Found", { status: 404 });
  }
  if (isPlatformRealmPath(pathname)) {
    return pathname.startsWith("/api/")
      ? NextResponse.json({ error: "deployment_unsupported" }, { status: 404 })
      : new NextResponse("Not Found", { status: 404 });
  }
  return null;
}

export function isTelegramMiniAppPath(pathname: string): boolean {
  return pathname === "/telegram" || pathname === "/telegram/";
}

const PUBLIC_PATHS = [
  // The root path decides, in src/app/page.tsx, between the login page and the
  // first-run wizard — and that decision needs to happen there, because only a
  // Node-runtime page can ask the database whether the install has any users
  // yet. Gating `/` here pre-empted it with an unconditional redirect to
  // /login, which made the wizard unreachable on a fresh desktop install (the
  // Electron window opens exactly `/`). The page itself sends an authenticated
  // caller on to the dashboard, so nothing is exposed by letting it run.
  "/",
  "/login",
  // The login split: the tenant origin's root is the staff quick login, and
  // the owner/manager password login moved to this subdirectory of the
  // business's own origin (src/app/admin). Like `/login` it mints nothing
  // yet — no session exists when it is reached — so it cannot require one.
  "/admin",
  "/api/auth/login",
  "/api/auth/pin-login",
  // #1585 — the remembered-login renewal endpoint. No session exists when it is
  // called (obtaining one is its whole purpose), and the credential it
  // authenticates with is an HttpOnly, SameSite=Lax, host-only cookie that this
  // route's own same-origin check backs up. It is listed here, in the
  // credential-exchange bucket below, and in BROWSER_LOGIN_MUTATION_PATHS.
  "/api/auth/refresh",
  // The public Mini App bootstrap and the Telegram secret-token webhook are
  // verified by their handlers; neither needs a tenant session first.
  "/telegram",
  "/api/telegram/session",
  "/api/telegram/webhook",
  // Issue #885 L01 — the phone-OTP door. Both halves were already listed in
  // AUTH_RATE_LIMITED_PATHS (so the platform knew they are login traffic) but
  // not here, which meant handleTenantAuth answered 401 before the route
  // handler ran. The visible «ورود با شمارهٔ موبایل» path therefore could not
  // even begin while signed out, and the form surfaced that 401 as «مهلت این
  // مرحله تمام شده است» — an expired-step message for a number that had
  // simply never been valid.
  //
  // Pre-session by the same definition as pin-login above: the point of the
  // door is that nobody is signed in yet, and the credential is the SMS code
  // itself. Both handlers keep their own validation, lockout checks and send
  // budget; this only stops the generic session gate from rejecting them
  // first. Deliberately not the whole /api/auth/phone prefix —
  // /api/auth/phone/self is self-service for an already-authenticated member
  // and stays gated.
  "/api/auth/phone-otp/request",
  "/api/auth/phone-otp/verify",
  // Issue #885 L04 — a read-only probe the login chooser needs in order to
  // stop promising offline access on a deployment that cannot offer it. No
  // session exists when the chooser renders, by definition. Answers
  // deployment profile and phone-OTP enforceability and nothing else: no
  // secrets, no member names, no counts.
  "/api/auth/login-capabilities",
  // Phase 20 Wave 3 — the biometric-login counterpart of pin-login: no
  // session exists yet either, by the same definition. Registering a new
  // authenticator (/api/auth/webauthn/register/*) is deliberately NOT here —
  // that's self-service for an already-authenticated employee, not a login
  // path, so it goes through the normal session requirement below.
  "/api/auth/webauthn/login",
  // Phase 23 follow-up — the console's one-time impersonation handoff token is
  // the credential: the caller has no session on the business's origin yet, by
  // definition (the token exists precisely to mint the first one). Same shape
  // as accept-invite.
  "/api/auth/impersonate-handoff",
  // Phase 46 — «ورود با حساب ابری». On the cloud, the desktop pane's
  // single-use session code is the credential (same shape as the handoff
  // above). On the desktop, nobody is signed in yet when the button is pressed
  // or when the browser hands back: `start` mints only a state cookie, and
  // `callback` signs no one in unless that cookie matches and the cloud
  // redeems the code for this install's own bearer credential.
  "/api/auth/desktop-session",
  "/api/auth/cloud-login/start",
  "/api/auth/cloud-login/callback",
  // Platform-company staff cross from the admin origin to the protected
  // internal tenant with a short-lived one-use token. This is a mapped staff
  // membership, not a customer impersonation grant.
  "/api/auth/company-handoff",
  // Public website forms authenticate with a site-scoped bearer credential;
  // no tenant session exists in the visitor's browser.
  "/api/website/leads",
  // ESH-147 — a customer's phone opening the QR printed on a physical table
  // has no session by definition; the opaque token in the path is the
  // credential. The handler returns a display name and the CMS site id only,
  // never a uuid, and the path has its own per-IP bucket below.
  "/api/public/table-qr",
  // Issue #908 — the public contract-signing page. The caller is an external
  // signatory who has no Bizamiz account by definition (that is the point of
  // the flow), so no session can exist. The credential is the per-recipient
  // token in the URL: 256 bits of randomness, HMAC-hashed at rest, bound to one
  // signer and one frozen document version, expiring, and revocable. The
  // handlers behind it never take a business, contract or signer id from the
  // request — the token names them — and the endpoints refuse a body that tries.
  "/sign",
  "/api/sign",
  // Customers have no staff session: the opaque 64-hex service token is the
  // credential. /api/book/ is rate-limited per IP before the public return;
  // managing an existing booking additionally requires its private receipt.
  "/book",
  "/api/book",
  // The verification QR is a random, token-only locator for a hash record. Its
  // page returns only frozen-content/PDF hashes and completion metadata, never
  // contract or signer identifiers, so it is public like the signer token page.
  "/verify/contract",
  // ESH-199 / #1384 follow-up — the email proof is opened from a mail link,
  // where no session exists. The single-use token is the credential; the page
  // renders a confirm action and the POST below redeems it.
  "/verify/email",
  "/api/auth/email/verify",
  // First-run flow: /welcome bootstraps an empty install; the state endpoint
  // answers "needsBootstrap" (and nothing more) without a session.
  "/welcome",
  "/api/setup/bootstrap",
  "/api/setup/state",
  // Desktop first-run pairing: like bootstrap, it runs against an empty
  // database, so there is no session to require. The one-time code in the body
  // is the credential, and the route refuses once any user exists.
  "/api/setup/pair",
  // Issue #1115 §A.3 — the app's half of browser enrollment, on the same
  // empty-database terms as `/api/setup/pair` (prefix match also covers the
  // poll proxy under it). Both refuse once any user exists.
  "/api/setup/enroll",
  // Desktop first-run restore (a reinstall bringing its old database back):
  // the third choice on the same empty-database screen, refused by the route
  // itself once any business or user exists, and never on a central server.
  "/api/setup/restore",
  // The cloud side of that same exchange, on whatever origin the owner copied.
  // The twin under /api/platform is unchanged, but everything with that prefix
  // is moved to the console's host — and since an owner now issues a desktop
  // code from their *own* dashboard, the address they hand the desktop app is
  // their business origin. See src/lib/pairing-redeem.ts.
  "/api/pairing/redeem",
  "/api/pairing/initial-sync",
  "/api/pairing/acknowledge",
  "/api/pairing/activate",
  // Issue #1115 §A.3 — the app's pre-session half of browser enrollment. The
  // unpaired install has no session cookie by definition: it posts the device
  // secret to `start` and to `poll`, and that secret is the credential — a
  // request id on its own answers `not_found`. Listing these two is what lets
  // their handlers run at all, exactly as the pairing entries above do. The
  // owner's `/api/desktop-enroll/approve` is deliberately NOT listed and keeps
  // the ordinary session requirement.
  "/api/desktop-enroll/start",
  "/api/desktop-enroll/poll",
  // Issue #974 — Cloud activation, periodic validation, online-only support,
  // and outbound remote-support relay for Full Offline (`local`) desktop
  // installations. Authenticated by `OFL1-…` enrollment code or `LOC1-…`
  // installation bearer credential, never a browser cookie.
  "/api/local-activation/cloud",
  "/api/server-sync/credential-rotation",
  // Phase 12: self-service business registration creates the tenant a session
  // would otherwise be scoped to, so it cannot require one. Refuses with 403
  // unless ALLOW_PUBLIC_SIGNUP is set.
  "/api/setup/signup",
  // ESH-200 (#1385) — the phone-first public door. Signup has no session by
  // definition: the number being proven is the credential. `/onboarding` is
  // reached with the encrypted, short-lived continuation cookie, not a tenant
  // session, because a person without a business has nothing to scope one to.
  // Both routes enforce the public-signup switch server-side.
  "/signup",
  "/api/auth/signup/request",
  "/api/auth/signup/verify",
  "/onboarding",
  // ESH-202 (#1387) — the short onboarding API is reached with the same
  // encrypted continuation, not a tenant session (none can exist before the
  // business does). The handler re-validates it against the database on every
  // request and never accepts a person/business id from the body.
  "/api/onboarding",
  // Phase 13: an invitee has no session and no membership of the inviting
  // business yet — the single-use token in the link is the credential.
  "/invite",
  "/api/auth/accept-invite",
  // Issue #1581 / ESH-228 — phone-first staff invitations. The invitee has no
  // session yet; the short-lived link token plus the phone-possession OTP are
  // the credentials. The handlers validate the token/hash/expiry themselves.
  "/staff-invite",
  "/api/auth/staff-invite",
  // Issue #755 §14: an owner activating the business a platform operator
  // provisioned for them has no session and no usable password (the identity
  // was created with 32 random bytes nobody knows). The single-use token in the
  // link is the credential, and redeeming it is where that person sets their
  // own password and receives their own second factor — the same shape as
  // accept-invite, and public for the same reason.
  "/activate",
  "/api/auth/owner-activation",
  // Issue #1128 §E — the external client review door, and the same shape as
  // /invite above: the person arriving has no session and must never be given
  // one, because they are the client and not staff. §B asks for "revocable
  // scoped external review links" and for resource scheduling "without a new
  // staff identity system", so the token in the URL is the whole credential and
  // there is deliberately no approve-style media permission behind it.
  //
  // The API entry is prefix-matched by `isPublicPath`, which is what keeps this
  // safe to spell this way: `/api/media/review` publishes the three token routes
  // under `/api/media/review/[token]/…` and does NOT publish the agency's own
  // `/api/media/review-rounds/…`, because that path does not start with
  // `/api/media/review/`. Those stay session-guarded with media.view/media.manage.
  "/review",
  "/api/media/review",
  "/reset-password",
  "/api/auth/password-reset",
  // Issue #885 L10 — the initiation half. Already covered by the entry above
  // through `isPublicPath`'s prefix match, and listed anyway: the two halves
  // have different reasons for being public (redemption carries a
  // single-use token in the body; initiation carries no credential at all),
  // and folding one into the other's prefix would let a future edit to the
  // redemption entry silently un-publish the request endpoint.
  "/api/auth/password-reset/request",
  // #1386 — phone-native password recovery. Both halves are pre-session by
  // definition (the caller cannot sign in), and the only credential is the
  // purpose-bound `password_recovery` SMS code. They are listed separately
  // from `/api/auth/phone-otp/*` because a recovery code must never be
  // interchangeable with a login code.
  "/api/auth/password-recovery/request",
  "/api/auth/password-recovery/verify",
  // Issue #854 follow-up — finishing an *unconfirmed* sign-out. The sign-out
  // route clears the session cookie on every answer, so when it could not end
  // the session's row, the retry necessarily arrives with no session at all.
  // Its only credential is the httpOnly, SameSite=Strict retry ticket the
  // sign-out set (path-scoped to /api/auth/logout), it takes no body, and it
  // can only *end* the sessions that ticket names — never resume one.
  // `/api/auth/logout` itself is deliberately not listed (the prefix match
  // here is per segment: this entry opens `/retry` only).
  "/api/auth/logout/retry",
  // Phase 9: the caller is another location's server, not a browser — the
  // route authenticates it with a per-location bearer token, not a session.
  "/api/rollup/ingest",
  // Phase 11: same shape — the caller is a peer server (café laptop <-> VPS),
  // authenticated by a bearer token (server-sync.ts's per-business hashed
  // token, or the legacy REMOTE_SYNC_TOKEN fallback), never a session. These
  // were missing from this list entirely, which meant this generic "no
  // session -> 401" branch below rejected every real call before it ever
  // reached the route handler's own token check — server-sync has been
  // completely unreachable regardless of a valid token until this fix.
  "/api/server-sync/push",
  "/api/server-sync/pull",
  "/api/server-sync/media",
  // Phase 46: a paired desktop redeems a one-click sign-in code with its site
  // bearer credential, checked in the route (server-sync-auth.ts).
  "/api/server-sync/desktop-login",
  // The desktop's per-tick runtime report (and the pre-runtime-status
  // update-check older installs still call) authenticate with that same site
  // bearer credential. Missing from this list, every call was answered 401
  // here, so a paired desktop never saw its target release and re-sent a
  // doomed request on every 30-second sync tick.
  "/api/server-sync/runtime-status",
  "/api/server-sync/update-check",
  // Migration 0190: master-data sync (customers, menu, tables, payment ways)
  // and the drift digest — the same site bearer credential, checked in
  // server-sync-auth.ts before anything is read or written.
  "/api/server-sync/master",
  "/api/server-sync/digest",
  "/api/server-sync/site-profile",
  // Migration 0318 — the same site bearer credential reserves the next block
  // of order numbers for this branch. No session exists for a paired till's
  // allocator call.
  "/api/server-sync/order-number-lease",
  // The IAM control plane a paired desktop reconciles before every sync tick
  // (src/lib/iam/sync.ts): snapshot, events and status are read with the site
  // bearer credential, and commands/detach are posted with it — each route
  // checks it itself (authenticateIamSite). Missing from this list, every
  // call was answered 401 here; runIamSync() then failed on every tick and
  // runServerSyncTick() skipped master data, push and pull entirely, so a
  // paired desktop showed «در حال اتصال» forever and nothing moved either way.
  // Deliberately not in SYNC_TOKEN_RATE_LIMITED_PATHS: three calls per tick on
  // top of the operational ones would spend that shared budget and put sync
  // back behind a 429 the owner cannot see.
  "/api/iam/snapshot",
  "/api/iam/events",
  "/api/iam/status",
  "/api/iam/commands",
  "/api/iam/detach",
  "/api/iam/login-credentials",
  // Migration 0132: the same shape again — the caller is another *server*
  // migrating onto this one, authenticated with a bearer token issued in the
  // super-admin console (`platform_backup_tokens`, hashed), never with a
  // session. Both endpoints answer 404 while serving is disabled, so nothing is
  // exposed by letting them through the session gate; the handlers do the auth.
  "/api/peer/backup",
  // The desktop release pipeline posts its Ed25519-signed manifest with the
  // pipeline's own bearer token (`DESKTOP_RELEASE_PUBLISH_TOKEN`), verified with
  // a constant-time comparison in the route itself. It has no tenant session by
  // definition, so without this entry `handleTenantAuth` answers 401 before the
  // handler runs — the pipeline's registration step then fails with 401 even
  // though its token is correct. Listing it here only lifts the session gate;
  // the route still refuses every caller that cannot present the token.
  "/api/desktop-releases/promote",
  // Phase 19: third-party integrations authenticate each request with a
  // bearer API key inside api-auth.ts, not with a tenant session cookie.
  // Prefix matching keeps every /api/v1/* route reachable pre-session.
  "/api/v1",
  // Phase 23: WooCommerce delivers webhooks to this URL with an HMAC-SHA256
  // signature, not a tenant session — the handler authenticates the delivery
  // against the connection's webhook secret before resolving its business.
  "/api/integrations/woocommerce/webhook",
  // Tax provider/TSP callbacks verify a tenant-bound HMAC in their handler.
  "/api/integrations/tax-invoices/webhook",
  // The other way a store connects: the WordPress plugin authenticates every
  // call with a bearer link token plus an HMAC envelope over timestamp, nonce
  // and body (src/lib/integrations/plugin-link.ts), never a tenant session.
  // Prefix-matched so the whole /ping, /handshake, /events, /jobs family is
  // reachable pre-session.
  "/api/integrations/wordpress",
  // Phase 34: the MCP connector. Every path under /api/mcp authenticates with a
  // bearer credential (a connector token, or an OAuth access token) or is part
  // of the OAuth flow that mints one — the authorize/token/register endpoints
  // exist precisely to be reachable before any session, and the MCP endpoint
  // itself is called by a program that will never hold a cookie. Prefix-matched
  // so the whole family is reachable. The one part of the flow that DOES need a
  // session — the owner pressing "allow" — deliberately lives outside this
  // prefix, at /api/connections/mcp/consent.
  "/api/mcp",
  // The OAuth discovery documents, which a client reads before it has any
  // credential at all. `/.well-known/*` is what RFC 8414/9728 specify and is
  // rewritten to `/api/well-known/*` in next.config.ts — middleware runs before
  // that rewrite, so both spellings are listed.
  "/.well-known",
  "/api/well-known",
  // Phase 23: the apex host's "which business?" router. It verifies a password
  // but mints nothing — the whole point is that no session exists on the apex —
  // so like every other credential exchange it cannot require one.
  "/api/auth/directory",
  // Phase 24 — the tenant-password MFA interstitial. Guarded by the five-minute
  // `mfa_pending` bearer token, never by a session — issuing a session first is
  // exactly what MFA exists to prevent, so by definition the caller has none
  // yet. These three were missing here entirely, which meant the generic
  // "no session -> 401" branch below rejected every one of them before the
  // route handler (which does check the bearer token) ever ran: any account
  // with MFA required could never finish signing in.
  "/api/auth/mfa/challenge",
  "/api/auth/mfa/verify",
  "/api/auth/mfa/enrol",
  // Phase 23: host resolution — "what business is this hostname?" (/resolve)
  // and "you're at the wrong address, here's the right one" (/redirect). Both
  // answer questions the Edge runtime cannot, because they need Postgres, for
  // callers who by definition have no usable session on this origin.
  "/api/host",
  // Liveness probe. Both the client status strip and the hosting platform's
  // own health check hit it without a session, and a probe that gets
  // redirected into the host resolver reads as "the app is down".
  "/api/health",
  // Issue #1003 — the CSP violation collector (`report-uri`/`report-to` in
  // src/lib/security-headers.ts). Browsers post reports without credentials,
  // from the login page as much as the dashboard, so it cannot require a
  // session; it reads nothing and answers every caller the same empty 204.
  "/api/csp-report",
  // The site relay uses a server-only bearer secret, never a browser session.
  // It accepts only Support/Bug Report envelopes and is the sole cloud channel
  // intentionally available to a fully Local installation.
  "/api/cloud-exceptions/relay",
  // The Windows Print Connector payload (public/windows). It is tenant-neutral
  // by design — the same static file for every business — but it is consumed
  // by the installer's PowerShell download, which by definition carries no
  // session cookie. Gating it behind the session check made first install
  // download the *login page's HTML* instead of the connector on every
  // host-routed deployment. The exact tenant origin is never decided here;
  // the authenticated installer route bakes it into each .cmd.
  "/windows",
];

/**
 * Phase 15 — the super-admin realm's own public entrances. The platform login
 * page and its auth endpoints must be reachable without a platform session
 * (you cannot require the thing you are trying to obtain), and `auth/me`
 * self-guards (it returns null rather than 401 when signed out, so the console
 * can bootstrap). Everything else under /platform requires the platform cookie.
 */
const PLATFORM_PUBLIC_PATHS = [
  "/platform/login",
  "/api/platform/auth/login",
  "/api/platform/auth/logout",
  "/api/platform/auth/me",
  // Desktop pairing: the caller is a freshly-installed app with no session in
  // either realm, and the one-time code in the body is the credential — the
  // same shape as accept-invite. The handler resolves it or refuses.
  "/api/platform/pairing/redeem",
  // The platform-admin twin of the tenant MFA interstitial above — same
  // bearer-token guard, same reason it must be reachable pre-session.
  "/api/platform/auth/mfa/challenge",
  "/api/platform/auth/mfa/verify",
  "/api/platform/auth/mfa/enrol",
  // Issue #1126 — the console MCP endpoint authenticates a `pospmcp_` bearer
  // credential at the route itself (`authenticatePlatformMcp`), like /api/mcp
  // does for tenants. Requiring the platform session cookie here 307'd every
  // machine client to /platform/login. The admin-host redirect above still
  // applies first, so only the canonical admin origin serves it.
  "/api/platform/mcp",
];

/**
 * The platform MCP endpoint's OAuth family (register, authorize, token, revoke).
 * Like `/api/mcp/oauth/*` on the tenant side, these are reached by a program
 * that holds no cookie — the authorize endpoint only hands the browser on to
 * the consent page, which DOES need the console session — so they are public
 * by prefix. The admin-host redirect above still applies first.
 */
export function isPlatformMcpOauthPath(pathname: string): boolean {
  return pathname.startsWith("/api/platform/mcp/oauth/");
}

/** The console page where an owner admin approves a client's authorization request. */
const PLATFORM_MCP_CONSENT_PATH = "/platform/mcp-connections/consent";

/**
 * Whether a path is served without a tenant session.
 *
 * A declared path matches itself and its subtree, never a path that merely
 * shares its text (`/logindecoy` is not `/login`). `"/"` is exact-only by the
 * same rule — its subtree form is `"//"`, which no real path starts with — so
 * listing it opens the root page alone, not the whole app.
 */
/**
 * Issue #885 — the pre-session mutations a *browser* makes while signing in.
 *
 * Everything on this list is reachable with no session, which means it also
 * returns before the Origin check further down (that one only runs on
 * requests that passed the session gate). Before the phone-OTP endpoints were
 * added to PUBLIC_PATHS that gap did not matter for them, because they were
 * never reached at all; opening them made the gap live.
 *
 * The check applied to these is deliberately weaker than the authenticated
 * one: a *missing* Origin is allowed, a *mismatched* one is not. A cross-site
 * form POST from a victim's browser always carries an Origin, so the mismatch
 * rule is what stops login CSRF — an attacker forcing a victim's browser to
 * complete a sign-in into the attacker's account. A missing Origin means a
 * non-browser caller (the desktop app, a script, a server), and refusing
 * those would break legitimate protocol and local callbacks for no gain.
 *
 * Notably absent, and why: `/api/auth/desktop-session` and
 * `/api/auth/cloud-login/callback` are cross-origin by design (a desktop app
 * talking to the cloud origin), and the `/api/server-sync`, `/api/iam`,
 * `/api/v1` and `/api/mcp` families authenticate with bearer credentials
 * rather than a cookie, so an Origin check would only reject their legitimate
 * callers.
 */
const BROWSER_LOGIN_MUTATION_PATHS = [
  "/api/auth/login",
  "/api/telegram/session",
  "/api/auth/pin-login",
  "/api/auth/phone-otp/request",
  "/api/auth/phone-otp/verify",
  "/api/auth/mfa/challenge",
  "/api/auth/mfa/verify",
  "/api/auth/mfa/enrol",
  "/api/auth/webauthn/login",
  "/api/auth/directory",
  // Issue #885 L10 — forgotten-password initiation. It is pre-session by
  // definition (the caller cannot get in), takes an email address, and can
  // cause an email to be sent, so it belongs with the other browser-driven
  // sign-in mutations behind the Origin check rather than being callable
  // cross-site.
  "/api/auth/password-reset/request",
  // #1386 — phone-native recovery sends an SMS and redeems a code, both
  // browser-driven and session-less, so they carry the same Origin rule.
  "/api/auth/password-recovery/request",
  "/api/auth/password-recovery/verify",
  // ESH-200 (#1385) — public signup is browser-driven and pre-session. The
  // request half can send an SMS, so a cross-site POST must be refused before
  // it becomes a way to make a victim's browser spend a code; the verify half
  // is the credential exchange that follows it.
  "/api/auth/signup/request",
  "/api/auth/signup/verify",
  // ESH-202 (#1387) — the continuation is the credential, but these are still
  // browser-driven pre-session mutations: a cross-site POST must not be able to
  // save another person's draft or confirm provisioning for them.
  "/api/onboarding",
  // ESH-199 / #1384 follow-up — the email proof is redeemed by a browser POST
  // from the confirmation page, so it carries the same Origin rule.
  "/api/auth/email/verify",
  // Issue #854 follow-up — the sign-out retry is session-less for the reason
  // given in PUBLIC_PATHS; a cross-site POST to it must still be refused, even
  // though all it could ever do is end a session the browser already left.
  "/api/auth/logout/retry",
  // Issue #908 — the signing page's own mutations (consent, OTP request, submit
  // signature, decline) are browser-driven and session-less, so they belong
  // behind the same Origin rule: our page's fetch carries a matching Origin, and
  // a cross-site page cannot make a victim's browser finish a signing step.
  "/api/sign",
  // #1585 — renewal is a browser-driven, pre-session mutation: a cross-site
  // POST must not be able to force a renewal (or a step-up prompt) in a
  // victim's browser. The cookie's SameSite=Lax is the first line; this is the
  // second.
  "/api/auth/refresh",
  // Issue #1581 — staff invitation request/verify/complete are browser-driven,
  // session-less mutations (the request half spends SMS credit), so a
  // cross-site POST must be refused.
  "/api/auth/staff-invite",
];

/** Is this one of the browser-driven, pre-session sign-in mutations? */
export function isBrowserLoginMutationPath(pathname: string): boolean {
  return BROWSER_LOGIN_MUTATION_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

export function isPublicPath(pathname: string): boolean {
  // The Mini App bootstrap is public; authenticated Mini App subroutes must
  // pass the normal session/host boundary like every other protected page.
  if (pathname.startsWith("/telegram/") && pathname !== "/telegram/") return false;
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/**
 * The handful of paths still answered on a host that parses as "unknown"
 * (not under ROOT_DOMAIN at all). Everything else is a 404 — see the
 * fail-closed block in `handle()` for why. Kept as its own exported
 * predicate so the middleware test can hold the list honest: every entry
 * here is an explanation or a probe, never anything that authenticates.
 */
export function unknownHostAllowedPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/api/health" ||
    // The rate limiter's durable counter, which middleware calls on *itself*
    // over loopback (internalBaseOrigin in src/lib/rate-limit.ts defaults to
    // http://127.0.0.1:{PORT}). That Host header is `127.0.0.1`, which is never
    // under ROOT_DOMAIN — so failing closed here 404'd the call on every
    // host-routed deployment and silently dropped every bucket back to the
    // per-process Map: the reset-on-restart, not-shared-across-replicas
    // behaviour Phase 24 Wave 5 exists to remove. This path serves no tenant
    // and no console, and it authenticates with the internal secret derived
    // from JWT_SECRET (src/lib/internal-auth.ts), so letting it through on a
    // hostname nobody vouches for opens no entrance to anything.
    pathname === "/api/internal/rate-limit" ||
    // CMS usage ingest authenticates with its own billing credential, not a
    // tenant session and not the internal JWT secret.
    pathname === "/api/internal/billing/usage/v1/batch" ||
    pathname === "/api/host" ||
    pathname.startsWith("/api/host/")
  );
}

/** Methods that change state — the ones a read-only impersonation may not use. */
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * A POST that pretends to invoke a server action.
 *
 * This app has none: every mutation is a route handler under `/api/**`. So a
 * request carrying `next-action` reaches Next's own "this app has no server
 * actions, answer 404 early" branch — which *warns* on the way out
 * (`The Server Reference ID did not match the expected format. Received "x"`,
 * plus the stack, once per request) into the same log stream an operator reads to
 * find a broken café. Nothing of ours can send one — no client code, the print
 * agent, the WordPress plugin or the service worker (which only ever reads GET)
 * puts that header on a request — so whatever arrives with it is a scanner probing
 * the Server Action surface with `0`, `1`, `x` and `action` for an id, or a client
 * aimed at whatever else this address used to serve. Both are answered the same
 * way, and the log stops being where an operator has to notice them.
 */
const SERVER_ACTION_ID = /^[0-9a-f]{42}$/;

/**
 * Whether to refuse a request before the router sees it — the malformed ids only,
 * which is the whole of what middleware can decide without reading a body. A
 * well-formed one (`SERVER_REFERENCE_ID_LENGTH` hex characters: one info byte plus
 * the module/export hash) is passed through to fail in Next's own way, so this
 * guard does not have to be revisited on the day the app grows its first server
 * action.
 *
 * `/api/**` is exempt, and not for tidiness: a route handler never reads the
 * header (only the page render path does), so a POST to one of them is already
 * answered by that handler on its own terms. Refusing it here instead would
 * change documented behaviour for every integration, print agent and peer server
 * that ever calls us, to silence a log line that was never going to be written.
 *
 * Exported for `src/middleware.test.ts`, which holds the three edges: a malformed
 * id on a page path is refused, a well-formed id, a non-POST and an API path are
 * not touched.
 */
export function isStrayServerActionCall(
  method: string,
  pathname: string,
  nextAction: null | string,
): boolean {
  if (method !== "POST" || nextAction === null || pathname.startsWith("/api/"))
    return false;
  return !SERVER_ACTION_ID.test(nextAction);
}

/**
 * Phase 17 — tenant-scoped rate limiting. Four independent fixed-window
 * counters, keyed so that one business (or one runaway bearer-token client,
 * or one IP hammering a login form) can only ever exhaust its own bucket:
 *
 *  - `businessLimits`: every authenticated tenant API request, keyed by
 *    `session.businessId` (decoded from the JWT — no DB lookup needed here).
 *    This is the exit criterion itself: "one business's traffic ... can't
 *    degrade another's".
 *  - `syncTokenLimits`: the session-less, bearer-token server-to-server
 *    routes (`rollup/ingest`, `server-sync/push`, `server-sync/pull`).
 *    Middleware can't resolve a token to a business without the DB, so this
 *    keys on the token itself (hashed, so raw tokens never sit in memory as
 *    map keys) — a runaway or misconfigured sync client can only ever
 *    saturate its own bucket, not every business sharing this server.
 *  - `apiKeyLimits`: the session-less public API route family, keyed by a
 *    hash of its Authorization header so one integration cannot starve other
 *    businesses (or retain a raw secret in this process).
 *  - `authIpLimits`: credential-exchange endpoints, keyed by IP, ahead of any
 *    session — the login routes have no other request-volume defence today.
 *
 * All four Maps are module-level and unbounded by nothing but `sweepExpired`
 * (called occasionally, not per-request) — the business map stays small on
 * its own (one entry per business), but the IP/token maps grow with every
 * distinct caller ever seen.
 */
const businessLimits = new Map<string, RateLimitEntry>();
const syncTokenLimits = new Map<string, RateLimitEntry>();
const apiKeyLimits = new Map<string, RateLimitEntry>();
const authIpLimits = new Map<string, RateLimitEntry>();
const tableQrLimits = new Map<string, RateLimitEntry>();
const appointmentIpLimits = new Map<string, RateLimitEntry>();
const telegramWebhookIpLimits = new Map<string, RateLimitEntry>();
const rosterIpLimits = new Map<string, RateLimitEntry>();
const desktopEnrollIpLimits = new Map<string, RateLimitEntry>();
const initialSyncIpLimits = new Map<string, RateLimitEntry>();
const mcpLimits = new Map<string, RateLimitEntry>();

/**
 * The tenant API ceiling: 300 requests a minute per business, by default.
 *
 * Tunable through the env, and only through the env (see `positiveIntFromEnv`),
 * because it is the one limit that also describes how much traffic a *job*
 * sends: the media E2E job runs four browser suites against one seeded business
 * in the same minute, and the cheque suite's seeding alone is ~170 requests a
 * minute. When the bucket ran dry there, the cheque script's first call got
 * `429 {"error":"rate_limited"}` and the run failed as if the product were
 * broken. The default stays 300 for every deployment — that job raises it.
 */
const BUSINESS_API_LIMIT = positiveIntFromEnv("BUSINESS_API_LIMIT", 300);
const BUSINESS_API_WINDOW_MS = 60_000;
const SYNC_TOKEN_LIMIT = 60;
const SYNC_TOKEN_WINDOW_MS = 60_000;
const API_KEY_LIMIT = 120;
const API_KEY_WINDOW_MS = 60_000;
const AUTH_IP_LIMIT = 20;
const AUTH_IP_WINDOW_MS = 60_000;

/**
 * ESH-147 — a scanned table QR. One scan is one GET; a shared café Wi-Fi means
 * many guests can share an IP, and a menu page may re-resolve on navigation.
 * The bucket therefore has to be generous enough for a busy table (120/min),
 * while still bounding an enumerating client. Namespaced separately from the
 * other IP buckets because the durable counter keys on the string, not the Map.
 */
const TABLE_QR_IP_LIMIT = 120;
const TABLE_QR_IP_WINDOW_MS = 60_000;
// Telegram may deliver updates concurrently from a small set of source IPs;
// keep a dedicated generous ceiling so it cannot be starved by browser logins.
const TELEGRAM_WEBHOOK_IP_LIMIT = 1_200;
const TELEGRAM_WEBHOOK_IP_WINDOW_MS = 60_000;
/**
 * The staff picker's roster read gets its own bucket, and a much larger one,
 * because it is the *landing page* of a business's origin rather than a
 * credential attempt: src/app/page.tsx sends every signed-out visitor to
 * /login, and /login's only content is the picker, so one of these fires on
 * every single visit from every terminal.
 *
 * It used to share `AUTH_IP_LIMIT` (20/min) with the credential exchanges it
 * precedes. That made the login screen able to lock itself out: a handful of
 * tills behind one café NAT address — one shared public IP, and behind no
 * proxy at all they share the literal key `ip:unknown` — spend the budget on
 * page loads alone, after which `POST /api/auth/pin-login` answers 429 too and
 * nobody can sign in for the rest of the window. Enumeration still needs a
 * ceiling (this route lists a business's staff pre-session), so it keeps one;
 * it just no longer competes with the PIN that follows it. Brute-forcing the
 * PIN itself stays bounded twice over — by AUTH_IP_LIMIT here and by the
 * per-employee lockout in employee-service.ts.
 */
const ROSTER_IP_LIMIT = 120;
const ROSTER_IP_WINDOW_MS = 60_000;
/**
 * Issue #1115 §A.3 — browser enrollment. The Windows app polls its reservation
 * every 2.5 s (24/min) while the owner is in the browser, and the first-run
 * wizard's own start call shares the address. That is three times the
 * credential-exchange budget (`AUTH_IP_LIMIT`, 20/min), which exists to slow
 * down *guessing* a short secret — but this pair is not guessable: the poll is
 * authenticated by a 32-byte secret whose hash it must reproduce, and a start
 * creates a row rather than testing one. It gets its own generous ceiling so
 * an office behind one NAT address cannot lock its own enrollment out, and so
 * polling cannot starve the sign-ins that follow it.
 */
const DESKTOP_ENROLL_IP_LIMIT = 120;
const DESKTOP_ENROLL_IP_WINDOW_MS = 60_000;
/**
 * Issue #1115 — the desktop's durable initial-sync job fetches a snapshot one
 * verified chunk per request (up to 4096 chunks at 128 KiB each), so a >2.5 MiB
 * snapshot needs more than the 20/min credential-exchange budget and used to
 * get 429 on its first block. The path gets a dedicated high-volume IP bucket
 * sized for the protocol maximum plus start/status/ack/cancel overhead.
 * Brute-force protection stays intact because the route itself enforces the
 * strict 20/min per-IP credential budget for every non-chunk action (`start`,
 * `status`, `cancel`, `ack`) with its own durable key.
 */
const INITIAL_SYNC_IP_LIMIT = 4_500;
const INITIAL_SYNC_IP_WINDOW_MS = 60_000;
// Phase 34 — the MCP realm's own bucket, keyed by bearer credential (or by IP
// where there is none yet, which is the OAuth flow). Higher than the public
// API's, because a single model turn routinely fans out into a handful of tool
// calls and an owner watching a chat stall on a 429 has no way to tell why.
const MCP_LIMIT = 240;
const MCP_WINDOW_MS = 60_000;

const STALE_ENTRY_MS = 5 * 60_000;
const SWEEP_EVERY_N_REQUESTS = 200;
let requestsSinceSweep = 0;

function maybeSweep(now: number) {
  requestsSinceSweep += 1;
  if (requestsSinceSweep < SWEEP_EVERY_N_REQUESTS) return;
  requestsSinceSweep = 0;
  sweepExpired(businessLimits, now, STALE_ENTRY_MS);
  sweepExpired(syncTokenLimits, now, STALE_ENTRY_MS);
  sweepExpired(apiKeyLimits, now, STALE_ENTRY_MS);
  sweepExpired(authIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(appointmentIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(telegramWebhookIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(rosterIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(desktopEnrollIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(initialSyncIpLimits, now, STALE_ENTRY_MS);
  sweepExpired(mcpLimits, now, STALE_ENTRY_MS);
}

function clientIp(request: NextRequest): string {
  const trustedHops = Number(process.env.TRUSTED_PROXY_HOPS ?? "1");
  const ip = clientIpFrom(request.headers, trustedHops);
  if (ip !== "unknown") return ip;
  return "unknown";
}

function rateLimited(retryAfterMs: number): NextResponse {
  return NextResponse.json(
    { error: "rate_limited" },
    {
      status: 429,
      headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) },
    },
  );
}

/** Credential-exchange endpoints in both auth realms — brute-force targets with no session to key on yet. */
const AUTH_RATE_LIMITED_PATHS = [
  "/api/auth/login",
  "/api/telegram/session",
  "/api/auth/pin-login",
  // The login screen's «همگام‌سازی دوباره» for missing replicated credentials
  // is a pre-session action that makes the site call the cloud, so it shares
  // this per-IP bucket instead of being an unbounded outbound trigger.
  "/api/auth/pin-login/roster/sync",
  // Phase 46: both redeem a single-use sign-in code.
  "/api/auth/desktop-session",
  "/api/auth/cloud-login/callback",
  // Phase 20 Wave 3 — the biometric login ceremony's two steps. Deliberately
  // *not* the staff picker's roster read, which preceded the PIN here until it
  // turned out that sharing one 20/min budget let the login page's own loads
  // starve the PIN that follows it — see isStaffRosterPath and ROSTER_IP_LIMIT.
  "/api/auth/webauthn/login/options",
  "/api/auth/webauthn/login/verify",
  "/api/platform/auth/login",
  // Phase 23 — the apex directory checks a password from an unauthenticated
  // public origin, so it is a brute-force target on exactly the same terms as
  // the login routes above and shares their per-IP bucket.
  "/api/auth/directory",
  // Phase 23 follow-up — a one-time impersonation handoff token is a
  // credential exchange like every other token/code redemption, so it shares
  // the per-IP bucket rather than going unlimited.
  "/api/auth/impersonate-handoff",
  // A pairing code is a 12-character credential submitted without a session,
  // and /api/setup/pair forwards one; the acknowledgement is the same credential exchange and belongs in the same per-IP
  // bucket as every other credential exchange rather than going unlimited.
  "/api/platform/pairing/redeem",
  "/api/pairing/redeem",
  "/api/pairing/acknowledge",
  "/api/setup/pair",
  // The first-run restore's verify/apply (not its upload pieces, which a
  // single file sends dozens of): no session exists yet, like pair.
  "/api/setup/restore",
  // Self-service business registration accepts an *existing* platform user's
  // email with a guessed password (adding a business to an already-registered
  // account authenticates against that account's real password — see
  // business-provisioning.ts's EmailPasswordMismatchError) and had no per-IP
  // throttle of its own at all: unlike every route above it sits outside this
  // list, so an attacker could try passwords against a known Owner email
  // indefinitely, limited only by bcrypt's own cost. It shares the same
  // per-IP bucket as every other credential exchange rather than going
  // unlimited.
  "/api/setup/signup",
  // ESH-200 (#1385) — public registration spends SMS credit and verifies a
  // six-digit code from a pre-session caller. The per-number send budget lives
  // in public-signup.ts (`signup` realm); this is the outer per-IP ceiling.
  "/api/auth/signup/request",
  "/api/auth/signup/verify",
  // Phase 24 — the tenant/platform MFA interstitial (see PUBLIC_PATHS above):
  // `verify` checks a 6-digit TOTP/SMS code or a 10-code recovery list against
  // a pending login, and `enrol` is reachable with the same bearer token.
  // `challenge` already carries its own per-identity limiter
  // (mfa-rate-limit.ts) but shares this bucket too, same as every other
  // pre-session endpoint, since it is still a plain per-IP target.
  "/api/auth/mfa/challenge",
  "/api/auth/mfa/verify",
  "/api/auth/mfa/enrol",
  // Phase 42 — the phone-OTP door's two steps: `request` spends SMS credit
  // and `verify` guesses a 6-digit code, both pre-session (see the sibling
  // comment in PUBLIC_PATHS). The per-identity send limiter lives in
  // phone-otp.ts; this per-IP bucket is the outer ceiling.
  "/api/auth/phone-otp/request",
  "/api/auth/phone-otp/verify",
  // Issue #1581 — the staff invitation's phone-possession OTP and credential
  // enrollment are pre-session credential exchanges, like the phone-OTP pair.
  "/api/auth/staff-invite/request-otp",
  "/api/auth/staff-invite/verify",
  "/api/auth/staff-invite/complete",
  // #1585 — renewal presenting a password for a changed device context is a
  // credential exchange, so it shares the per-IP brute-force bucket.
  "/api/auth/refresh",
  // #1386 — password recovery spends SMS credit and guesses a 6-digit code
  // without a session, like the login OTP pair above. It shares the per-IP
  // bucket; the per-number limiter lives in `password-recovery.ts`.
  "/api/auth/password-recovery/request",
  "/api/auth/password-recovery/verify",
  "/api/platform/auth/mfa/challenge",
  "/api/platform/auth/mfa/verify",
  "/api/platform/auth/mfa/enrol",
  // Issue #984 — the companion's two pre-session credential exchanges: the
  // enrollment claim code and the ticket-issued online/offline token redeem.
  // Both guess a short secret without a session, like the pairing and MFA
  // exchanges above, so they share this per-IP bucket.
  "/api/support-companion/enrollment",
  "/api/support-companion/token-redeem",
  "/api/setup/bootstrap",
];

/**
 * The staff picker's roster read — one request per login-page load, on the
 * landing page of every business origin, so it is bucketed on its own terms
 * (ROSTER_IP_LIMIT) rather than sharing the credential budget.
 *
 * Exported for src/middleware.test.ts, which holds the separation honest: the
 * whole bug this fixes was the roster sitting inside AUTH_RATE_LIMITED_PATHS.
 */
export function isStaffRosterPath(pathname: string): boolean {
  return pathname === "/api/auth/pin-login/roster";
}

/**
 * Whether a path draws on the credential-exchange budget (AUTH_IP_LIMIT).
 *
 * Exported for src/middleware.test.ts, which pins the one thing that must not
 * regress: the staff picker's roster read is *not* in this bucket, because
 * sharing it let the login page's own loads starve the PIN that follows.
 */
export function isAuthRateLimitedPath(pathname: string): boolean {
  return AUTH_RATE_LIMITED_PATHS.includes(pathname);
}

/**
 * Issue #1115 §A.3 — the browser-enrollment pair (the app's start/poll and the
 * Cloud's reservation/poll). Prefix-matched on the setup side, exact on the
 * Cloud side: `/api/desktop-enroll/approve` is the owner's session-guarded
 * route and does not belong to this pre-session bucket.
 */
export function isDesktopEnrollPath(pathname: string): boolean {
  return (
    pathname === "/api/setup/enroll" ||
    pathname.startsWith("/api/setup/enroll/") ||
    pathname === "/api/desktop-enroll/start" ||
    pathname === "/api/desktop-enroll/poll"
  );
}

/**
 * Issue #1115 — the chunked desktop initial-sync protocol. Kept out of the
 * 20/min credential-exchange bucket because one pairing legitimately sends one
 * request per snapshot chunk; it has a dedicated high-volume bucket above, and
 * the route enforces the strict credential budget on its non-chunk actions.
 */
export function isInitialSyncPath(pathname: string): boolean {
  return pathname === "/api/pairing/initial-sync";
}

/** The unauthenticated Telegram delivery endpoint has its own high-volume IP bucket. */
export function isTelegramWebhookPath(pathname: string): boolean {
  return pathname === "/api/telegram/webhook";
}

/** The session-less, bearer-token server-to-server routes (see PUBLIC_PATHS below for why each is public). */
const SYNC_TOKEN_RATE_LIMITED_PATHS = [
  "/api/rollup/ingest",
  "/api/server-sync/push",
  "/api/server-sync/pull",
  "/api/server-sync/runtime-status",
  "/api/server-sync/update-check",
  "/api/server-sync/master",
  "/api/server-sync/digest",
  "/api/server-sync/site-profile",
  "/api/server-sync/order-number-lease",
  "/api/server-sync/desktop-login",
];

/**
 * The WordPress plugin channel shares that bucket, and shares it *by prefix*
 * rather than by an exact route list: it is a family of five endpoints one
 * caller cycles through on every scheduled run, and a compromised WordPress
 * install is exactly the runaway client the per-token bucket exists to
 * contain.
 */
function isPluginChannelPath(pathname: string): boolean {
  return (
    pathname === "/api/integrations/wordpress" ||
    pathname.startsWith("/api/integrations/wordpress/")
  );
}

/**
 * The MCP realm: the endpoint plus its OAuth flow and discovery documents.
 * Prefix-based for the same reason the plugin channel is — one caller cycles
 * through the whole family, and a compromised connector is exactly the runaway
 * client the per-credential bucket exists to contain.
 */
function isMcpPath(pathname: string): boolean {
  return (
    pathname === "/api/mcp" ||
    pathname.startsWith("/api/mcp/") ||
    // Issue #1126 — the platform realm's bearer endpoint shares the
    // per-credential bucket with its tenant sibling now that machine clients
    // can reach it (see PLATFORM_PUBLIC_PATHS above).
    pathname === "/api/platform/mcp" ||
    pathname.startsWith("/api/platform/mcp/") ||
    pathname.startsWith("/.well-known/oauth-") ||
    pathname.startsWith("/api/well-known/oauth-")
  );
}

/**
 * The backup-serving channel (migration 0132): the manifest poll and the one
 * large download that follows it. Prefix-bucketed like the plugin channel — one
 * peer cycles through both, and a peer stuck in a retry loop is exactly the
 * runaway this bucket exists to contain. A download is one request, so the sync
 * window bounds *attempts*, not bytes, which is the right unit here.
 *
 * Exported for src/middleware.test.ts, which asserts both halves: that the
 * channel is reachable without a session, and that the prefix does not swallow a
 * path that merely resembles it.
 */
export function isPeerBackupPath(pathname: string): boolean {
  return (
    pathname === "/api/peer/backup" || pathname.startsWith("/api/peer/backup/")
  );
}

/** ESH-147 — the public table-QR resolve path (prefix, so `/…/<token>` is covered). */
export function isTableQrResolvePath(pathname: string): boolean {
  return (
    pathname === "/api/public/table-qr" ||
    pathname.startsWith("/api/public/table-qr/")
  );
}

/** All public API routes share one per-key bucket; this must stay prefix-based, not an exact route list. */
function isPublicApiPath(pathname: string): boolean {
  return pathname === "/api/v1" || pathname.startsWith("/api/v1/");
}

/**
 * Routes this server calls on itself, which are never public.
 *
 * Reaching one still requires the internal secret; this only marks which paths
 * are *eligible* to present it, so a stray header on any other route changes
 * nothing.
 */
function isInternalRoutePath(pathname: string): boolean {
  return (
    pathname === "/api/internal/rate-limit" ||
    pathname.startsWith("/api/internal/")
  );
}

async function handleRateLimits(
  request: NextRequest,
  pathname: string,
  now: number,
): Promise<NextResponse | null> {
  if (AUTH_RATE_LIMITED_PATHS.includes(pathname)) {
    const result = await checkRateLimit(
      authIpLimits,
      `ip:${clientIp(request)}`,
      AUTH_IP_LIMIT,
      AUTH_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isTableQrResolvePath(pathname)) {
    const result = await checkRateLimit(
      tableQrLimits,
      `table-qr-ip:${clientIp(request)}`,
      TABLE_QR_IP_LIMIT,
      TABLE_QR_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (pathname.startsWith("/api/book/")) {
    const method = request.method === "GET" ? "read" : "write";
    const result = await checkRateLimit(appointmentIpLimits, `appointment:${method}:${clientIp(request)}`,
      method === "read" ? 90 : 12, 60_000, now);
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isDesktopEnrollPath(pathname)) {
    const result = await checkRateLimit(
      desktopEnrollIpLimits,
      `desktop-enroll-ip:${clientIp(request)}`,
      DESKTOP_ENROLL_IP_LIMIT,
      DESKTOP_ENROLL_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isTelegramWebhookPath(pathname)) {
    const result = await checkRateLimit(
      telegramWebhookIpLimits,
      `telegram-webhook-ip:${clientIp(request)}`,
      TELEGRAM_WEBHOOK_IP_LIMIT,
      TELEGRAM_WEBHOOK_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isInitialSyncPath(pathname)) {
    const result = await checkRateLimit(
      initialSyncIpLimits,
      `initial-sync-ip:${clientIp(request)}`,
      INITIAL_SYNC_IP_LIMIT,
      INITIAL_SYNC_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  // The staff picker's roster: its own bucket, its own map, so a floor full of
  // terminals reloading the login screen can spend this budget all day without
  // ever touching the one the PIN itself needs. See ROSTER_IP_LIMIT for why the
  // two were separated.
  //
  // The key is namespaced, not just the Map: the durable counter in Postgres is
  // a single row per key (`rate_limits`, upserted `ON CONFLICT (key)`), so two
  // buckets that both asked for `ip:{addr}` would increment the *same* row and
  // the stricter ceiling would win — the roster's reads would still spend the
  // PIN's budget on every deployment where the durable counter is reachable.
  if (isStaffRosterPath(pathname)) {
    const result = await checkRateLimit(
      rosterIpLimits,
      `roster-ip:${clientIp(request)}`,
      ROSTER_IP_LIMIT,
      ROSTER_IP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (
    SYNC_TOKEN_RATE_LIMITED_PATHS.includes(pathname) ||
    isPluginChannelPath(pathname) ||
    isPeerBackupPath(pathname)
  ) {
    const authHeader = request.headers.get("authorization");
    const key = authHeader
      ? `token:${hashKey(authHeader)}`
      : `ip:${clientIp(request)}`;
    const result = await checkRateLimit(
      syncTokenLimits,
      key,
      SYNC_TOKEN_LIMIT,
      SYNC_TOKEN_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isMcpPath(pathname)) {
    const authHeader = request.headers.get("authorization");
    const key = authHeader
      ? `mcp:${hashKey(authHeader)}`
      : `ip:${clientIp(request)}`;
    const result = await checkRateLimit(
      mcpLimits,
      key,
      MCP_LIMIT,
      MCP_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  if (isPublicApiPath(pathname)) {
    const authHeader = request.headers.get("authorization");
    const key = authHeader
      ? `api-key:${hashKey(authHeader)}`
      : `ip:${clientIp(request)}`;
    const result = await checkRateLimit(
      apiKeyLimits,
      key,
      API_KEY_LIMIT,
      API_KEY_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  return null;
}

/** The browser-facing origin, including scheme and port, must match exactly. */
function hasMatchingPlatformOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = requestHost(request.headers);
  if (!origin || !host) return false;
  const scheme = preferredProto(request.headers.get("x-forwarded-proto"), request.nextUrl.protocol);
  try {
    return origin === new URL(`${scheme}://${host}`).origin;
  } catch {
    return false;
  }
}

async function handlePlatformAdmin(
  request: NextRequest,
  pathname: string,
  host: ParsedHost | null,
  hostRoot: string,
  requestHeaders: Headers,
): Promise<NextResponse | null> {
  if (isPlatformRealmPath(pathname)) {
    // A Local or Hybrid site never gets here: `unsupportedOnThisRuntime`
    // answered 404 before the rate limits ran (issue #1003).

    // Phase 23: the console lives on admin.{root} and nowhere else. Serving it
    // from a tenant's origin would put the super-admin realm inside that
    // tenant's browser origin - the exact sharing this wave removes - so the
    // request is moved to the console's own host rather than answered here.
    if (host && host.kind !== "admin") {
      return redirectToLabel(
        request,
        ADMIN_HOST_LABEL,
        hostRoot,
        `${request.nextUrl.pathname}${request.nextUrl.search}`,
      );
    }

    // The platform realm returns before the tenant Origin checks. Protect
    // browser auth endpoints too, including login before any cookie exists.
    // MCP and its OAuth endpoints authenticate their own protocol requests;
    // desktop pairing redemption uses a one-time code, not a console cookie.
    const isMcpOauth = isPlatformMcpOauthPath(pathname);
    if (
      (pathname === "/api/platform" || pathname.startsWith("/api/platform/")) &&
      MUTATING_METHODS.has(request.method) &&
      pathname !== "/api/platform/mcp" &&
      !isMcpOauth &&
      pathname !== "/api/platform/pairing/redeem" &&
      !hasMatchingPlatformOrigin(request)
    ) {
      return NextResponse.json({ error: "bad_origin" }, { status: 403 });
    }

    if (PLATFORM_PUBLIC_PATHS.some((p) => pathname === p) || isMcpOauth) {
      return NextResponse.next({ request: { headers: requestHeaders } });
    }

    const platformToken = request.cookies.get(PLATFORM_SESSION_COOKIE)?.value;
    const platformSession = platformToken
      ? await verifyPlatformSession(platformToken)
      : null;
    if (!platformSession) {
      const login = new URL("/platform/login", request.url);
      // An OAuth client's authorization request lands on the consent page; a
      // signed-out admin must come back to exactly that request after signing
      // in, or the flow is abandoned and the client has to start over.
      if (request.method === "GET" && pathname === PLATFORM_MCP_CONSENT_PATH) {
        login.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
      }
      return NextResponse.redirect(login);
    }
    return NextResponse.next({ request: { headers: requestHeaders } });
  }
  return null;
}

/**
 * A redirect to another label under ROOT_DOMAIN, on the origin the *browser*
 * is using.
 *
 * Mutating `request.nextUrl` would keep that URL's port, which behind a
 * TLS-terminating proxy is the container's internal one — Traefik listens on
 * 443 and forwards to 3000, so `/platform` on a tenant host used to redirect
 * to `https://admin.example.com:3000/platform`, where nothing is listening.
 * The Host header is what the client actually asked for, so it is the source
 * of truth for both host and port.
 */
function redirectToLabel(
  request: NextRequest,
  label: string,
  hostRoot: string,
  pathAndQuery: string,
  status?: number,
): NextResponse {
  const hostHeader =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const proto = preferredProto(
    request.headers.get("x-forwarded-proto"),
    request.nextUrl.protocol,
  );
  const target = swapHostLabel(hostHeader, label, hostRoot);
  return NextResponse.redirect(`${proto}://${target}${pathAndQuery}`, status);
}

/**
 * Hand a request to the Node-runtime resolver, on this same host.
 *
 * Middleware can see that a host does not match the session but not *why* —
 * an alias left over from a rename looks identical to a wrong origin, and
 * telling them apart needs the database. /api/host/redirect can, and either
 * forwards to the canonical host or sends the visitor to this host's login.
 */
function toHostResolver(
  request: NextRequest,
  next: string,
  slug?: string,
): NextResponse {
  const url = new URL("/api/host/redirect", request.url);
  url.searchParams.set("next", next);
  if (slug) url.searchParams.set("slug", slug);
  return NextResponse.redirect(url);
}

async function handleTenantAuth(
  request: NextRequest,
  pathname: string,
  host: ParsedHost | null,
) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = token ? await verifySession(token) : null;

  if (!session) {
    if (pathname.startsWith("/api/")) {
      return {
        response: NextResponse.json({ error: "unauthorized" }, { status: 401 }),
      };
    }
    // On a business host the signed-out case has to go through the resolver
    // too, not straight to /login. A bookmark to an old host is *usually*
    // followed while signed out, and a login served from a renamed host can
    // never succeed — the session it mints names the current subdomain, which
    // this host no longer matches, so the visitor would be bounced right back.
    // The resolver forwards an alias and sends a canonical host to /login
    // itself, so a signed-out visit costs one extra hop and terminates.
    if (host?.kind === "business") {
      return {
        response: toHostResolver(
          request,
          `${request.nextUrl.pathname}${request.nextUrl.search}`,
        ),
      };
    }
    const loginUrl = new URL("/login", request.url);
    // Carry where they were going, so a deep link survives the sign-in. Phase 34
    // needs this concretely: an owner following Claude's "connect" button lands
    // on /mcp/consent, and losing that URL at the login page abandons an OAuth
    // flow they cannot restart from inside the app.
    if (!pathname.startsWith("/api/")) {
      loginUrl.searchParams.set(
        "next",
        `${request.nextUrl.pathname}${request.nextUrl.search}`,
      );
    }
    return { response: NextResponse.redirect(loginUrl) };
  }
  return { session };
}

/**
 * Phase 23 — the tenant isolation boundary, and the reason this wave exists.
 *
 * Before subdomain routing, every business was served from one origin and the
 * only thing separating them was a path prefix the app itself applied. One
 * `pos_session` cookie was valid for whichever business its JWT named, and all
 * tenants shared a cookie jar, a `localStorage`, a service worker, and a
 * CSP/CORS boundary. Origin is the browser's only real isolation primitive.
 *
 * Middleware runs on Edge and cannot query Postgres, so it cannot look up
 * which business a host belongs to. What it *can* do is compare the host's
 * label to the `businessSubdomain` claim minted into the session — and that is
 * enough, because the claim was written by a Node-runtime login that did have
 * the database. A mismatch means the session is not valid on this origin.
 *
 * It fails closed in every direction: an unknown host, a session with no
 * subdomain claim (minted before Phase 23), and a label that simply differs
 * all land on this host's login with the cookie cleared. Anything softer would
 * make the boundary advisory.
 */
function handleHostIsolation(
  request: NextRequest,
  pathname: string,
  host: ParsedHost,
  sessionSubdomain: string | undefined,
): NextResponse | null {
  // The console is its own realm on its own host, already handled upstream by
  // handlePlatformAdmin; the apex authenticates nothing. Neither carries a
  // tenant session, so there is nothing to compare here.
  if (host.kind === "admin" || host.kind === "apex") return null;

  if (host.kind === "business" && sessionSubdomain === host.label) return null;

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "wrong_origin" }, { status: 401 });
  }

  // A page request goes to the resolver rather than straight to /login,
  // because this host may be an alias from a rename — in which case the right
  // answer is "you're at the old address, here's the new one", not "log in
  // again at an address that serves nobody". The resolver sends a genuinely
  // wrong origin to /login itself.
  //
  // Clearing the cookie matters as much as the redirect: leaving it in place
  // would send the browser back into the same mismatch on every navigation,
  // and the value is useless on this origin by definition.
  const response = toHostResolver(
    request,
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  response.cookies.delete(SESSION_COOKIE);
  return response;
}

/**
 * The bookmark bridge for the retired path-prefix URLs.
 *
 * `/{slug}/dashboard/**` was the old address of every dashboard page. Nothing
 * in the app emits that form any more — the generator is gone, and a business
 * is addressed by its origin — but printed URLs and saved bookmarks still
 * carry it, so it 301s to the same path on the business's own host rather than
 * dead-ending. 301 rather than 302 because the move is permanent: the point is
 * for browsers and link-checkers to stop asking.
 */
function handleLegacyPathRedirect(
  request: NextRequest,
  pathname: string,
  hostRoot: string,
  sessionSlug: string | undefined,
  sessionSubdomain: string | undefined,
): NextResponse | null {
  // `/api/` first: `/api/dashboard/**` is a real route family and matches the
  // pattern below exactly (slug "api"), so without this every dashboard data
  // fetch would be redirected to the host resolver instead of being served.
  if (pathname.startsWith("/api/")) return null;

  const prefixed = pathname.match(/^\/([^/]+)\/dashboard(\/.*)?$/);
  if (!prefixed) return null;

  const [, slug, rest] = prefixed;
  const next = `/dashboard${rest ?? ""}${request.nextUrl.search}`;

  // The slug is NOT the host label. They agree for every business migration
  // 0066 backfilled, and diverge the moment an admin sets a real subdomain —
  // so reinterpreting the slug as a label sends `/acme-cafe/dashboard` to
  // `acme-cafe.example.com`, which serves nobody. A session that names this
  // very business already carries the translation; otherwise only the
  // database has it, so the Node-runtime resolver does the lookup.
  if (sessionSlug && sessionSubdomain && sessionSlug === slug) {
    return redirectToLabel(request, sessionSubdomain, hostRoot, next, 301);
  }
  return toHostResolver(request, next, slug);
}

async function handle(request: NextRequest, requestHeaders: Headers) {
  // ---- Legacy app URLs -----------------------------------------------------
  //
  // The apps are real route directories now (`src/app/(app)/…`), so the public
  // URLs need no rewrite at all: `/crm/segments` *is* the route Next resolves,
  // and the pathname the browser holds is the pathname the server rendered.
  // The earlier attempt mutated `request.nextUrl.pathname` to point back at
  // `/dashboard/<app>`, which desynchronised server rendering from the client
  // router and is exactly what made these URLs answer 404.
  //
  // What remains is one permanent redirect per old address, ahead of the
  // session check on purpose: an old bookmark should land on the canonical URL
  // whether or not the visitor is signed in, and the destination then does its
  // own authentication. The suffix is carried verbatim (so `/dashboard/crm`
  // becomes `/crm/overview` while `/dashboard/crm/segments` becomes
  // `/crm/segments`, never `/crm/segments/overview`), and so is the query
  // string. `src/lib/app-routes.ts` owns the table; `app-routes.test.ts` holds
  // the `/crm/overview/overview` regression.
  const legacyTarget = legacyRedirectTarget(
    request.nextUrl.pathname,
    request.nextUrl.search,
  );
  if (legacyTarget) {
    return NextResponse.redirect(new URL(legacyTarget, request.url), 308);
  }

  const { pathname } = request.nextUrl;
  const now = Date.now();
  maybeSweep(now);

  // ---- A request that is not one this app serves ---------------------------
  //
  // Ahead of the rate limits on purpose: a probe of a surface this app does not
  // have should cost nothing and should not spend the bucket of the IP it came
  // from, which may well be shared with a real customer behind the same NAT.
  if (
    isStrayServerActionCall(
      request.method,
      pathname,
      request.headers.get("next-action"),
    )
  ) {
    return NextResponse.json({ error: "invalid_action_id" }, { status: 400 });
  }

  // Issue #1003 — surfaces this runtime does not have, refused before the rate
  // limits for the same reason as the stray server action above. On a Local or
  // Hybrid site (the desktop included) the platform realm's sign-in endpoints
  // used to reach the credential limiter first: a probe of
  // /api/platform/auth/login spent the very `ip:` bucket the staff PIN login
  // draws on, so a few of them locked a till's real staff out, and once that
  // bucket was empty the route answered 429 — advertising a live login where
  // there is none. They are 404s with no cost now, whatever the probe rate.
  const unsupported = unsupportedOnThisRuntime(pathname);
  if (unsupported) return unsupported;

  const rateLimitResponse = await handleRateLimits(request, pathname, now);
  if (rateLimitResponse) return rateLimitResponse;

  // Read once per request. A deployment with a ROOT_DOMAIN is host-routed;
  // `SUBDOMAIN_ROUTING=off` is the escape hatch for one whose wildcard
  // certificate is not issuing yet (see subdomainRoutingEnabled).
  const roots = configuredRootDomains(process.env as HostEnv);
  const primaryRoot = primaryRootDomain(process.env as HostEnv);
  const hostRouting = hostRoutingEnabled();
  // The real `Host` header by default, never `x-forwarded-host`: this drives
  // the isolation decision, and a forwarded header is client-supplied unless a
  // proxy overwrote it. Traefik passes the original Host through untouched.
  // The forwarded headers are otherwise consulted only when *building* a
  // redirect, where the worst a spoofed value can do is change a port.
  //
  // `TRUST_FORWARDED_HOST=on` inverts that, for a managed platform whose edge
  // routes by hostname and hands the container an internal name instead — see
  // `trustForwardedHost` for what that costs and when it is the only option.
  const parsedHost = hostRouting
    ? parseHostAny(requestHost(request.headers), roots)
    : null;
  const host = parsedHost;
  // Redirects must stay on the root the browser is actually using. During a
  // migration app.eshobe.com and app.bizamiz.ir both serve the same deployment;
  // a hard-coded primary here would move old-domain users and drop their
  // host-scoped session.
  const hostRoot = parsedHost?.root || primaryRoot;

  // ---- A hostname nobody vouches for ----------------------------------------
  //
  // Under host routing the hostname IS the tenancy decision, and an "unknown"
  // host — anything not under ROOT_DOMAIN, like a stale `admin.eshobe.com`
  // record left over from an earlier zone — serves no tenant and no console.
  // Fail closed: no login page, no console redirect (the old behaviour
  // forwarded /platform on ANY hostname to admin.{root}, which made a stray
  // DNS record read as a working entrance to the super-admin panel), no API.
  // What stays open is deliberately tiny: `/` itself, which renders the
  // operator-facing explanation page, the liveness probe (which a hosting
  // platform may aim at whatever hostname it pleases), and the host
  // diagnostics that exist precisely to debug this case.
  if (host && host.kind === "unknown") {
    if (!unknownHostAllowedPath(pathname)) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      return new NextResponse("Not Found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  }

  // ---- Super-admin realm ---------------------------------------------------
  const platformResponse = await handlePlatformAdmin(
    request,
    pathname,
    host,
    hostRoot,
    requestHeaders,
  );
  if (platformResponse) return platformResponse;

  // ---- Tenant realm --------------------------------------------------------
  if (hostRouting) {
    // Neither the apex nor the console host serves a tenant, so a tenant login
    // there could only mint a cookie valid on an origin that will never use
    // it. Each is sent to the sign-in its own host does have: the apex's
    // "which business?" directory, and the console's own login page.
    if (pathname === "/login") {
      if (host?.kind === "apex")
        return NextResponse.redirect(new URL("/", request.url));
      if (host?.kind === "admin") {
        return NextResponse.redirect(new URL("/platform/login", request.url));
      }
    }

    // The owner/manager door has the same two non-answers: on the apex there
    // is no tenant whose admin could sign in (the directory at `/` is that
    // host's only credential exchange), and on the console host the realm's
    // own login is the one that mints a usable cookie.
    if (pathname === "/admin") {
      if (host?.kind === "apex")
        return NextResponse.redirect(new URL("/", request.url));
      if (host?.kind === "admin") {
        return NextResponse.redirect(new URL("/platform/login", request.url));
      }
    }

    // Ahead of the session check on purpose: an old bookmark should land on
    // the right host whether or not the visitor is signed in here, and the
    // destination host does its own authentication. The session is read (not
    // required) only because it carries the slug→subdomain translation the
    // Edge runtime cannot look up.
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const claims = token ? await verifySession(token) : null;
    const legacyRedirect = handleLegacyPathRedirect(
      request,
      pathname,
      hostRoot,
      claims?.businessSlug,
      claims?.businessSubdomain,
    );
    if (legacyRedirect) return legacyRedirect;
  } else {
    // No root domain — a desktop or single-café install, where there is no
    // other host to send anyone to. An old prefixed bookmark just loses its
    // prefix: without this it would 404, since nothing routes `/{slug}/…` any
    // more.
    const prefixed = pathname.startsWith("/api/")
      ? null
      : pathname.match(/^\/[^/]+(\/dashboard(?:\/.*)?)$/);
    if (prefixed) {
      const url = request.nextUrl.clone();
      url.pathname = prefixed[1];
      return NextResponse.redirect(url, 301);
    }
  }

  // Issue #885 — login CSRF. Runs *before* the public early-return below,
  // because every path it covers is public by definition.
  if (
    process.env.ORIGIN_CHECK !== "0" &&
    process.env.ORIGIN_CHECK !== "off" &&
    MUTATING_METHODS.has(request.method) &&
    isBrowserLoginMutationPath(pathname)
  ) {
    const origin = request.headers.get("origin");
    if (origin) {
      let mismatched = true;
      try {
        mismatched = new URL(origin).host !== requestHost(request.headers);
      } catch {
        mismatched = true;
      }
      if (mismatched) {
        return NextResponse.json({ error: "bad_origin" }, { status: 403 });
      }
    }
  }

  // Issue #1003 — `/` is a redirect for every host but the apex and an unknown
  // one, and it must be a real one. Rendered by src/app/page.tsx, the redirect
  // was thrown after the root loading boundary had started streaming, so `/`
  // answered 200 with a meta refresh. The route this rewrites to makes the
  // same decision (`resolveRootLanding`) and answers 307; the browser's
  // address bar never shows the rewrite.
  if (rewritesToRootLanding(request.method, pathname, host)) {
    const landing = request.nextUrl.clone();
    landing.pathname = ROOT_LANDING_PATH;
    landing.search = "";
    return NextResponse.rewrite(landing, { request: { headers: requestHeaders } });
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Phase 24 Wave 5 — this server calling itself.
  //
  // `checkRateLimit` above runs in the Edge runtime and cannot reach Postgres,
  // so it asks the Node-runtime route for the durable counter over HTTP. That
  // fetch re-enters middleware, where it has no session cookie — it is made
  // *for* requests that have none — so the tenant guard below would answer 401
  // and the counter would never be written. The limiter then falls back to the
  // per-process Map on every single request, silently restoring exactly the
  // reset-on-restart, per-replica behaviour Wave 5 exists to remove.
  //
  // Listing the path in PUBLIC_PATHS would fix the 401 by making it genuinely
  // public, which is the opposite of what it needs. Instead the request is let
  // through only when it carries the internal secret, which the route then
  // verifies again itself — middleware decides "this is our own call", the
  // route decides whether to trust it.
  if (pathname === "/api/internal/billing/usage/v1/batch") {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (
    isInternalRoutePath(pathname) &&
    (await isInternalCall(request.headers))
  ) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const authResult = await handleTenantAuth(request, pathname, host);
  if ("response" in authResult) return authResult.response;
  const session = authResult.session;

  if (host) {
    // ---- Origin is the tenant boundary -------------------------------------
    //
    // The only tenancy the URL carries. A business used to be named by a
    // `/{slug}/` path prefix that middleware rewrote away; that scheme is gone
    // (see handleLegacyPathRedirect for what became of its URLs), so an install
    // with no ROOT_DOMAIN — the desktop app, a single-café laptop — simply
    // serves `/dashboard` with no host check to make.
    const isolationResponse = handleHostIsolation(
      request,
      pathname,
      host,
      session.businessSubdomain,
    );
    if (isolationResponse) return isolationResponse;
  }

  // Phase 17 — every authenticated tenant API request counts against its own
  if (pathname.startsWith("/api/")) {
    const result = await checkRateLimit(
      businessLimits,
      `biz:${session.businessId}`,
      BUSINESS_API_LIMIT,
      BUSINESS_API_WINDOW_MS,
      now,
    );
    if (!result.allowed) return rateLimited(result.retryAfterMs);
  }

  // Phase 24 — Origin check on cookie-authenticated mutations
  const originCheckEnabled =
    process.env.ORIGIN_CHECK !== "0" && process.env.ORIGIN_CHECK !== "off";
  if (
    originCheckEnabled &&
    MUTATING_METHODS.has(request.method) &&
    pathname.startsWith("/api/")
  ) {
    const origin = request.headers.get("origin");
    if (!origin) {
      return NextResponse.json({ error: "bad_origin" }, { status: 403 });
    }
    try {
      const originUrl = new URL(origin);
      const host = requestHost(request.headers);
      if (originUrl.host !== host) {
        return NextResponse.json({ error: "bad_origin" }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ error: "bad_origin" }, { status: 403 });
    }
  }

  // Phase 15 — read-only impersonation. The same decision `withTenantScope`
  // makes, so the two layers cannot disagree — in particular both let the
  // session's own end request through.
  if (
    session.imp &&
    pathname.startsWith("/api/") &&
    MUTATING_METHODS.has(request.method) &&
    !supportMutationAllowed(session, request.method, pathname)
  ) {
    return NextResponse.json(
      {
        error:
          session.imp.mode === "read_only"
            ? "impersonation_read_only"
            : "support_capability_denied",
      },
      { status: 403 },
    );
  }

  return NextResponse.next({ request: { headers: requestHeaders } });
}

async function isTelegramSessionDocument(request: NextRequest): Promise<boolean> {
  const pathname = request.nextUrl.pathname;
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    pathname.startsWith("/api/") ||
    isTelegramMiniAppPath(pathname)
  ) {
    return false;
  }
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  const session = await verifySession(token);
  return Boolean(
    session?.telegramIdentityLinkId &&
    typeof session.telegramIdentityGeneration === "number" &&
    Number.isInteger(session.telegramIdentityGeneration),
  );
}

export async function middleware(request: NextRequest) {
  const nonce = generateNonce();
  const isHttps =
    preferredProto(
      request.headers.get("x-forwarded-proto"),
      request.nextUrl.protocol,
    ) === "https";

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Issue #1239 — the first-run guard in the workspace shell needs the path
  // to decide whether an unfinished business may be here. Server components
  // cannot read the URL otherwise, and the alternative (a per-page guard
  // copied into every app) is exactly the drift the guard exists to prevent.
  // Overwritten, never trusted from the caller.
  //
  // Guarded by a try/catch because `Headers` refuses a non-Latin-1 value: a
  // route segment this runtime hands back decoded would otherwise throw here
  // and fail the whole request. An unset header only makes the first-run guard
  // fail open (its documented behaviour), never a broken page.
  try {
    requestHeaders.set("x-pathname", request.nextUrl.pathname);
  } catch {
    requestHeaders.delete("x-pathname");
  }

  const mode = cspMode();
  const telegramMiniAppDocument =
    isTelegramMiniAppPath(request.nextUrl.pathname) || await isTelegramSessionDocument(request);
  const cspStr = contentSecurityPolicy(nonce, {
    https: isHttps,
    reportOnly: mode === "report-only",
    telegramMiniApp: telegramMiniAppDocument,
    // The origin's own WebSocket (`useRealtime`) is the only one connect-src
    // allows; this is the host the browser addressed, under the same trust
    // rule the tenancy decision uses.
    host: requestHost(request.headers),
  });

  // Set CSP on the incoming request so Next.js reads it for script nonces
  // (Next 15 reads it from the incoming request)
  requestHeaders.set("content-security-policy", cspStr);

  const response =
    (await handle(request, requestHeaders)) ??
    NextResponse.next({ request: { headers: requestHeaders } });

  const headersObj = staticSecurityHeaders({
    https: isHttps,
    telegramMiniApp: telegramMiniAppDocument,
  });
  for (const [key, val] of Object.entries(headersObj)) {
    response.headers.set(key, val);
  }

  if (mode === "enforce") {
    response.headers.set("Content-Security-Policy", cspStr);
  } else if (mode === "report-only") {
    response.headers.set("Content-Security-Policy-Report-Only", cspStr);
  }
  // Names the group the policy's `report-to` refers to (issue #1003). Only
  // where `report-to` is emitted at all: the Reporting API delivers to
  // potentially trustworthy endpoints only, so on a plain-HTTP origin the
  // policy relies on `report-uri` alone.
  if (mode !== "off" && isHttps) {
    response.headers.set("Reporting-Endpoints", cspReportingEndpoints());
  }

  // Telegram Web embeds the Mini App in a cross-site frame. Enforce this one
  // narrow framing boundary even when the deployment's broader CSP is still
  // report-only/off; otherwise removing X-Frame-Options would permit arbitrary
  // sites to frame a signed-in Telegram session.
  if (telegramMiniAppDocument && mode !== "enforce") {
    response.headers.set("Content-Security-Policy", telegramFrameAncestorsDirective());
  }

  return response;
}

export const config = {
  // Everything except Next internals and static assets.
  //
  // The three PWA files are excluded by name, and that exclusion is what makes
  // the app installable on Android at all. A browser fetches a web app manifest
  // with credentials *omitted* (unless the link tag says
  // `crossorigin="use-credentials"` — it does not), so the request arrives with
  // no session cookie: middleware saw an unauthenticated page request and
  // redirected it to the host resolver, Chrome got HTML where it wanted JSON,
  // and with no readable manifest "Install app" silently degrades to a
  // home-screen *shortcut* — which opens in a Chrome tab with the address bar,
  // exactly the "it's just Chrome" symptom. iOS was unaffected only because
  // Safari ignores the manifest and installs from the `apple-mobile-web-app-*`
  // meta tags instead. `sw.js` and `offline.html` are here for the same reason
  // in a milder form: registration fired from the login page (no session yet)
  // was fetching a redirect, and an offline fallback that needs a live session
  // to be *read* is not a fallback. None of the three carries tenant data.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|offline.html|.*\\.(?:woff2|png|svg|ico)).*)",
  ],
};
