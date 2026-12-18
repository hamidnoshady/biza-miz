/**
 * End-to-end coverage for the canonical Media Library — the one part of the
 * mandated test pyramid (unit / integration / E2E / permission / mobile /
 * RTL / a11y) this program had never actually attempted for Media. Every
 * layer below this one is unit or integration (a real database, but no real
 * browser); this is the first suite that drives the real rendered UI in a
 * real Chromium the way an operator actually would.
 *
 * Scope, deliberately: not "every Media feature" (that is what the unit and
 * RTL suites already pin) but the handful of flows that can *only* be proven
 * by an actual browser doing actual multi-step interaction against a real
 * server and a real database:
 *
 *  1. Upload → tag → search-by-tag — the core library lifecycle.
 *  2. Move an asset into a new folder via the folder tree, not a mock.
 *  3. Soft-delete → trash → restore — the safe-delete round trip.
 *  4. The *universal* Media Picker, exercised from a second, unrelated app
 *     (CRM's party form): an existing Library asset is *reused*, not
 *     re-uploaded — the concrete, end-to-end proof of "one canonical
 *     library, no per-app pickers" rather than a unit test asserting the
 *     same component is merely imported in two places.
 *  5. The named permission bug, exercised as the actual under-privileged
 *     role: a PIN-login Cashier (menu.view, no media.view) loads a real POS
 *     page and the browser's own network layer proves the photo's
 *     `/api/media/[id]/file` request came back 200 — not inferred from a
 *     mocked permission check, and not silently accepted from the DOM (this
 *     app's own `MenuItemImage` swallows a failed image into a placeholder
 *     icon by design, so only the actual HTTP response tells the truth).
 *
 * Every step throws with a specific, actionable message on failure — no step
 * swallows an error to "keep going" through the rest of the script, because
 * a false green here is worse than a red one: this suite exists to catch
 * exactly the class of bug (a real UI/permission wiring mistake) that no
 * amount of mocked-fetch unit testing can.
 *
 * Requires a running production server (see the `visual-regression`-style CI
 * job / `npm run test:visual`'s own setup) seeded with `npm run db:seed`
 * (owner + sample Cashier, PIN 1234) — nothing else. Idempotent: every
 * created row is uniquely named per run (a millisecond timestamp), so
 * re-running against a server that already has prior runs' leftovers does
 * not collide or need cleanup.
 *
 * Usage: node scripts/e2e-media.mjs
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as zlibCrc32 } from "node:zlib";
import { chromium } from "playwright";
import { Client } from "pg";
import { runWpMediaE2E } from "./e2e-wp-media.mjs";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required (points this script at the same database the server under test uses).");
const EMAIL = process.env.SEED_OWNER_EMAIL ?? "owner@example.com";
const PASSWORD = process.env.SEED_OWNER_PASSWORD ?? "owner1234";
const BUSINESS_SLUG = process.env.SEED_BUSINESS_SLUG ?? "cafe-nemoone";
// scripts/seed.ts's fixed sample Cashier PIN — floor-staff role, no media.view.
const CASHIER_PIN = "1234";

const RUN_ID = Date.now().toString(36);
const FILE_NAME = `e2e-media-${RUN_ID}.png`;
const FOLDER_NAME = `پوشهٔ E2E ${RUN_ID}`;
const TAG_TEXT = `e2e-tag-${RUN_ID}`;
const PARTY_NAME = `مشتری E2E ${RUN_ID}`;
const CATEGORY_NAME = `دستهٔ E2E ${RUN_ID}`;
const ITEM_NAME = `آیتم E2E ${RUN_ID}`;

// A genuine, tiny, valid PNG (1×1, transparent) — real magic bytes and a
// real IHDR/IDAT/IEND chain, not a text file wearing a `.png` extension, so
// it passes byte-signature validation and sharp's dimension probe like any
// real upload would.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/**
 * The upload route deduplicates by the bytes' own sha256 within a tenant
 * (`findMediaAssetByHash`): a byte-identical re-upload returns the EXISTING
 * asset — old id, old file name — instead of creating a new one. A fixed
 * PNG constant would therefore break this script's idempotence promise: on
 * any database that already holds a previous run's upload, the grid would
 * never show this run's unique FILE_NAME and the very first step would
 * time out (CI wipes its database every run, so only local/re-run
 * environments ever hit it). Splice a spec-valid `tEXt` chunk carrying
 * RUN_ID in front of IEND — ancillary, correct CRC, ignored by every
 * decoder including sharp — so each run's bytes hash differently while the
 * file stays a genuine PNG.
 */
