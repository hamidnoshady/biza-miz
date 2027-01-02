import { describe, expect, it } from "vitest";
import {
  isAuthRateLimitedPath,
  isDesktopEnrollPath,
  isInitialSyncPath,
  isBrowserLoginMutationPath,
  isCentralExecutionPath,
  isPeerBackupPath,
  isPublicPath,
  isStaffRosterPath,
  isTableQrResolvePath,
  isStrayServerActionCall,
  isTelegramWebhookPath,
  isTelegramMiniAppPath,
  unknownHostAllowedPath,
} from "./middleware";

describe("isTelegramMiniAppPath", () => {
  it("identifies only the first-party Telegram Mini App document", () => {
    expect(isTelegramMiniAppPath("/telegram")).toBe(true);
    expect(isTelegramMiniAppPath("/telegram/")).toBe(true);
    expect(isTelegramMiniAppPath("/telegram/session")).toBe(false);
    expect(isTelegramMiniAppPath("/api/telegram/session")).toBe(false);
  });
});

describe("isCentralExecutionPath", () => {
  it("keeps Telegram entry points on the Cloud central runtime", () => {
    expect(isCentralExecutionPath("/telegram")).toBe(true);
    expect(isCentralExecutionPath("/api/telegram/session")).toBe(true);
    expect(isCentralExecutionPath("/api/telegram/webhook")).toBe(true);
    expect(isCentralExecutionPath("/api/telegram-sibling")).toBe(false);
  });
});

