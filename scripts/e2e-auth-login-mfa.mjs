#!/usr/bin/env node
/**
 * Issue #1386 / ESH-201 — browser acceptance for the two login doors.
 *
 *   npm run test:e2e:auth
 *
 * What it proves, in a real browser against a running server:
 *
 *   1. The cloud account door (`AccountLoginForm`, shared by `/login` on a
 *      Cloud install and `/admin` everywhere):
 *      - a wrong password is refused, says so, and leaves no session;
 *      - correct credentials on an account holding a confirmed SMS factor
 *        stop at the MFA interstitial (no session yet), a wrong code is
 *        refused, and the SMS code from the server log completes the sign-in;
 *      - cancelling the MFA step returns to the password form and leaves no
 *        session — not in the cookie jar, not on the server, and the page is
 *        not admitted to `/dashboard`; the pending `mfaToken` mints nothing;
 *      - «فراموشی رمز عبور؟» is a different screen from the passwordless
 *        login OTP (the pre-#1386 conflation).
 *   2. The passwordless phone-OTP door: request → masked number → wrong code
 *      refused → the SMS code proceeds to the business picker → a session.
 *   3. Replay: the same six-digit code, spent once, is refused when presented
 *      again with the same pending token, and mints no session.
 *   4. The business picker on both doors: a member of two businesses is asked
 *      which one, and the chosen business is what the session actually names.
 *
 * Wrong credentials, replay, recovery mechanics and revocation are also
 * covered at route/integration level; this script deliberately spends its
 * browser time on the two doors and the MFA cancel path, which had no browser
 * proof before #1386.
 *
 * Requirements:
 *
 *   - The server under test must run in development/test (`NODE_ENV`), where
 *     the SMS no-op provider logs the code as
 *     `[SMS NOOP] To: <e164> OTP: <code>` (src/lib/sms.ts). A production
 *     server fails closed and never prints codes, so `E2E_SERVER_LOG` is
 *     mandatory and the script reads codes from that captured stdout. This is
 *     also why the script is not wired into the production-server CI job.
 *   - `DATABASE_URL` (env or .env.local) is the database the server uses. Point
 *     it at a throwaway/test database: like the profile E2E, the script writes
 *     fixtures directly and clears the three throttle ledgers it exercises. It
 *     puts the seeded owner back afterwards.
 *       * the seeded owner's verified phone and confirmed SMS factor (so the
 *         MFA interstitial is due deterministically);
 *       * one throwaway accountant identity, a member of the seeded business
 *         and of one throwaway second business (the picker needs two);
 *       * the three throttle realms this script exercises, cleared so a re-run
 *         is not answering yesterday's rate limit.
 *
 * Exit code 1 if any expectation fails. Nothing is skipped or retried into a
 * pass. Screenshots go to E2E_ARTIFACTS (default .cache/e2e-auth-login-mfa).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { chromium, request as apiRequest } from "playwright";
import { Client } from "pg";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** `.env.local` is what `next dev` loads; the E2E runner has no dotenv layer. */
function readEnvLocal() {
  try {
    const text = readFileSync(".env.local", "utf8");
    const values = {};
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (match) values[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
    }
    return values;
  } catch {
    return {};
  }
}
const localEnv = readEnvLocal();

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3005").replace(/\/$/, "");
const SERVER_LOG = process.env.E2E_SERVER_LOG;
if (!SERVER_LOG) {
  throw new Error(
    "E2E_SERVER_LOG is required: point it at the captured stdout of the dev/test server " +
      "(the SMS no-op provider prints each one-time code there).",
  );
}
if (!existsSync(SERVER_LOG)) throw new Error(`E2E_SERVER_LOG does not exist: ${SERVER_LOG}`);

const DATABASE_URL = process.env.DATABASE_URL ?? localEnv.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required (env or .env.local).");

const OWNER_EMAIL = process.env.SEED_OWNER_EMAIL ?? "owner@example.com";
const OWNER_PASSWORD = process.env.SEED_OWNER_PASSWORD ?? "owner1234";
const BUSINESS_SLUG = process.env.SEED_BUSINESS_SLUG ?? "cafe-nemoone";
const ARTIFACTS = process.env.E2E_ARTIFACTS ?? ".cache/e2e-auth-login-mfa";