function uniquePngBytes(targetSize) {
  const base = Buffer.from(PNG_BASE64, "base64");
  const comment = Buffer.from(`Comment\0e2e-run-${RUN_ID}`, "latin1");
  const keyword = targetSize === undefined ? comment : Buffer.concat([
    comment,
    Buffer.alloc(targetSize - base.length - 12 - comment.length, "x"),
  ]);
  const type = Buffer.from("tEXt", "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(keyword.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlibCrc32(Buffer.concat([type, keyword])) >>> 0);
  const chunk = Buffer.concat([length, type, keyword, crc]);
  const iendOffset = base.length - 12; // IEND is always the trailing 12 bytes
  return Buffer.concat([base.subarray(0, iendOffset), chunk, base.subarray(iendOffset)]);
}

const contextOptions = {
  viewport: { width: 1360, height: 900 },
  locale: "fa-IR",
  timezoneId: "Asia/Tehran",
  reducedMotion: "reduce",
};

function log(step, message) {
  console.log(`[e2e-media] ${step}: ${message}`);
}

function fail(step, message) {
  throw new Error(`[e2e-media] ${step}: ${message}`);
}

/**
 * The same three-condition "loaded, not racing it" wait `visual-regression.mjs`
 * uses: the app holds an open WebSocket, so `networkidle` never fires, and a
 * page whose data arrives in two waves can paint once, look done, and then
 * change under the test.
 */
async function waitSettled(page) {
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll("main, [data-page-shell]").length > 0 &&
        document.querySelectorAll('[aria-busy="true"]').length === 0 &&
        document.querySelectorAll('[data-slot="skeleton"]').length === 0,
      null,
      { timeout: 45_000 },
    )
    .catch(() => {});
  await page
    .waitForFunction(
      () => {
        const w = window;
        const now = document.body.innerHTML.length;
        const stable = w.__e2eLast === now ? (w.__e2eStable ?? 0) + 1 : 0;
        w.__e2eLast = now;
        w.__e2eStable = stable;
        return stable >= 3;
      },
      null,
      { timeout: 20_000, polling: 150 },
    )
    .catch(() => {});
}

async function goto(page, path) {
  await page.goto(`${BASE_URL}${path}`, { waitUntil: "domcontentloaded" });
  await waitSettled(page);
}

/** Waits for the debounced search/filter effect (300ms in every screen that has one) to settle. */
async function waitDebounce(page) {
  await page.waitForTimeout(500);
  await waitSettled(page);
}

/**
 * A path-style S3 mock — PUT/GET/DELETE /{bucket}/{key...} — identical in
 * shape to the one `integration/media-library.integration.test.ts` already
 * proved correct against this app's own `s3-lite` SigV4 client. The Media
 * Library's "بارگذاری فایل" control is disabled whenever
 * `platform_media_config` is not `enabled` with a real endpoint/bucket/keys
 * (`isMediaStorageReady`, src/lib/media-service.ts) — a real browser upload
 * needs a real (if fake) bucket behind it, not a mocked fetch.
 */
function startMockS3(bucket) {
  const objects = new Map();
  const server = createServer((req, res) => {
    const key = decodeURIComponent((req.url ?? "").replace(new RegExp(`^/${bucket}/`), "").split("?")[0]);
    if (req.method === "PUT") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const declared = req.headers["content-length"];
        if ((declared && Number(declared) !== body.length)
            || req.headers["x-amz-content-sha256"] !== createHash("sha256").update(body).digest("hex")) {
          res.writeHead(400).end("<Error><Code>BadDigest</Code></Error>");
          return;
        }
        objects.set(key, body);
        res.statusCode = 200;
        res.end();
      });
      return;
    }
    if (req.method === "HEAD") {
      const body = objects.get(key);
      if (!body) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("content-length", String(body.length));
      res.statusCode = 200;
      res.end();
      return;
    }
    if (req.method === "GET") {
      const body = objects.get(key);
      if (!body) {
        res.statusCode = 404;
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      const range = req.headers["range"];
      if (typeof range === "string") {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
          const slice = body.subarray(start, end + 1);
          res.statusCode = 206;
          res.setHeader("content-length", String(slice.length));
          res.setHeader("content-range", `bytes ${start}-${end}/${body.length}`);
          res.end(slice);
          return;
        }
      }
      res.statusCode = 200;
      res.setHeader("content-length", String(body.length));
      res.end(body);
      return;
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 405;
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, objects, port: server.address().port }));
  });
}

async function verifyPlatformStreaming(db, objects) {
  const { tsImport } = await import("tsx/esm/api");
  const { signPlatformSession } = await tsImport("../src/lib/platform-auth-edge.ts", import.meta.url);
  const email = `media-e2e-${RUN_ID}@example.com`;
  const { rows: [{ id, token_version }] } = await db.query(
    `INSERT INTO platform_admins (email, password_hash, full_name, role)
     VALUES ($1, 'unused', 'Media E2E', 'owner') RETURNING id, token_version`,
    [email],
  );
  try {
    const token = await signPlatformSession({ padmin: id, role: "owner", fullName: "Media E2E", email, tokenVersion: token_version });
    const response = await fetch(`${BASE_URL}/api/platform/media/test`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: new URL(BASE_URL).origin, cookie: `pos_platform_session=${token}` },
    });
    const body = await response.json().catch(() => null);
    const expected = ["config", "temp_file", "buffered_write", "buffered_read", "streamed_write", "streamed_read", "cleanup"];
    if (!response.ok || body?.ok !== true || body.steps?.length !== expected.length
        || expected.some((id) => !body.steps.find((step) => step.id === id && step.ok))
        || [...objects.keys()].some((key) => key.startsWith("media/.health/"))) {
      fail("compiled-storage-health", `HTTP ${response.status} ${JSON.stringify(body?.steps ?? body)}`);
    }
    log("compiled-storage-health", "All seven stages passed, including disk-streamed PUT, GET and cleanup");
  } finally {
    await db.query("DELETE FROM platform_admins WHERE id = $1", [id]);
  }
}