describe("isPublicPath", () => {
  it("lets the root path through so it can choose between login and the wizard", () => {
    // The regression this guards: `/` used to be gated here, so an
    // unauthenticated visitor was redirected to /login before src/app/page.tsx
    // could ask whether the install has any users. A fresh desktop install
    // opens exactly `/`, so the first-run wizard was unreachable.
    expect(isPublicPath("/")).toBe(true);
  });

  it("keeps the first-run wizard and its state endpoint session-less", () => {
    expect(isPublicPath("/welcome")).toBe(true);
    expect(isPublicPath("/api/setup/state")).toBe(true);
    expect(isPublicPath("/api/setup/pair")).toBe(true);
  });

  it("opens the pre-session enrollment halves and leaves the owner's approval gated", () => {
    // Issue #1115 §A.3: an unpaired Windows install calls these two
    // server-to-server with a device secret and no session cookie at all.
    expect(isPublicPath("/api/desktop-enroll/start")).toBe(true);
    expect(isPublicPath("/api/desktop-enroll/poll")).toBe(true);
    // The browser approval and the page around it belong to a signed-in owner.
    expect(isPublicPath("/api/desktop-enroll/approve")).toBe(false);
    expect(isPublicPath("/desktop-enroll")).toBe(false);
  });

  it("lets bearer-authenticated credential hand-offs reach their machine guard", () => {
    expect(isPublicPath("/api/server-sync/credential-rotation")).toBe(true);
    expect(isPublicPath("/api/server-sync/credential-rotation/ack")).toBe(true);
  });

  it("lets a paired desktop's runtime report reach the route's own bearer check", () => {
    expect(isPublicPath("/api/server-sync/runtime-status")).toBe(true);
    expect(isPublicPath("/api/server-sync/update-check")).toBe(true);
    // The desktop's IAM reconciliation gates every sync tick; a 401 here
    // stopped all Hybrid sync (the card sat on «در حال اتصال»).
    for (const path of ["snapshot", "events", "status", "commands", "detach"]) {
      expect(isPublicPath(`/api/iam/${path}`)).toBe(true);
    }
    expect(isPublicPath("/api/iam")).toBe(false);
    // The owner's config screen stays session-gated.
    expect(isPublicPath("/api/server-sync/config")).toBe(false);
  });

  it("lets only the Telegram Mini App and webhook entry points through signed out", () => {
    expect(isPublicPath("/telegram")).toBe(true);
    expect(isPublicPath("/telegram/")).toBe(true);
    expect(isPublicPath("/telegram/home")).toBe(false);
    expect(isPublicPath("/api/telegram/session")).toBe(true);
    expect(isPublicPath("/api/telegram/webhook")).toBe(true);
    expect(isPublicPath("/api/telegram/unlisted")).toBe(false);
  });

  it("lets token-only contract PDF verification through without exposing private signer data", () => {
    expect(isPublicPath("/verify/contract/opaque-token")).toBe(true);
    expect(isPublicPath("/verify/contract/opaque-token/extra")).toBe(true);
    expect(isPublicPath("/verify/contracts/opaque-token")).toBe(false);
  });

  it("keeps the tenant admin door (/admin) session-less like /login", () => {
    // The login split moved the owner/manager password form to this
    // subdirectory of the business's own origin. It mints no session before
    // it is reached, so it cannot require one — same reasoning as /login.
    expect(isPublicPath("/admin")).toBe(true);
    // ...but the subtree rule must not open a path that only shares the text.
    expect(isPublicPath("/administrator")).toBe(false);
    expect(isPublicPath("/admindash")).toBe(false);
  });

  it("lets the signed-out phone-OTP door through (issue #885 L01)", () => {
    // The regression this guards. Both endpoints were listed in
    // AUTH_RATE_LIMITED_PATHS — so the platform already classified them as
    // login traffic — but not here, which meant handleTenantAuth answered 401
    // before the route handler ran. The visible «ورود با شمارهٔ موبایل» path
    // therefore could not begin while signed out, and the form surfaced the
    // 401 as «مهلت این مرحله تمام شده است» for a number that had simply never
    // been valid. `api-guards.test.ts` had already documented both as
    // necessarily-public credential exchanges; this list had not caught up.
    expect(isPublicPath("/api/auth/phone-otp/request")).toBe(true);
    expect(isPublicPath("/api/auth/phone-otp/verify")).toBe(true);
  });

  it("lets the verified-person onboarding continuation through without a tenant session", () => {
    // ESH-202 / #1387. The person has an identity and no business, so there is
    // no tenant session to require; the handler re-validates the encrypted
    // continuation against the database. The prefix also covers every step API.
    expect(isPublicPath("/onboarding")).toBe(true);
    expect(isPublicPath("/api/onboarding")).toBe(true);
    // A prefix-shaped decoy is not a second entrance.
    expect(isPublicPath("/api/onboardingx")).toBe(false);
    // The mutations are browser-driven, so the Origin check still applies.
    expect(isBrowserLoginMutationPath("/api/onboarding")).toBe(true);
  });

  it("lets an email proof be opened and redeemed without a session", () => {
    expect(isPublicPath("/verify/email/opaque-token")).toBe(true);
    expect(isPublicPath("/api/auth/email/verify")).toBe(true);
    expect(isBrowserLoginMutationPath("/api/auth/email/verify")).toBe(true);
    expect(isPublicPath("/api/auth/email/verifyx")).toBe(false);
  });

  it("lets a phone-first staff invitation be opened and redeemed without a session", () => {
    // Issue #1581 — the invitee has no session in the inviting business yet.
    // The page, the preview read and the OTP/enrollment mutations are public,
    // while the mutation paths keep the browser Origin check and per-IP
    // credential bucket.
    expect(isPublicPath("/staff-invite/sinv_abc")).toBe(true);
    expect(isPublicPath("/api/auth/staff-invite")).toBe(true);
    expect(isPublicPath("/api/auth/staff-invite/request-otp")).toBe(true);
    expect(isPublicPath("/api/auth/staff-invite/verify")).toBe(true);
    expect(isPublicPath("/api/auth/staff-invite/complete")).toBe(true);
    expect(isPublicPath("/api/auth/staff-invite-decoy")).toBe(false);
    expect(isBrowserLoginMutationPath("/api/auth/staff-invite/request-otp")).toBe(true);
    expect(isBrowserLoginMutationPath("/api/auth/staff-invite/verify")).toBe(true);
    expect(isBrowserLoginMutationPath("/api/auth/staff-invite/complete")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/staff-invite/request-otp")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/staff-invite/verify")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/staff-invite/complete")).toBe(true);
  });

  it("keeps the authenticated phone self-service gated, and the sibling routes too", () => {
    // Opening the login door must not open the account-settings one. These
    // act on a signed-in member's own number and have a session to require.
    expect(isPublicPath("/api/auth/phone/self")).toBe(false);
    expect(isPublicPath("/api/auth/phone")).toBe(false);
    // Nor anything that merely shares the prefix.
    expect(isPublicPath("/api/auth/phone-otp-decoy")).toBe(false);
    expect(isPublicPath("/api/auth/phone-otp")).toBe(false);
  });

  it("opens only the sign-out retry, never the sign-out itself (#854 follow-up)", () => {
    // The retry finishes a sign-out whose first answer already cleared the
    // cookie, so it necessarily arrives with no session; its credential is the
    // httpOnly ticket that answer set.
    expect(isPublicPath("/api/auth/logout/retry")).toBe(true);
    // The sign-out itself keeps the session gate (and the authenticated Origin
    // check and the support-session rules that come with it).
    expect(isPublicPath("/api/auth/logout")).toBe(false);
    expect(isPublicPath("/api/auth/logout-retry")).toBe(false);
    // A cross-site POST to the retry is still refused by the Origin rule.
    expect(isBrowserLoginMutationPath("/api/auth/logout/retry")).toBe(true);
  });

  it("serves the login capability probe without a session (issue #885 L04)", () => {
    // The chooser asks what this install can do before it offers offline
    // access, and no session exists when the chooser renders.
    expect(isPublicPath("/api/auth/login-capabilities")).toBe(true);
    expect(isPublicPath("/api/auth/login-capabilities-decoy")).toBe(false);
  });

  it("names the pre-session browser login mutations the Origin check covers", () => {
    // These reach the browser login CSRF check because they return before the
    // authenticated one, which only runs on requests that passed the session
    // gate.
    for (const path of [
      "/api/auth/login",
      "/api/telegram/session",
      "/api/auth/pin-login",
      "/api/auth/phone-otp/request",
      "/api/auth/phone-otp/verify",
      "/api/auth/mfa/verify",
      "/api/auth/directory",
    ]) {
      expect(isBrowserLoginMutationPath(path)).toBe(true);
    }
  });

  it("leaves the deliberately cross-origin and bearer-authenticated paths out of it", () => {
    // A desktop app talks to the cloud origin by design, and the machine
    // families authenticate with a bearer credential rather than a cookie — an
    // Origin check on either would only reject legitimate callers.
    expect(isBrowserLoginMutationPath("/api/auth/desktop-session")).toBe(false);
    expect(isBrowserLoginMutationPath("/api/auth/cloud-login/callback")).toBe(false);
    expect(isBrowserLoginMutationPath("/api/server-sync/push")).toBe(false);
    expect(isBrowserLoginMutationPath("/api/iam/snapshot")).toBe(false);
    expect(isBrowserLoginMutationPath("/api/v1/orders")).toBe(false);
    // The capability probe is a GET, so it is not a mutation at all.
    expect(isBrowserLoginMutationPath("/api/auth/login-capabilities")).toBe(false);
  });

  it("still gates everything that is not declared public", () => {
    expect(isPublicPath("/dashboard")).toBe(false);
    expect(isPublicPath("/dashboard/backup")).toBe(false);
    expect(isPublicPath("/api/orders")).toBe(false);
    expect(isPublicPath("/setup")).toBe(false);
  });

  it("matches a public path's subtree but not a path that merely shares its prefix", () => {
    expect(isPublicPath("/api/v1/orders")).toBe(true);
    expect(isPublicPath("/logindecoy")).toBe(false);
  });

  it("serves the Windows connector payload without a session", () => {
    // The installer's PowerShell download carries no session cookie by
    // definition. When this path was gated, host-routed deployments answered
    // the download with a redirect into the login page — and the installer
    // saved that HTML as the connector script. This is the regression guard.
    expect(isPublicPath("/windows")).toBe(true);
    expect(isPublicPath("/windows/cafe-pos-print-connector.ps1")).toBe(true);
    expect(isPublicPath("/windowshade")).toBe(false);
  });

  it("gates the apps' new top-level URLs exactly like the dashboard's", () => {
    // The apps left `/dashboard/<app>` for prefixes of their own. They are
    // still the same signed-in surfaces, and nothing about giving an app a
    // shorter address may make it readable without a session — the whole
    // point of `PUBLIC_PATHS` being a list rather than a prefix rule.
    for (const pathname of [
      "/accounting",
      "/accounting/overview",
      "/accounting/ledger",
      "/accounting/expenses",
      "/accounting/pos",
      "/accounting/inventory",
      "/accounting/products",
      "/accounting/products/new",
      "/accounting/cosmetics",
      "/accounting/reports",
      "/accounting/floor",
      "/accounting/kitchen",
      "/accounting/reservations",
      "/accounting/delivery",
      "/accounting/settings",
      "/crm/persons/42",
      "/growth/campaigns",
      "/websites/cms/pages",
      "/websites/wp/orders",
      "/workspace",
      "/workspace/projects",
      "/workspace/contracts",
      "/settings",
      "/settings/team",
      "/settings/billing",
      "/settings/subscription",
      "/settings/connections",
    ]) {
      expect(isPublicPath(pathname), `${pathname} must require a session`).toBe(
        false,
      );
    }
  });
});