const SESSION_COOKIE = "pos_session";
/** Throwaway numbers; Iranian mobile shape so the real normaliser accepts them. */
const OWNER_PHONE = "+989120000001";
const ACCOUNTANT_PHONE = "+989120000002";
const ACCOUNTANT_EMAIL = "e2e-auth-accountant@example.test";
const ACCOUNTANT_PASSWORD = "e2e-accountant-pass-1386";

const desktop = {
  viewport: { width: 1280, height: 900 },
  locale: "fa-IR",
  timezoneId: "Asia/Tehran",
  reducedMotion: "reduce",
  /**
   * The development bundle needs `'unsafe-eval'`, which this deployment's CSP
   * deliberately does not allow (the production bundle does not need it). The
   * harness bypasses CSP so the server-rendered page can hydrate; the app's
   * headers are not changed and production is unaffected.
   */
  bypassCSP: true,
};

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const failures = [];
let passed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

async function until(fn, timeout = 15_000, interval = 150) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let value = false;
    try {
      value = await fn();
    } catch {
      value = false;
    }
    if (value) return value;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

async function visible(locator) {
  return locator.isVisible().catch(() => false);
}

async function sessionToken(context) {
  return (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE && cookie.value)?.value ?? null;
}

function setCookieHeader(headers) {
  const raw = headers["set-cookie"];
  if (!raw) return "";
  return Array.isArray(raw) ? raw.join("\n") : String(raw);
}

// ---------------------------------------------------------------------------
// The no-op SMS transport's captured stdout
// ---------------------------------------------------------------------------

/**
 * The dev server's stdout capture is UTF-16LE when PowerShell redirected it
 * and UTF-8 when a POSIX shell did. Decode both instead of assuming the
 * runner's shell.
 */
function readServerLog() {
  const buffer = readFileSync(SERVER_LOG);
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.toString("utf16le");
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.toString("utf8").slice(1);
  }
  const sample = buffer.subarray(0, 400);
  let nulls = 0;
  for (const byte of sample) if (byte === 0) nulls += 1;
  return buffer.toString(nulls > sample.length / 4 ? "utf16le" : "utf8");
}