async function verifyTenantThresholds(page) {
  for (const size of [1024 ** 2 - 1, 1024 ** 2, 1024 ** 2 + 1]) {
    const result = await page.evaluate(async ({ base64, name }) => {
      const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
      const form = new FormData();
      form.set("file", new File([bytes], name, { type: "image/png" }));
      const upload = await fetch("/api/media", { method: "POST", body: form });
      const data = await upload.json().catch(() => null);
      if (upload.status !== 201 || !data?.asset?.id) {
        return { uploadStatus: upload.status, error: data?.error, exact: false };
      }
      const download = await fetch(`/api/media/${data.asset.id}/file`);
      const received = new Uint8Array(await download.arrayBuffer());
      return {
        uploadStatus: upload.status,
        downloadStatus: download.status,
        exact: download.ok && received.length === bytes.length && received.every((byte, index) => byte === bytes[index]),
      };
    }, { base64: uniquePngBytes(size).toString("base64"), name: `تصویر آزمایشی-${RUN_ID}-${size}.png` });
    if (!result.exact) fail("compiled-tenant-roundtrip", `${size} bytes: ${JSON.stringify(result)}`);
  }
  log("compiled-tenant-upload", "Byte-identical upload and download just below, at and just above 1 MiB");
}

async function main() {
  // ---- Point the running server's Media Library at a real (fake) bucket ---
  const bucket = "media-e2e";
  const { server: s3Server, port: s3Port, objects } = await startMockS3(bucket);
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(
    `UPDATE platform_media_config SET
       enabled = true, force_path_style = true, endpoint = $1, region = 'us-east-1', bucket = $2, key_prefix = 'media/',
       access_key_id = 'e2e-access', secret_access_key = 'e2e-secret', updated_at = now()
     WHERE id = true`,
    [`http://127.0.0.1:${s3Port}`, bucket],
  );
  log("storage", `platform_media_config pointed at an in-process mock S3 on 127.0.0.1:${s3Port}`);

  const executablePath = process.env.VISUAL_CHROMIUM_PATH || undefined;
  const browser = await chromium.launch({
    executablePath,
    args: executablePath ? ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] : [],
  });

  const tmpDir = mkdtempSync(join(tmpdir(), "e2e-media-"));
  const uploadPath = join(tmpDir, FILE_NAME);
  writeFileSync(uploadPath, uniquePngBytes());

  const ownerContext = await browser.newContext(contextOptions);
  // Every confirm() in the Media manager (trash, permanent delete) must be
  // accepted for this script's flows to proceed — a headless browser
  // dismisses an unhandled dialog by default, which would silently no-op
  // the action rather than fail loudly, so this is registered once, up front.
  ownerContext.on("page", (page) => page.on("dialog", (dialog) => dialog.accept()));

  try {
    // ---- Auth: owner session, the same way visual-regression.mjs logs in ----
    const login = await ownerContext.request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: EMAIL, password: PASSWORD },
    });
    if (!login.ok()) {
      fail("auth", `owner login failed (${login.status()}) — is the seeded database up?`);
    }
    log("auth", "owner session established");

    // Dialogs on this page are already handled by the ownerContext-level
    // "page" listener registered above — a second handler here would race
    // it and throw "Cannot accept dialog which is already handled!".
    const page = await ownerContext.newPage();
    if (process.env.E2E_WP_ONLY === "1") {
      await runWpMediaE2E({ page, db, baseUrl: BASE_URL, uploadPath, fileName: FILE_NAME, businessSlug: BUSINESS_SLUG });
      return;
    }

    await verifyPlatformStreaming(db, objects);

    // ======================================================================
    // 1. Upload, tag, and search by tag
    // ======================================================================
    await goto(page, "/media");
    if (!page.url().includes("/media")) fail("upload", `expected to land on /media, got ${page.url()}`);
    await verifyTenantThresholds(page);

    await page.getByRole("button", { name: "بارگذاری فایل", exact: true }).click();
    await page.locator('input[type="file"]').first().setInputFiles(uploadPath);
    await page.locator(`button:has-text("${FILE_NAME}")`).first().waitFor({ timeout: 20_000 });
    log("upload", `«${FILE_NAME}» appeared in the library grid after a real multipart upload`);

    // Open the asset's edit drawer and give it a unique tag.
    await page.locator(`button:has-text("${FILE_NAME}")`).first().click();
    const drawer = page.locator('[role="dialog"]');
    await drawer.getByLabel("برچسب‌ها").fill(TAG_TEXT);
    await drawer.getByRole("button", { name: "ذخیره", exact: true }).click();
    await drawer.getByText("تغییرات ذخیره شد.").waitFor({ timeout: 10_000 });
    await drawer.getByRole("button", { name: "بستن", exact: true }).click();
    log("tag", `tag «${TAG_TEXT}» saved on the asset`);

    // Search must actually find it by the tag text — not just by file name —
    // proving the search really spans the tags field, not only the name.
    await page.getByPlaceholder("جست‌وجو در نام، دسته، برچسب و توضیح…").fill(TAG_TEXT);
    await waitDebounce(page);
    await page.locator(`button:has-text("${FILE_NAME}")`).first().waitFor({ timeout: 10_000 });
    log("search", `search by tag text «${TAG_TEXT}» found the asset`);
    await page.getByPlaceholder("جست‌وجو در نام، دسته، برچسب و توضیح…").fill("");
    await waitDebounce(page);

    // ======================================================================
    // 2. Folder move, via the real folder tree — not a mocked API call
    // ======================================================================
    await page.getByRole("button", { name: "پوشهٔ جدید", exact: true }).click();
    // Not getByLabel: the folder tree's own "+" new-subfolder button carries
    // the identical aria-label ("پوشهٔ جدید در ریشه"), and getByLabel matches
    // any aria-labelled element, not only form controls — scoping by role
    // excludes that button, which does not have role=textbox.
    await page.getByRole("textbox", { name: "پوشهٔ جدید در ریشه", exact: true }).fill(FOLDER_NAME);
    await page.getByRole("button", { name: "ساخت", exact: true }).click();
    const tree = page.getByRole("list", { name: "درخت پوشه‌ها" });
    await tree.getByText(FOLDER_NAME).waitFor({ timeout: 10_000 });
    log("folder", `folder «${FOLDER_NAME}» created`);

    await page.locator(`button:has-text("${FILE_NAME}")`).first().click();
    await drawer.getByLabel("پوشه").selectOption({ label: FOLDER_NAME });
    await drawer.getByRole("button", { name: "ذخیره", exact: true }).click();
    await drawer.getByText("تغییرات ذخیره شد.").waitFor({ timeout: 10_000 });
    await drawer.getByRole("button", { name: "بستن", exact: true }).click();

    // Selecting "همهٔ فایل‌ها" then the new folder proves the move is real:
    // the asset must disappear from "root only" and appear under the folder.
    await tree.getByText("ریشه (بدون پوشه)").click();
    await waitDebounce(page);
    const inRootAfterMove = await page
      .locator(`button:has-text("${FILE_NAME}")`)
      .first()
      .isVisible()
      .catch(() => false);
    if (inRootAfterMove) fail("folder", "asset still listed under root after being moved into a folder");
    await tree.getByText(FOLDER_NAME).click();
    await waitDebounce(page);
    await page.locator(`button:has-text("${FILE_NAME}")`).first().waitFor({ timeout: 10_000 });
    log("folder", "asset confirmed moved: absent from root, present inside the new folder");
    await tree.getByText("همهٔ فایل‌ها").click();
    await waitDebounce(page);

    // ======================================================================
    // 3. Soft-delete → trash → restore
    // ======================================================================
    await page.locator(`button:has-text("${FILE_NAME}")`).first().click();
    await drawer.getByRole("button", { name: "انتقال به سطل زباله", exact: true }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
    await waitDebounce(page);
    const inLibraryAfterTrash = await page
      .locator(`button:has-text("${FILE_NAME}")`)
      .first()
      .isVisible()
      .catch(() => false);
    if (inLibraryAfterTrash) fail("trash", "asset still visible in the library after being sent to trash");

    await page.getByRole("button", { name: "سطل زباله", exact: true }).click();
    await waitDebounce(page);
    await page.locator(`button:has-text("${FILE_NAME}")`).first().waitFor({ timeout: 10_000 });
    log("trash", "asset confirmed in the trash view after soft-delete");

    await page
      .locator(`div:has(> button:has-text("${FILE_NAME}"))`)
      .getByRole("button", { name: "بازیابی", exact: true })
      .click();
    await waitDebounce(page);
    const stillInTrash = await page
      .locator(`button:has-text("${FILE_NAME}")`)
      .first()
      .isVisible()
      .catch(() => false);
    if (stillInTrash) fail("trash", "asset still listed in trash after restore");
    await page.getByRole("button", { name: "کتابخانه", exact: true }).click();
    await waitDebounce(page);
    await page.locator(`button:has-text("${FILE_NAME}")`).first().waitFor({ timeout: 10_000 });
    log("trash", "asset confirmed restored back into the live library");

    // ======================================================================
    // 4. Universal Media Picker, exercised from a second app (CRM)
    // ======================================================================
    await goto(page, "/crm/directory");
    await page.getByRole("button", { name: /^افزودن/ }).click();
    // «نام نمایشی» is its own required field (party-form.tsx), not derived
    // from «نام»/«نام خانوادگی» — it must be filled directly, and it is what
    // both the directory list and this script's own search-by-name below
    // actually show/match against.
    await page.getByLabel("نام نمایشی (الزامی)", { exact: true }).fill(PARTY_NAME);
    await page.getByLabel("نام", { exact: true }).first().fill(PARTY_NAME);
    await page.getByLabel("نام خانوادگی", { exact: true }).first().fill("E2E");

    await page.getByRole("button", { name: "انتخاب از کتابخانه", exact: true }).click();
    // The picker's own <h2> title is whatever caller label was passed in
    // (e.g. "تصویر پروفایل"), not a fixed string — so it can't be matched by
    // a hardcoded title. Its search placeholder IS fixed, but `hasText`
    // filters on rendered text content and never sees placeholder attribute
    // text, so identify the dialog via `has:` (a real descendant-locator
    // match) instead of `hasText:` (a text-content string match).
    const picker = page
      .locator('[role="dialog"]')
      .filter({ has: page.getByPlaceholder("جست‌وجو در تصاویر کتابخانه…") });
    await picker.getByPlaceholder("جست‌وجو در تصاویر کتابخانه…").fill(FILE_NAME);
    await waitDebounce(page);
    await picker.locator(`button[title="${FILE_NAME}"]`).click();
    await page.getByRole("button", { name: "تغییر تصویر", exact: true }).waitFor({ timeout: 10_000 });
    log("picker", "CRM party form picked the EXISTING Library asset — no second upload happened");

    await page.getByRole("button", { name: "ذخیره", exact: true }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
    // The directory may already hold plenty of seeded parties, and a fresh
    // row is not guaranteed to land on the first page/sort position — search
    // for it by name, the same way the tag step proved search rather than
    // hoping the new row happens to be visible unfiltered.
    await page.getByLabel("جستجوی اشخاص با نام یا تلفن").fill(PARTY_NAME);
    await waitDebounce(page);
    await page.getByText(PARTY_NAME).first().waitFor({ timeout: 10_000 });
    log("picker", `party «${PARTY_NAME}» saved with the reused Media Library asset as its avatar`);

    // ======================================================================
    // 5. The named permission bug: a menu photo, rendered as a real Cashier
    // ======================================================================
    // The manager moved from /settings/menu to /accounting/menu (issue #844):
    // one permission-aware tab strip — «آیتم‌ها» / «دسته‌ها» / «افزودنی‌ها» /
    // «تاریخچه قیمت» — with add-category as a Dialog and add-item as the
    // right-hand Sheet. Create the category first, on its own tab.
    await goto(page, "/accounting/menu");
    await page.getByRole("tab", { name: "دسته‌ها", exact: true }).click();
    await waitSettled(page);
    await page.getByRole("button", { name: "دسته جدید", exact: true }).click();
    const categoryDialog = page.getByRole("dialog");
    await categoryDialog.getByLabel("نام دسته", { exact: true }).fill(CATEGORY_NAME);
    // The dialog's submit is bare «افزودن»; the header's «افزودن دسته» lives
    // outside the dialog, so the scope keeps the two apart.
    await categoryDialog.getByRole("button", { name: "افزودن", exact: true }).click();
    await waitDebounce(page);
    await page.getByText(CATEGORY_NAME).first().waitFor({ timeout: 10_000 });
    log("permission-setup", `category «${CATEGORY_NAME}» created`);

    await page.getByRole("tab", { name: "آیتم‌ها", exact: true }).click();
    await waitSettled(page);
    // While the Sheet is closed the header's «افزودن آیتم» is the only one;
    // once it opens the same name belongs to the Sheet's submit, so every
    // later click is scoped to the dialog (filtered by a field only it has,
    // which also keeps the image-picker dialog out of the scope).
    await page.getByRole("button", { name: "افزودن آیتم", exact: true }).click();
    const itemSheet = page
      .getByRole("dialog")
      .filter({ has: page.getByLabel("نام آیتم", { exact: true }) });
    await itemSheet.getByLabel("نام آیتم", { exact: true }).fill(ITEM_NAME);
    try {
      // The category SearchableSelect's trigger is a <button> whose
      // *accessible name* is its aria-label «دستهٔ آیتم» — the Field's
      // visible «دسته» label and the «دسته را انتخاب کنید…» placeholder are
      // not what accname computation picks up for a button.
      await itemSheet
        .getByRole("button", { name: "دستهٔ آیتم", exact: true })
        .click({ timeout: 15_000 });
    } catch (err) {
      // Diagnostic-only: this exact step has failed opaquely in CI before
      // (a 30s blind timeout with zero clues) — on any failure here, dump
      // what was actually on the page so the next iteration doesn't have to
      // guess blind again.
      const sheetCount = await itemSheet.count();
      const bodyText = await page.locator("body").innerText().catch(() => "<unreadable>");
      console.error(
        `[e2e-media] DIAGNOSTIC: itemSheet matched ${sheetCount} element(s). ` +
          `Page text (first 2000 chars): ${bodyText.slice(0, 2000)}`,
      );
      throw err;
    }
    // The option list portals outside the Sheet — pick it page-scoped.
    await page.getByRole("option", { name: CATEGORY_NAME, exact: true }).click();
    // The price input's label is «قیمت (<unit>)»; the section wrapping it is
    // aria-labelled «قیمت فروش» and the name field is also a textbox, so
    // match by the unit-suffixed name rather than any قیمت-prefix label.
    await itemSheet.getByRole("textbox", { name: /^قیمت \(/ }).fill("100000");
    await itemSheet.getByRole("button", { name: "انتخاب از کتابخانه", exact: true }).click();
    const itemPicker = page
      .locator('[role="dialog"]')
      .filter({ has: page.getByPlaceholder("جست‌وجو در تصاویر کتابخانه…") });
    await itemPicker.getByPlaceholder("جست‌وجو در تصاویر کتابخانه…").fill(FILE_NAME);
    await waitDebounce(page);
    await itemPicker.locator(`button[title="${FILE_NAME}"]`).click();
    // Selecting closes the picker; the Sheet now shows «تغییر تصویر».
    await itemSheet.getByRole("button", { name: "تغییر تصویر", exact: true }).waitFor({
      timeout: 10_000,
    });
    await itemSheet.getByRole("button", { name: "افزودن آیتم", exact: true }).click();
    // Saving flips the Sheet into edit mode for the new id — close it and
    // assert on the row that landed in the items table.
    await page.keyboard.press("Escape");
    await waitSettled(page);
    await page.getByText(ITEM_NAME).first().waitFor({ timeout: 10_000 });
    log("permission-setup", `menu item «${ITEM_NAME}» created with the Library asset as its photo`);

    // A fresh, unrelated context: a floor-staff PIN login, not the owner's
    // session. This role has menu.view but deliberately NOT media.view
    // (src/lib/permissions.ts) — the exact gap the named bug was about.
    const cashierContext = await browser.newContext(contextOptions);
    // The door names the member before the PIN (a PIN is not an identifier),
    // so pick the seeded Cashier from the same roster the login screen shows.
    const roster = await cashierContext.request.get(
      `${BASE_URL}/api/auth/pin-login/roster?businessSlug=${encodeURIComponent(BUSINESS_SLUG)}`,
    );
    const cashier = ((await roster.json().catch(() => ({}))).employees ?? []).find((e) => e.role === "cashier");
    const pinLogin = await cashierContext.request.post(`${BASE_URL}/api/auth/pin-login`, {
      data: { pin: CASHIER_PIN, employeeId: cashier?.id, businessSlug: BUSINESS_SLUG },
    });
    if (!pinLogin.ok()) {
      fail(
        "permission",
        `Cashier PIN login failed (${pinLogin.status()}): ${await pinLogin.text()} — ` +
          "is scripts/seed.ts's sample Cashier (PIN 1234) present?",
      );
    }
    const pinBody = await pinLogin.json().catch(() => ({}));
    if (pinBody && pinBody.phoneVerification) {
      fail(
        "permission",
        "Cashier PIN login returned a phone-OTP challenge instead of a session " +
          `(${pinBody.phoneVerification}) — this business has phone-OTP enforcement ` +
          "enabled, which the seeded fixture does not expect; this is an environment " +
          "difference, not a Media bug, but it blocks this step from running.",
      );
    }
    log("permission", "Cashier session established via PIN login (no media.view permission)");

    // Collected rather than raced: the POS screen may also request other
    // authorized images (a business logo, another item's photo) through the
    // same route, and any one of them failing is just as real a regression
    // in the same usage-based authorization code path — this asserts on all
    // of them, not just whichever happens to resolve first.
    const mediaFileResponses = [];
    const cashierPage = await cashierContext.newPage();
    cashierPage.on("response", (response) => {
      if (/\/api\/media\/[^/]+\/file(\?|$)/.test(response.url())) {
        mediaFileResponses.push({ url: response.url(), status: response.status() });
      }
    });
    await cashierPage.goto(`${BASE_URL}/accounting/pos`, { waitUntil: "domcontentloaded" });
    await waitSettled(cashierPage);
    // The product grid renders the seeded catalogue first, and this run's
    // photographed item — freshly appended to a freshly appended category —
    // is not guaranteed to be among the initially visible tiles (the grid
    // is long and images are `loading="lazy"`, so an off-screen tile never
    // even issues its request). Search for the item by name, exactly like a
    // real cashier ringing it up would, so ITS tile — the one whose photo
    // exercises the usage-based authorization path — is on screen.
    await cashierPage.getByLabel("جستجوی محصول", { exact: true }).fill(ITEM_NAME);
    await waitDebounce(cashierPage);
    await cashierPage.getByText(ITEM_NAME).first().waitFor({ timeout: 10_000 });
    // Images are `loading="lazy"`; give the now-on-screen tile's photo a
    // moment to fire before deciding nothing arrived.
    await cashierPage.waitForTimeout(1_500);

    if (mediaFileResponses.length === 0) {
      fail(
        "permission",
        "the Cashier's POS screen never requested /api/media/[id]/file for the " +
          `photographed item «${ITEM_NAME}» — the image was not rendered at all, so the ` +
          "permission path this step exists to check was never exercised.",
      );
    }
    const failedResponses = mediaFileResponses.filter((r) => r.status !== 200);
    if (failedResponses.length > 0) {
      fail(
        "permission",
        "the Cashier's own browser received a non-200 response for a menu photo it should " +
          "be authorized to see — this IS the named permission bug (a floor-staff role " +
          `without media.view must still render a menu item's own authorized image): ${JSON.stringify(failedResponses)}`,
      );
    }
    log(
      "permission",
      `REGRESSION CONFIRMED FIXED: Cashier (menu.view, no media.view) received HTTP 200 for ` +
        `${mediaFileResponses.length} authorized image request(s) on the real POS screen`,
    );
    await cashierContext.close();

    // ======================================================================
    // 6. Issue #926 HTTP Range (206 / 416), excludeMime pagination, folder subtree guard, and soft-delete 404
    // ======================================================================
    const assetDbRes = await db.query(
      `SELECT id FROM media_assets WHERE file_name = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [FILE_NAME],
    );
    const uploadedAssetId = assetDbRes.rows[0]?.id;
    if (!uploadedAssetId) fail("range", `could not find uploaded asset ${FILE_NAME} in media_assets`);

    const step6Result = await page.evaluate(
      async ({ assetId, runId }) => {
        const partialRes = await fetch(`/api/media/${assetId}/file`, {
          headers: { Range: "bytes=0-15" },
        });
        const partialBuf = await partialRes.arrayBuffer();
        const badRangeRes = await fetch(`/api/media/${assetId}/file`, {
          headers: { Range: "bytes=99999999-100000000" },
        });

        const svgForm = new FormData();
        svgForm.append(
          "file",
          new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>'], {
            type: "image/svg+xml",
          }),
          `icon-${runId}.svg`,
        );
        const svgUploadRes = await fetch("/api/media", { method: "POST", body: svgForm });
        const svgBody = await svgUploadRes.json();
        const svgId = svgBody.asset?.id;

        const filteredListRes = await fetch("/api/media?kind=image&excludeMime=image/svg%2Bxml&limit=100");
        const filteredListBody = await filteredListRes.json();

        const trashSvgRes = await fetch(`/api/media/${svgId}`, { method: "DELETE" });
        const trashedReadRes = await fetch(`/api/media/${svgId}/file`);

        const makeFolder = async (name, parentId = null) => {
          const r = await fetch("/api/media/folders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, parentId }),
          });
          if (!r.ok) throw new Error(`create folder ${name} failed: ${r.status} ${await r.text()}`);
          return (await r.json()).id;
        };
        let chainParent = null;
        const chainIds = [];
        for (let i = 1; i <= 5; i += 1) {
          chainParent = await makeFolder(`زنجیره-${runId}-${i}`, chainParent);
          chainIds.push(chainParent);
        }
        const branchRoot = await makeFolder(`شاخه-${runId}-1`, null);
        const branchMid = await makeFolder(`شاخه-${runId}-2`, branchRoot);
        await makeFolder(`شاخه-${runId}-3`, branchMid);
        const deepMoveRes = await fetch(`/api/media/folders/${branchRoot}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parentId: chainIds[3] }), // depth 4 + offset 2 + 1 = 7 > MAX_FOLDER_DEPTH (6)
        });

        return {
          partialStatus: partialRes.status,
          partialLength: partialBuf.byteLength,
          nosniff: partialRes.headers.get("x-content-type-options"),
          badRangeStatus: badRangeRes.status,
          svgUploadStatus: svgUploadRes.status,
          hasSvgInFiltered: (filteredListBody.assets ?? []).some((a) => a.mimeType === "image/svg+xml"),
          trashSvgStatus: trashSvgRes.status,
          trashedReadStatus: trashedReadRes.status,
          deepMoveStatus: deepMoveRes.status,
        };
      },
      { assetId: uploadedAssetId, runId: RUN_ID },
    );

    if (step6Result.partialStatus !== 206) {
      fail("range", `expected 206 Partial Content for bytes=0-15, got ${step6Result.partialStatus}`);
    }
    if (step6Result.partialLength !== 16) {
      fail("range", `expected 16 bytes for bytes=0-15, got ${step6Result.partialLength}`);
    }
    if (step6Result.nosniff !== "nosniff") {
      fail("range", `missing X-Content-Type-Options: nosniff header (got ${step6Result.nosniff})`);
    }
    if (step6Result.badRangeStatus !== 416) {
      fail("range", `expected 416 Range Not Satisfiable, got ${step6Result.badRangeStatus}`);
    }
    log("range", "verified 206 Partial Content, Content-Range, nosniff, and 416 Range Not Satisfiable");

    if (step6Result.svgUploadStatus !== 201 || step6Result.hasSvgInFiltered) {
      fail("exclude-mime", `excludeMime check failed: status=${step6Result.svgUploadStatus} hasSvg=${step6Result.hasSvgInFiltered}`);
    }
    log("exclude-mime", "verified server-side excludeMime excludes SVGs accurately");

    if (step6Result.trashSvgStatus !== 200 || step6Result.trashedReadStatus !== 404) {
      fail("trash-404", `expected 200 delete + 404 read on soft-deleted SVG, got ${step6Result.trashSvgStatus} / ${step6Result.trashedReadStatus}`);
    }
    log("trash-404", "confirmed soft-deleted media immediately returns HTTP 404 on /file");

    if (step6Result.deepMoveStatus !== 400) {
      fail("folder-depth", `expected 400 folder_too_deep when moving subtree past MAX_FOLDER_DEPTH, got ${step6Result.deepMoveStatus}`);
    }
    log("folder-depth", "confirmed subtree depth guard blocks over-deep folder moves with HTTP 400");

    // ======================================================================
    // 7. Cross-app Media consumer: Retail Add Product (/accounting/products/new)
    // ======================================================================
    const PRODUCT_NAME = `کالای رسانه‌ای ${RUN_ID}`;
    const origIndRes = await db.query(
      `SELECT industry FROM businesses WHERE slug = $1`,
      [BUSINESS_SLUG],
    );
    const origIndustry = origIndRes.rows[0]?.industry ?? "food_service";
    await db.query(`UPDATE businesses SET industry = 'accessories' WHERE slug = $1`, [BUSINESS_SLUG]);
    let rotatedAssetId;
    try {
      await goto(page, "/accounting/products/new");
      if (!page.url().includes("/accounting/products/new")) {
        fail("retail-product", `expected /accounting/products/new for retail business, got ${page.url()}`);
      }
      // The V20 product studio opens media in its «استودیوی تصاویر محصول» drawer,
      // which wraps the same canonical MediaImageField / MediaGalleryField.
      await page.getByPlaceholder("مثلاً پیراهن مردانه").fill(PRODUCT_NAME);
      await page.getByRole("button", { name: "باز کردن استودیوی تصاویر محصول", exact: true }).click();
      // The V18SlideOver drawer is labelled by its heading («تصویر اصلی و گالری»).
      const mediaStudio = page.getByRole("dialog", { name: "تصویر اصلی و گالری", exact: true });
      await mediaStudio.waitFor({ state: "visible", timeout: 10_000 });
      const coverSection = mediaStudio.getByRole("region", { name: "تصویر اصلی محصول", exact: true });

      // Open the cover picker, not the gallery picker, and select our uploaded image.
      await coverSection.getByRole("button", { name: "انتخاب از کتابخانه", exact: true }).click();
      const coverDialog = page.getByRole("dialog", { name: "تصویر اصلی محصول (اختیاری)", exact: true });
      await coverDialog.waitFor({ state: "visible", timeout: 10_000 });
      await coverDialog.locator(`button[title="${FILE_NAME}"]`).click();
      await coverDialog.waitFor({ state: "hidden", timeout: 10_000 });
      log("retail-product", "selected main product cover image from shared /media picker");

      await coverSection.getByRole("button", { name: "ویرایش / هوش مصنوعی", exact: true }).click();
      const editDrawer = page.getByRole("dialog", { name: FILE_NAME, exact: true });
      await editDrawer.waitFor({ state: "visible", timeout: 10_000 });
      const [rotated] = await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === `/api/media/${uploadedAssetId}/transform` && response.request().method() === "POST",
          { timeout: 15_000 },
        ),
        editDrawer.getByRole("button", { name: "چرخش ۹۰° راست", exact: true }).click(),
      ]);
      const { asset } = await rotated.json();
      const transform = asset?.transformOps?.[0];
      if (rotated.status() !== 201 || !asset?.id || !asset.fileName || asset.id === uploadedAssetId
        || asset.sourceAssetId !== uploadedAssetId || transform?.operation !== "rotate" || transform.params?.degrees !== 90) {
        fail("retail-product", `expected a new 90° rotation of ${uploadedAssetId}, got HTTP ${rotated.status()} ${JSON.stringify(asset ?? null)}`);
      }
      rotatedAssetId = asset.id;

      // The same editor now shows the derived asset and takes its accessible name from that file.
      const rotatedDrawer = page.getByRole("dialog", { name: asset.fileName, exact: true });
      await rotatedDrawer.getByText("نسخهٔ جدید ساخته و به کتابخانه اضافه شد. آن را در فهرست ببینید.", { exact: true }).waitFor({ timeout: 15_000 });
      // Only the heading row applies the asset currently shown; lineage rows have their own buttons.
      await rotatedDrawer.locator("div:has(> h2)").getByRole("button", { name: "استفاده از این نسخه", exact: true }).click();
      await rotatedDrawer.waitFor({ state: "hidden", timeout: 10_000 });
      await mediaStudio.getByRole("button", { name: "انجام شد", exact: true }).click();
      await mediaStudio.waitFor({ state: "hidden", timeout: 10_000 });
      log("retail-product", `transform returned 201 for a 90° rotation (${uploadedAssetId} → ${rotatedAssetId}); explicitly applied the derived cover`);

      // Submit real product creation and confirm success banner
      await page.locator('button[form="product-add-form"]').getByText("ثبت محصول", { exact: true }).click();
      await page.getByRole("status").getByText(/محصول با موفقیت ذخیره شد/).waitFor({ timeout: 15_000 });
      log("retail-product", "saved retail product with selected versioned media asset");
    } finally {
      await db.query(`UPDATE businesses SET industry = $2 WHERE slug = $1`, [BUSINESS_SLUG, origIndustry]);
    }

    const savedItemRes = await db.query(
      `SELECT image_media_id FROM items WHERE name = $1 LIMIT 1`,
      [PRODUCT_NAME],
    );
    const selectedProductMediaId = savedItemRes.rows[0]?.image_media_id;
    if (!selectedProductMediaId || selectedProductMediaId !== rotatedAssetId) {
      fail(
        "retail-product",
        `expected product image_media_id to point at rotated version ${rotatedAssetId}, got ${selectedProductMediaId}`,
      );
    }
    const guardDelete = await page.evaluate(async (id) => {
      const r = await fetch(`/api/media/${id}`, { method: "DELETE" });
      const body = await r.json().catch(() => null);
      return { status: r.status, error: body?.error };
    }, selectedProductMediaId);
    if (guardDelete.status !== 409 || guardDelete.error !== "asset_in_use") {
      fail(
        "retail-product",
        `expected 409 asset_in_use when deleting retail product cover image, got ${JSON.stringify(guardDelete)}`,
      );
    }
    await db.query(`DELETE FROM items WHERE name = $1`, [PRODUCT_NAME]);
    log("retail-product", `confirmed items.image_media_id is ${selectedProductMediaId} and DELETE returns 409 asset_in_use`);

    console.log("\n[e2e-media] ALL STEPS PASSED\n");
  } finally {
    await ownerContext.close();
    await browser.close();
    await new Promise((resolve) => s3Server.close(resolve));
    await db.end();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? `${err.message} (${err.stack?.split("\n")[1]?.trim() ?? ""})` : String(err);
  console.error(msg);
  console.log(`::error title=e2e-media::${msg.replace(/\r?\n/g, " | ")}`);
  process.exitCode = 1;
});