describe("unknown hosts — fail closed", () => {
  it("still serves only the explanation page, the liveness probe and host diagnostics", () => {
    // A hostname not under ROOT_DOMAIN (a stale DNS record from an earlier
    // zone, say) must not read as a working entrance to anything: no login
    // page, no console redirect, no tenant API. The allowlist is exactly the
    // paths that explain or probe, never anything that authenticates.
    expect(unknownHostAllowedPath("/")).toBe(true);
    expect(unknownHostAllowedPath("/api/health")).toBe(true);
    expect(unknownHostAllowedPath("/api/host")).toBe(true);
    expect(unknownHostAllowedPath("/api/host/resolve")).toBe(true);
    expect(unknownHostAllowedPath("/api/host/redirect")).toBe(true);
  });

  it("still answers the rate limiter's own loopback call, which has no hostname to vouch for", () => {
    // The regression this guards: middleware asks the Node runtime for the
    // durable counter at http://127.0.0.1:{PORT}/api/internal/rate-limit, and
    // `127.0.0.1` is never under ROOT_DOMAIN — so failing closed 404'd the call
    // on every host-routed deployment and silently dropped every bucket back to
    // the per-process Map (reset on restart, not shared across replicas). The
    // path serves no tenant and no console and authenticates with the internal
    // secret, so it opens no entrance by being reachable.
    expect(unknownHostAllowedPath("/api/internal/rate-limit")).toBe(true);
    // ...but nothing else under /api/internal/ comes along for the ride.
    expect(unknownHostAllowedPath("/api/internal/")).toBe(false);
    expect(unknownHostAllowedPath("/api/internal/anything-else")).toBe(false);
    // and it is still not a *public* path — the secret remains the only way in.
    expect(isPublicPath("/api/internal/rate-limit")).toBe(false);
  });

  it("closes everything else — including the old console funnel", () => {
    expect(unknownHostAllowedPath("/login")).toBe(false);
    expect(unknownHostAllowedPath("/admin")).toBe(false);
    expect(unknownHostAllowedPath("/dashboard")).toBe(false);
    // The regression this guards: /platform on an unknown host used to be
    // forwarded to admin.{root}, which let any stray hostname act as an
    // entrance to the super-admin panel.
    expect(unknownHostAllowedPath("/platform")).toBe(false);
    expect(unknownHostAllowedPath("/platform/login")).toBe(false);
    expect(unknownHostAllowedPath("/api/auth/login")).toBe(false);
    expect(unknownHostAllowedPath("/api/hostile")).toBe(false);
  });
});