/** Every code the no-op transport has printed for this number, oldest first. */
function codesFor(phone) {
  const escaped = phone.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\[SMS NOOP\\] To: ${escaped} OTP: (\\d{6})`, "g");
  const text = readServerLog();
  const codes = [];
  for (const match of text.matchAll(pattern)) codes.push(match[1]);
  return codes;
}

/**
 * Wait for a code for `phone` that was not in `before` — the send this step
 * just triggered. The server writes it synchronously from its own log line,
 * so a few seconds is a slow disk, not a race.
 */
async function waitForNewCode(phone, before, timeout = 90_000) {
  const seen = new Set(before);
  const found = await until(() => {
    const fresh = codesFor(phone).find((code) => !seen.has(code));
    return fresh ?? false;
  }, timeout);
  if (!found) {
    throw new Error(
      `No new SMS code for ${phone} appeared in ${SERVER_LOG}. ` +
        "The server must run with NODE_ENV=development or test so the no-op provider prints codes.",
    );
  }
  return found;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function clearThrottles(db) {
  // Only the throttle ledgers this script exercises: a re-run must not answer
  // the previous run's 60-second/per-phone window. Nothing here is security
  // state (sessions, lockouts' audit rows, or account data).
  await db.query(
    `DELETE FROM auth_login_attempts WHERE realm IN ('tenant_password', 'mfa_challenge', 'phone_otp')`,
  );
}

async function deleteIdentity(db, identityIds) {
  for (const id of identityIds) {
    await db.query(`DELETE FROM users WHERE platform_user_id = $1`, [id]);
    await db.query(`DELETE FROM platform_users WHERE id = $1`, [id]);
  }
}

async function prepareFixtures(db) {
  const { rows: businesses } = await db.query(`SELECT id, name FROM businesses WHERE slug = $1`, [BUSINESS_SLUG]);
  if (!businesses[0]) throw new Error(`No business with slug ${BUSINESS_SLUG} — is the database seeded?`);
  const seededBusinessId = businesses[0].id;

  const { rows: owners } = await db.query(
    `SELECT u.id AS membership_id, u.business_id, u.email,
            p.id AS identity_id, p.phone_e164, p.phone_verified_at
       FROM users u
       JOIN platform_users p ON p.id = u.platform_user_id
      WHERE u.business_id = $1 AND u.email = $2`,
    [seededBusinessId, OWNER_EMAIL],
  );
  if (!owners[0]) throw new Error(`The seeded owner ${OWNER_EMAIL} is not a member of ${BUSINESS_SLUG}`);
  const owner = owners[0];
  const ownerPhoneBefore = { phone: owner.phone_e164, verifiedAt: owner.phone_verified_at };

  const { rows: enrolmentsBefore } = await db.query(
    `SELECT id, subject_realm, subject_id, method, is_primary, phone_e164, totp_secret,
            grace_until, confirmed_at, created_at
       FROM mfa_enrolments
      WHERE subject_realm = 'platform_user' AND subject_id = $1`,
    [owner.identity_id],
  );

  // A previous crashed run may have left its identities or second business
  // behind; remove those before creating the same fixed identifiers.
  const { rows: staleIdentities } = await db.query(
    `SELECT id FROM platform_users WHERE email = $1 OR phone_e164 = $2`,
    [ACCOUNTANT_EMAIL, ACCOUNTANT_PHONE],
  );
  await deleteIdentity(db, staleIdentities.map((row) => row.id));
  await db.query(`DELETE FROM businesses WHERE slug LIKE 'e2e-auth-second-%'`);

  // The confirmed SMS factor makes the MFA interstitial due on every owner
  // login, whatever the 14-day grace record says.
  await db.query(
    `DELETE FROM mfa_enrolments WHERE subject_realm = 'platform_user' AND subject_id = $1`,
    [owner.identity_id],
  );
  await db.query(
    `INSERT INTO mfa_enrolments
       (subject_realm, subject_id, method, is_primary, phone_e164, confirmed_at)
     VALUES ('platform_user', $1, 'sms_otp', true, $2, now())`,
    [owner.identity_id, OWNER_PHONE],
  );
  // The password door resolves the identity by email; the phone is the factor's
  // destination and the value the OTP request route reads for its own checks.
  await db.query(`UPDATE platform_users SET phone_e164 = $2, phone_verified_at = now() WHERE id = $1`, [
    owner.identity_id,
    OWNER_PHONE,
  ]);

  // One throwaway second business, and one accountant identity that is a
  // member of both. `accountant` is a password role with MFA off by default,
  // so the picker — not a second factor — is what the door shows.
  const runTag = `e2e-auth-second-${Date.now().toString(36)}`;
  const { rows: secondBusiness } = await db.query(
    `INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id, name`,
    [`E2E Second Business ${runTag}`, runTag],
  );
  const secondBusinessId = secondBusiness[0].id;
  const passwordHash = await bcrypt.hash(ACCOUNTANT_PASSWORD, 10);
  const { rows: identity } = await db.query(
    `INSERT INTO platform_users
       (email, password_hash, full_name, phone_e164, phone_verified_at, is_active)
     VALUES ($1, $2, $3, $4, now(), true)
     RETURNING id`,
    [ACCOUNTANT_EMAIL, passwordHash, "حسابدار آزمایشی", ACCOUNTANT_PHONE],
  );
  await db.query(
    `INSERT INTO users (business_id, platform_user_id, role, full_name, email, is_active)
     VALUES ($1, $2, 'accountant', $3, $4, true)`,
    [seededBusinessId, identity[0].id, "حسابدار آزمایشی", ACCOUNTANT_EMAIL],
  );
  await db.query(
    `INSERT INTO users (business_id, platform_user_id, role, full_name, email, is_active)
     VALUES ($1, $2, 'accountant', $3, $4, true)`,
    [secondBusinessId, identity[0].id, "حسابدار آزمایشی", ACCOUNTANT_EMAIL],
  );

  return {
    seededBusinessId,
    seededBusinessName: businesses[0].name,
    secondBusinessId,
    secondBusinessName: secondBusiness[0].name,
    accountantIdentityId: identity[0].id,
    async cleanup() {
      await deleteIdentity(db, [identity[0].id]);
      await db.query(`DELETE FROM businesses WHERE id = $1`, [secondBusinessId]);
      await db.query(
        `DELETE FROM mfa_enrolments WHERE subject_realm = 'platform_user' AND subject_id = $1`,
        [owner.identity_id],
      );
      for (const row of enrolmentsBefore) {
        await db.query(
          `INSERT INTO mfa_enrolments
             (id, subject_realm, subject_id, method, is_primary, phone_e164, totp_secret,
              grace_until, confirmed_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT DO NOTHING`,
          [
            row.id,
            row.subject_realm,
            row.subject_id,
            row.method,
            row.is_primary,
            row.phone_e164,
            row.totp_secret,
            row.grace_until,
            row.confirmed_at,
            row.created_at,
          ],
        );
      }
      await db.query(`UPDATE platform_users SET phone_e164 = $2, phone_verified_at = $3 WHERE id = $1`, [
        owner.identity_id,
        ownerPhoneBefore.phone,
        ownerPhoneBefore.verifiedAt,
      ]);
    },
  };
}

// ---------------------------------------------------------------------------
// Browser steps
// ---------------------------------------------------------------------------

/**
 * Open the account door. On a Cloud install `/login` mounts
 * `AccountLoginForm`; on a Local/Hybrid (site) install `/login` is the staff
 * PIN roster and the same component lives at `/admin`. Either way the test
 * drives the one shared component, not a copy.
 */
/**
 * The development bundle is server-rendered first and hydrated after. A fill
 * or click against the server HTML updates nothing (React never sees it), so
 * the first interaction must wait for React's own props on the element.
 */
async function waitForHydration(page, selector) {
  const hydrated = await until(
    () =>
      page.evaluate((sel) => {
        const element = document.querySelector(sel);
        return Boolean(
          element &&
            Object.keys(element).some(
              (key) => key.startsWith("__reactProps$") || key.startsWith("__reactFiber$"),
            ),
        );
      }, selector),
    60_000,
  );
  if (!hydrated) throw new Error(`React never hydrated ${selector}.`);
}

async function openAccountDoor(page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  // The page first renders a skeleton while `/api/auth/login-capabilities`
  // decides the door. Either outcome then puts an `<h1>` inside `main`; a site
  // install renders the PIN roster instead of the account form.
  const resolved = await until(
    async () =>
      (await page.locator("#identifier").count()) > 0 || (await page.locator("main h1").count()) > 0,
    180_000,
  );
  if (!resolved) throw new Error("The login page never resolved its door.");
  if ((await page.locator("#identifier").count()) > 0) {
    await waitForHydration(page, "#identifier");
    return "/login";
  }
  await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.locator("#identifier").waitFor({ timeout: 120_000 });
  await waitForHydration(page, "#identifier");
  return "/admin";
}

async function submitPassword(page, identifier, password) {
  await page.locator("#identifier").fill(identifier);
  await page.locator("#password").fill(password);
  const response = page.waitForResponse(
    (res) => res.url().includes("/api/auth/login") && res.request().method() === "POST",
    { timeout: 120_000 },
  );
  await page.getByRole("button", { name: "ورود", exact: true }).click();
  const res = await response;
  const body = await res.json().catch(() => ({}));
  return { status: res.status(), body };
}

function mfaHeading(page) {
  return page.getByRole("heading", { name: "کد تأیید دومرحله‌ای" });
}

function pickerHeading(page) {
  return page.getByRole("heading", { name: "انتخاب کسب‌وکار" });
}

function alertWith(page, text) {
  return page.getByRole("alert").filter({ hasText: text });
}

/**
 * A submit button is disabled while the previous request is in flight. On a
 * cold dev server the first call to a route can take tens of seconds to
 * compile, so wait for the control rather than clicking into a `disabled`.
 */
async function clickWhenEnabled(locator, timeout = 90_000) {
  const enabled = await until(() => locator.isEnabled(), timeout);
  if (!enabled) throw new Error("The submit button never became enabled.");
  await locator.click();
}

async function leftTheDoor(page, timeout = 90_000) {
  const done = await until(() => {
    const path = new URL(page.url()).pathname;
    return path !== "/login" && path !== "/admin";
  }, timeout);
  return done ? page.url() : false;
}

/**
 * Compile every route the flow uses before the browser drives it.
 *
 * The forms abort a credential request after 20 seconds
 * (`DEFAULT_LOGIN_TIMEOUT_MS`), which is right for a real login and wrong for
 * a cold `next dev`: the first call to a route can spend longer than that
 * compiling, so the client gives up on a request the server then completes.
 * A production deployment has no such window; the harness simply has to warm
 * the dev server instead of asking the product to wait longer.
 *
 * Every probe here is harmless by construction: invalid credentials, a
 * non-token bearer, or an unparsable phone. None sends an SMS, consumes a
 * challenge or mints a session.
 */
async function warmRoutes() {
  const api = await apiRequest.newContext({ baseURL: BASE_URL });
  const probes = [
    { path: "/login" },
    { path: "/admin" },
    { path: "/api/auth/login-capabilities" },
    { path: "/api/auth/me" },
    { path: "/dashboard" },
    { path: "/api/auth/login", method: "POST", data: {} },
    { path: "/api/auth/phone-otp/request", method: "POST", data: { phone: "not-a-phone" } },
    {
      path: "/api/auth/mfa/challenge",
      method: "POST",
      headers: { Authorization: "Bearer not-a-token" },
    },
    {
      path: "/api/auth/mfa/verify",
      method: "POST",
      data: { code: "000000" },
      headers: { Authorization: "Bearer not-a-token" },
    },
    {
      path: "/api/auth/phone-otp/verify",
      method: "POST",
      data: { code: "000000" },
      headers: { Authorization: "Bearer not-a-token" },
    },
  ];
  for (const probe of probes) {
    await api
      .fetch(probe.path, {
        method: probe.method ?? "GET",
        data: probe.data,
        headers: probe.headers,
        timeout: 240_000,
      })
      .catch(() => {});
  }
  await api.dispose();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });

  const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
  if (!health?.ok) throw new Error(`The server under test at ${BASE_URL} is not healthy.`);
  await warmRoutes();

  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await clearThrottles(db);
  const fixtures = await prepareFixtures(db);

  const browser = await chromium.launch();
  try {
    console.log(`Server under test: ${BASE_URL}`);
    console.log(`Fixtures: seeded «${fixtures.seededBusinessName}», second «${fixtures.secondBusinessName}»`);

    // ========================================================================
    section("1. Cloud account door — wrong password, then MFA; recovery is a separate screen");
    // ========================================================================
    const passwordCtx = await browser.newContext(desktop);
    const passwordPage = await passwordCtx.newPage();
    const accountDoor = await openAccountDoor(passwordPage);
    check("the account door renders the shared password form", await visible(passwordPage.locator("#password")), accountDoor);
    check("…and starts with no session", (await sessionToken(passwordCtx)) === null);

    // #1386 — recovery must not be the passwordless-login screen.
    await passwordPage.getByRole("button", { name: "فراموشی رمز عبور؟" }).click();
    check(
      "«فراموشی رمز عبور؟» opens the recovery screen",
      await until(() => visible(passwordPage.getByRole("heading", { name: "بازیابی رمز عبور" }))),
    );
    check("…which asks for a new password, not for a login code", (await passwordPage.locator("#password").count()) === 0);
    await passwordPage.getByRole("button", { name: "بازگشت به ورود" }).click();
    check(
      "…and «بازگشت به ورود» returns to the password form",
      await until(() => visible(passwordPage.locator("#password"))),
    );

    const wrong = await submitPassword(passwordPage, OWNER_EMAIL, "definitely-not-the-password");
    check("a wrong password is refused (401 invalid_credentials)", wrong.status === 401 && wrong.body?.error === "invalid_credentials", JSON.stringify(wrong));
    check(
      "…the screen says so",
      Boolean(await until(() => visible(alertWith(passwordPage, "ایمیل یا رمز عبور نادرست است.")), 90_000)),
    );
    check("…and no session was minted", (await sessionToken(passwordCtx)) === null);
    await passwordPage.screenshot({ path: join(ARTIFACTS, "01-wrong-password.png"), fullPage: true });

    const codesBeforeLogin = codesFor(OWNER_PHONE);
    const correct = await submitPassword(passwordPage, OWNER_EMAIL, OWNER_PASSWORD);
    check("correct credentials stop at the MFA interstitial", correct.body?.mfaRequired === true, JSON.stringify(correct.body));
    check(
      "…before any session exists",
      (await sessionToken(passwordCtx)) === null,
    );
    check("…and the interstitial is on screen", Boolean(await until(() => visible(mfaHeading(passwordPage)))));
    await passwordPage.screenshot({ path: join(ARTIFACTS, "02-mfa.png"), fullPage: true });

    const mfaCode = await waitForNewCode(OWNER_PHONE, codesBeforeLogin);
    await passwordPage.getByLabel("کد تأیید ۶ رقمی").fill("000000");
    await clickWhenEnabled(passwordPage.getByRole("button", { name: "تأیید و ورود" }));
    check(
      "a wrong MFA code is refused on screen",
      Boolean(await until(() => visible(alertWith(passwordPage, "کد واردشده درست نیست.")), 90_000)),
    );
    check("…and still mints no session", (await sessionToken(passwordCtx)) === null);

    await passwordPage.getByLabel("کد تأیید ۶ رقمی").fill(mfaCode);
    await clickWhenEnabled(passwordPage.getByRole("button", { name: "تأیید و ورود" }));
    check("the SMS code from the server log completes the sign-in", Boolean(await leftTheDoor(passwordPage)));
    check("…and the session cookie is set", (await sessionToken(passwordCtx)) !== null);
    const me = await passwordCtx.request.get(`${BASE_URL}/api/auth/me`, { timeout: 120_000 });
    const meBody = await me.json().catch(() => ({}));
    check(
      "…in the seeded business",
      me.status() === 200 && meBody?.user?.businessId === fixtures.seededBusinessId,
      JSON.stringify(meBody),
    );
    await passwordPage.screenshot({ path: join(ARTIFACTS, "03-signed-in.png"), fullPage: true });
    await passwordCtx.close();

    // ========================================================================
    section("2. MFA cancel — back to the password form, no session anywhere");
    // ========================================================================
    const cancelCtx = await browser.newContext(desktop);
    const cancelPage = await cancelCtx.newPage();
    await openAccountDoor(cancelPage);
    const cancelLogin = await submitPassword(cancelPage, OWNER_EMAIL, OWNER_PASSWORD);
    check("the owner login again stops at the second factor", cancelLogin.body?.mfaRequired === true);
    check("…with no session cookie", (await sessionToken(cancelCtx)) === null);
    check("…and the interstitial is shown", Boolean(await until(() => visible(mfaHeading(cancelPage)))));
    const pendingToken = cancelLogin.body?.mfaToken;
    check("the login handed back a pending MFA token", typeof pendingToken === "string" && pendingToken.length > 0);

    await cancelPage.getByRole("button", { name: "انصراف", exact: true }).click();
    check(
      "«انصراف» returns to the password form",
      Boolean(await until(() => visible(cancelPage.locator("#password")))),
    );
    check("…and still leaves no session cookie", (await sessionToken(cancelCtx)) === null);
    check("…and no business session on the server", (await cancelCtx.request.get(`${BASE_URL}/api/auth/me`, { timeout: 120_000 })).status() === 401);
    check(
      "…and the cancelled pending token mints none either",
      await (async () => {
        const probe = await apiRequest.newContext({ baseURL: BASE_URL });
        try {
          const res = await probe.post("/api/auth/mfa/verify", {
            headers: { Authorization: `Bearer ${pendingToken}`, "Content-Type": "application/json" },
            data: { code: "000000", method: "sms_otp" },
            timeout: 120_000,
          });
          return res.status() === 401 && !setCookieHeader(res.headers()).includes(`${SESSION_COOKIE}=`);
        } finally {
          await probe.dispose();
        }
      })(),
    );

    await cancelPage.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    check(
      "…and /dashboard sends the browser back to the login page",
      Boolean(await until(() => new URL(cancelPage.url()).pathname === "/login", 90_000)),
      cancelPage.url(),
    );
    await cancelPage.screenshot({ path: join(ARTIFACTS, "04-mfa-cancelled.png"), fullPage: true });
    await cancelCtx.close();

    // ========================================================================
    section("3. Passwordless phone-OTP door — wrong code, replay, business picker");
    // ========================================================================
    const otpCtx = await browser.newContext(desktop);
    const otpPage = await otpCtx.newPage();
    await openAccountDoor(otpPage);
    await otpPage.getByRole("button", { name: "ورود با رمز یک‌بارمصرف", exact: true }).click();
    check(
      "the passwordless login door is its own screen",
      Boolean(await until(() => visible(otpPage.getByRole("heading", { name: "ورود با رمز یک‌بارمصرف" })))),
    );
    check("…with no password field", (await otpPage.locator("#password").count()) === 0);
    check("…and it is not the recovery screen", (await otpPage.getByRole("heading", { name: "بازیابی رمز عبور" }).count()) === 0);

    const codesBeforeOtp = codesFor(ACCOUNTANT_PHONE);
    await otpPage.locator("#otp-phone").fill(ACCOUNTANT_PHONE.replace(/^\+98/, "0"));
    const requestResponse = otpPage.waitForResponse(
      (res) => res.url().includes("/api/auth/phone-otp/request") && res.request().method() === "POST",
      { timeout: 120_000 },
    );
    await otpPage.getByRole("button", { name: "ارسال کد", exact: true }).click();
    const requestBody = await (await requestResponse).json().catch(() => ({}));
    check("the code is sent to a masked number", requestBody?.status === "sent" && Boolean(requestBody?.token), JSON.stringify(requestBody));
    check("…and the code-entry step names the masked number", Boolean(await until(() => visible(otpPage.getByRole("heading", { name: "کد تأیید پیامکی" })))));
    check("…with no session yet", (await sessionToken(otpCtx)) === null);

    const otpCode = await waitForNewCode(ACCOUNTANT_PHONE, codesBeforeOtp);
    await otpPage.getByLabel("کد تأیید ۶ رقمی").fill("000000");
    const wrongVerify = otpPage.waitForResponse(
      (res) => res.url().includes("/api/auth/phone-otp/verify") && res.request().method() === "POST",
      { timeout: 120_000 },
    );
    await clickWhenEnabled(otpPage.getByRole("button", { name: "تأیید و ورود" }));
    const wrongVerifyResponse = await wrongVerify;
    const wrongVerifyBody = await wrongVerifyResponse.json().catch(() => ({}));
    check(
      "a wrong OTP is refused",
      wrongVerifyResponse.status() === 401 && wrongVerifyBody?.error === "invalid_code",
      `${wrongVerifyResponse.status()} ${JSON.stringify(wrongVerifyBody)}`,
    );
    check(
      "…and the screen says so",
      Boolean(await until(() => visible(alertWith(otpPage, "کد واردشده درست نیست.")), 30_000)),
    );
    check("…and mints no session", (await sessionToken(otpCtx)) === null);

    await otpPage.getByLabel("کد تأیید ۶ رقمی").fill(otpCode);
    const okVerify = otpPage.waitForResponse(
      (res) => res.url().includes("/api/auth/phone-otp/verify") && res.request().method() === "POST",
      { timeout: 120_000 },
    );
    await clickWhenEnabled(otpPage.getByRole("button", { name: "تأیید و ورود" }));
    const okVerifyResponse = await okVerify;
    const okVerifyBody = await okVerifyResponse.json().catch(() => ({}));
    check(
      "the correct OTP proves the number (needsBusinessSelection)",
      okVerifyResponse.status() === 200 && okVerifyBody?.needsBusinessSelection === true,
      `${okVerifyResponse.status()} ${JSON.stringify(okVerifyBody)}`,
    );
    check(
      "…and asks which business",
      Boolean(await until(() => visible(pickerHeading(otpPage)), 30_000)),
    );
    check("…showing both memberships", await visible(otpPage.getByRole("button", { name: fixtures.seededBusinessName, exact: true })) && await visible(otpPage.getByRole("button", { name: fixtures.secondBusinessName, exact: true })));
    check("…and still no session", (await sessionToken(otpCtx)) === null);
    await otpPage.screenshot({ path: join(ARTIFACTS, "05-otp-picker.png"), fullPage: true });

    check(
      "the same code replayed with the same pending token is refused",
      await (async () => {
        const probe = await apiRequest.newContext({ baseURL: BASE_URL });
        try {
          const res = await probe.post("/api/auth/phone-otp/verify", {
            headers: { Authorization: `Bearer ${requestBody.token}`, "Content-Type": "application/json" },
            data: { code: otpCode },
            timeout: 120_000,
          });
          const body = await res.json().catch(() => ({}));
          return res.status() === 401 && body?.error === "invalid_code" && !setCookieHeader(res.headers()).includes(`${SESSION_COOKIE}=`);
        } finally {
          await probe.dispose();
        }
      })(),
    );

    await otpPage.getByRole("button", { name: fixtures.secondBusinessName, exact: true }).click();
    check("choosing a business finishes the sign-in", Boolean(await leftTheDoor(otpPage)));
    check("…and sets the session cookie", (await sessionToken(otpCtx)) !== null);
    const otpMe = await otpCtx.request.get(`${BASE_URL}/api/auth/me`, { timeout: 120_000 });
    const otpMeBody = await otpMe.json().catch(() => ({}));
    check(
      "…for the business that was chosen",
      otpMe.status() === 200 && otpMeBody?.user?.businessId === fixtures.secondBusinessId,
      JSON.stringify(otpMeBody),
    );
    await otpCtx.close();

    // ========================================================================
    section("4. Password door — the same business picker spends the chosen business");
    // ========================================================================
    const pickerCtx = await browser.newContext(desktop);
    const pickerPage = await pickerCtx.newPage();
    await openAccountDoor(pickerPage);
    const pickerLogin = await submitPassword(pickerPage, ACCOUNTANT_EMAIL, ACCOUNTANT_PASSWORD);
    check("a two-business account is asked to choose", pickerLogin.status === 200 && pickerLogin.body?.needsBusinessSelection === true, JSON.stringify(pickerLogin.body));
    check("…and the picker is on screen", Boolean(await until(() => visible(pickerHeading(pickerPage)))));
    check(
      "…listing both businesses",
      await visible(pickerPage.getByRole("button", { name: fixtures.seededBusinessName, exact: true })) &&
        await visible(pickerPage.getByRole("button", { name: fixtures.secondBusinessName, exact: true })),
    );
    check("…still with no session", (await sessionToken(pickerCtx)) === null);
    await pickerPage.getByRole("button", { name: fixtures.seededBusinessName, exact: true }).click();
    check("choosing the seeded business finishes the sign-in", Boolean(await leftTheDoor(pickerPage)));
    const pickerMe = await pickerCtx.request.get(`${BASE_URL}/api/auth/me`, { timeout: 120_000 });
    const pickerMeBody = await pickerMe.json().catch(() => ({}));
    check(
      "…and the session names that business",
      pickerMe.status() === 200 && pickerMeBody?.user?.businessId === fixtures.seededBusinessId,
      JSON.stringify(pickerMeBody),
    );
    await pickerPage.screenshot({ path: join(ARTIFACTS, "06-password-picker-signed-in.png"), fullPage: true });
    await pickerCtx.close();
  } finally {
    await browser.close();
    await fixtures.cleanup();
    await db.end();
  }

  console.log(
    `\n${failures.length === 0 ? "All login, OTP and MFA checks passed." : `${failures.length} check(s) failed:`}`,
  );
  for (const failure of failures) console.log(`  - ${failure}`);
  console.log(`Screenshots: ${ARTIFACTS}`);
  if (failures.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