describe("public paths — Phase 23 host resolution", () => {
  it("keeps both host-resolution routes session-less", () => {
    // They exist precisely for callers whose session is absent or belongs to
    // another origin, so requiring one would make them unreachable exactly
    // when they are needed.
    expect(isPublicPath("/api/host/resolve")).toBe(true);
    expect(isPublicPath("/api/host/redirect")).toBe(true);
  });

  it("does not open anything else that merely starts with the same text", () => {
    expect(isPublicPath("/api/hostile")).toBe(false);
  });
});

describe("the backup-serving channel — migration 0132", () => {
  it("leaves the two peer endpoints session-less, because the caller is another server", () => {
    // A machine being migrated onto this one has no cookie to present; it has a
    // bearer token from the super-admin console, which the handlers verify. The
    // public entry is what makes the route reachable at all — an operator who
    // forgot it gets a redirect to /login in response to a POST, which reads as
    // a broken token rather than a missing rule.
    expect(isPublicPath("/api/peer/backup/manifest")).toBe(true);
    expect(isPublicPath("/api/peer/backup/download")).toBe(true);
  });

  it("does not open a path that only shares the prefix", () => {
    expect(isPublicPath("/api/peer/backupfoo")).toBe(false);
    expect(isPublicPath("/api/peer")).toBe(false);
    expect(isPublicPath("/api/peer/other/route")).toBe(false);
  });

  it("rate-limits the whole channel per token, so a retrying peer cannot hammer it", () => {
    // The download is one request and the manifest is polled, so bucketing by
    // prefix bounds *attempts* — which is what a runaway migration produces.
    expect(isPeerBackupPath("/api/peer/backup/manifest")).toBe(true);
    expect(isPeerBackupPath("/api/peer/backup/download")).toBe(true);
    expect(isPeerBackupPath("/api/peer/backupfoo")).toBe(false);
    expect(isPeerBackupPath("/api/peer/backup")).toBe(true);
    // and nothing unrelated joins the bucket
    expect(isPeerBackupPath("/api/server-sync/pull")).toBe(false);
    expect(isPeerBackupPath("/api/auth/login")).toBe(false);
  });
});

describe("the desktop release pipeline channel", () => {
  it("lets the signed-manifest POST reach its own bearer check", () => {
    // The pipeline has no tenant session; the bearer token is the whole
    // credential and the route verifies it. Before this entry, middleware
    // answered 401 first, so a correct token still failed registration.
    expect(isPublicPath("/api/desktop-releases/promote")).toBe(true);
  });

  it("does not open anything else under the release prefix", () => {
    expect(isPublicPath("/api/desktop-releases")).toBe(false);
    expect(isPublicPath("/api/desktop-releases/promotex")).toBe(false);
    expect(isPublicPath("/api/desktop-releases/other")).toBe(false);
  });
});

describe("the staff picker's roster read — bucketed apart from the credentials", () => {
  it("does not draw on the credential-exchange budget", () => {
    // The regression this guards. Since the login split the roster read fires on
    // *every* visit to a business's origin: src/app/page.tsx sends a signed-out
    // visitor to /login, and the picker is that page's only content. Sharing the
    // 20/min per-IP login bucket meant a few tills behind one café address — one
    // public IP, and behind no proxy at all they share the key `ip:unknown` —
    // spent it on page loads alone, after which POST /api/auth/pin-login answered
    // 429 too and nobody could sign in until the window turned over. The screen
    // said «دریافت فهرست کارکنان ممکن نشد» over a business that had staff.
    expect(isStaffRosterPath("/api/auth/pin-login/roster")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/pin-login/roster")).toBe(false);
  });

  it("gives the desktop initial-sync chunk protocol its own high-volume bucket, not the 20/min credential bucket", () => {
    expect(isPublicPath("/api/pairing/initial-sync")).toBe(true);
    expect(isCentralExecutionPath("/api/pairing/initial-sync")).toBe(true);
    // One pairing sends one chunk request per chunk; >20 chunks must not 429
    // on the login/credential-exchange budget. The route keeps the strict
    // 20/min credential budget for non-chunk actions.
    expect(isInitialSyncPath("/api/pairing/initial-sync")).toBe(true);
    expect(isAuthRateLimitedPath("/api/pairing/initial-sync")).toBe(false);
    expect(isInitialSyncPath("/api/pairing/initial-syncx")).toBe(false);
    expect(isPublicPath("/api/pairing/initial-syncx")).toBe(false);
  });

  it("still rate-limits the credential exchanges it precedes", () => {
    // Brute-forcing the PIN itself stays bounded here, and again by the
    // per-employee lockout in employee-service.ts.
    expect(isAuthRateLimitedPath("/api/auth/pin-login")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/login")).toBe(true);
    expect(isAuthRateLimitedPath("/api/telegram/session")).toBe(true);
    expect(isAuthRateLimitedPath("/api/auth/webauthn/login/verify")).toBe(true);
    // Issue #843 — the login screen's «همگام‌سازی دوباره»: session-less by
    // necessity (nobody can sign in while the credentials it fetches are
    // missing) and it makes the site call the cloud, so it belongs in this
    // bucket and *not* in the roster's read budget.
    expect(isAuthRateLimitedPath("/api/auth/pin-login/roster/sync")).toBe(true);
    expect(isStaffRosterPath("/api/auth/pin-login/roster/sync")).toBe(false);
    // ...and the roster is not smuggled in as a near-miss of either name.
    expect(isStaffRosterPath("/api/auth/pin-login")).toBe(false);
    expect(isStaffRosterPath("/api/auth/pin-login/rosters")).toBe(false);
  });
});

describe("browser-enrollment poll budget (issue #1115 §A.3)", () => {
  it("uses its own bucket instead of the credential-exchange one", () => {
    // The Windows app polls its reservation every 2.5 s (24/min) while the
    // owner is in the browser; AUTH_IP_LIMIT is 20/min. Sharing it would have
    // made the app lock its own enrollment out after fifty seconds and then
    // spend the sign-in budget that follows it.
    expect(isDesktopEnrollPath("/api/setup/enroll")).toBe(true);
    expect(isDesktopEnrollPath("/api/setup/enroll/poll")).toBe(true);
    expect(isDesktopEnrollPath("/api/desktop-enroll/start")).toBe(true);
    expect(isDesktopEnrollPath("/api/desktop-enroll/poll")).toBe(true);
    expect(isAuthRateLimitedPath("/api/desktop-enroll/poll")).toBe(false);
    expect(isAuthRateLimitedPath("/api/setup/enroll")).toBe(false);
  });

  it("does not swallow the owner's session-guarded approval route", () => {
    // `/approve` requires an owner session; only the two pre-session halves
    // belong to this bucket.
    expect(isDesktopEnrollPath("/api/desktop-enroll/approve")).toBe(false);
    expect(isDesktopEnrollPath("/api/platform/desktop-enroll/poll")).toBe(false);
    expect(isDesktopEnrollPath("/api/setup/enrollments")).toBe(false);
  });
});

describe("Telegram webhook budget", () => {
  it("uses a dedicated high-volume IP bucket, separate from browser login", () => {
    expect(isTelegramWebhookPath("/api/telegram/webhook")).toBe(true);
    expect(isTelegramWebhookPath("/api/telegram/session")).toBe(false);
    expect(isAuthRateLimitedPath("/api/telegram/webhook")).toBe(false);
  });
});

describe("a POST aimed at a server action this app does not have", () => {
  const id = "0123456789abcdef0123456789abcdef0123456789"; // 42 hex: Next's own shape
  const page = "/platform/cms/connection";

  it("refuses the malformed ids that Next only warns about", () => {
    // The noise this removes: `next-action: 0` and friends are a scanner probing
    // the Server Action surface, and Next answers one with a 404 *and* a logged
    // error with a stack, once per request — which buries the deployment log an
    // operator reads to find a broken café. Middleware says the same 4xx in one
    // line and stays quiet.
    for (const probed of ["", "0", "1", "x", "action"]) {
      expect(isStrayServerActionCall("POST", page, probed), probed).toBe(true);
    }
    expect(isStrayServerActionCall("POST", page, `${id}deadbeef`)).toBe(true);
    // Right length, wrong alphabet: a hash is hex, a probe is anything.
    expect(isStrayServerActionCall("POST", page, "z".repeat(42))).toBe(true);
  });

  it("passes a well-formed id through, so a future action still resolves normally", () => {
    // Middleware cannot read the body, so it cannot tell a real action from a
    // forged id of the right shape — and it must not try. Next's own manifest
    // lookup ("Failed to find Server Action … from an older or newer deployment")
    // is the correct answer for that case, and a guard here would break the day
    // someone adds the app's first server action.
    expect(isStrayServerActionCall("POST", page, id)).toBe(false);
    expect(isStrayServerActionCall("POST", page, null)).toBe(false);
  });

  it("stays out of /api/**, where the header is not read and nothing is logged", () => {
    // A route handler answers on its own terms, so this guard exists purely for
    // the page render path. Applying it to the documented public API, the print
    // agent or a peer server would change their behaviour to silence a log line
    // they never write.
    expect(isStrayServerActionCall("POST", "/api/v1/orders", "x")).toBe(false);
    expect(isStrayServerActionCall("POST", "/api/health", "x")).toBe(false);
    expect(isStrayServerActionCall("POST", "/api/auth/login", "x")).toBe(false);
    // ...and the exemption is the prefix, not anything that merely starts with
    // the letters: `/apix` is a page path like any other.
    expect(isStrayServerActionCall("POST", "/apix", "x")).toBe(true);
  });

  it("does not touch a method that cannot be an action", () => {
    // Next's own gate is `POST + a next-action header`, so nothing else is
    // examined here: a GET carrying the header is an ordinary page request.
    // Refusing it would be a new behaviour, not a quieter one.
    expect(isStrayServerActionCall("GET", page, "x")).toBe(false);
    expect(isStrayServerActionCall("HEAD", page, "x")).toBe(false);
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect(isStrayServerActionCall(method, page, "x")).toBe(false);
    }
    expect(isStrayServerActionCall("POST", page, "x")).toBe(true);
  });
});

describe("the printed table QR — ESH-147", () => {
  it("serves the resolve endpoint without a session, because a customer's phone has none", () => {
    expect(isPublicPath("/api/public/table-qr/tqr_abcdefghijklmnopqrstuvwxyz012345")).toBe(true);
    expect(isPublicPath("/api/public/table-qr")).toBe(true);
    // Only that subtree: the staff QR surface stays behind the tenant gate.
    expect(isPublicPath("/api/public/table-qrfoo")).toBe(false);
    expect(isPublicPath("/api/public/table-qrs/tqr_x")).toBe(false);
    expect(isPublicPath("/api/public/orders")).toBe(false);
    expect(isPublicPath("/api/tables/123/qr")).toBe(false);
  });

  it("rate-limits the resolve path per IP, with a bucket of its own", () => {
    // A scan is one GET, and a whole café can share one public IP, so the
    // bucket is per-IP and generous (TABLE_QR_IP_LIMIT) rather than per-token.
    expect(isTableQrResolvePath("/api/public/table-qr/tqr_abc")).toBe(true);
    expect(isTableQrResolvePath("/api/public/table-qr")).toBe(true);
    expect(isTableQrResolvePath("/api/public/table-qrfoo")).toBe(false);
    expect(isTableQrResolvePath("/api/public/table-qrs/tqr_abc")).toBe(false);
    expect(isTableQrResolvePath("/api/tables/123/qr")).toBe(false);
    expect(isTableQrResolvePath("/api/v1/orders")).toBe(false);
  });
});
