/**
 * Issue #1080 — local media upload acceptance against an isolated database and
 * a local HTTP object-store fixture. No remote provider or tenant data is used.
 *
 * Covers the gaps the merged hotfixes left open: cancellation mid-write,
 * transient-provider retry, cleanup after provider/transaction failures,
 * concurrent deduplication, tenant and migration-lock boundaries, and the
 * shared-consumer usage guard.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { DEFAULT_MEDIA_CONFIG, type MediaStorageConfig } from "../src/lib/media";
import { MediaStorageBusyError } from "../src/lib/media-errors";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let media: typeof import("../src/lib/media-service");
let config: MediaStorageConfig;

const bizA = { id: "" };
const bizB = { id: "" };

const objects = new Map<string, { bytes: Buffer; contentType: string }>();
const putAttempts = new Map<string, number>();
let retrySuffix: string | null = null;
let retryFailedOnce = false;
let lostResponseSuffix: string | null = null;
let holdSuffix: string | null = null;
let heldPutStored: (() => void) | null = null;

let s3Server: Server;

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function pngOf(size: number, seed = 7): Buffer {
  const bytes = Buffer.alloc(size, seed);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  return bytes;
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function xmlError(res: import("node:http").ServerResponse, status: number, code: string): void {
  const xml = `<?xml version="1.0"?><Error><Code>${code}</Code></Error>`;
  res.writeHead(status, { "content-type": "application/xml", "content-length": String(Buffer.byteLength(xml)) });
  res.end(xml);
}

function bucketKey(req: IncomingMessage): { bucket: string; key: string } {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const raw = url.pathname.replace(/^\/+/, "");
  const slash = raw.indexOf("/");
  return {
    bucket: decodeURIComponent(slash === -1 ? raw : raw.slice(0, slash)),
    key: slash === -1 ? "" : decodeURIComponent(raw.slice(slash + 1)),
  };
}

beforeAll(async () => {
  s3Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        const body = Buffer.concat(chunks);
        const { bucket, key } = bucketKey(req);
        if (bucket !== "media-test") {
          xmlError(res, 404, "NoSuchBucket");
          return;
        }
        if (req.method === "PUT") {
          const attempts = (putAttempts.get(key) ?? 0) + 1;
          putAttempts.set(key, attempts);
          if (retrySuffix && key.endsWith(retrySuffix) && !retryFailedOnce) {
            retryFailedOnce = true;
            xmlError(res, 503, "SlowDown");
            return;
          }
          const contentType = String(req.headers["content-type"] ?? "");
          if (lostResponseSuffix && key.endsWith(lostResponseSuffix)) {
            // The provider received and stored the object, but the client sees a
            // 500 — the exact shape that must trigger compensating cleanup.
            objects.set(key, { bytes: body, contentType });
            xmlError(res, 500, "InternalError");
            return;
          }
          if (holdSuffix && key.endsWith(holdSuffix)) {
            objects.set(key, { bytes: body, contentType });
            heldPutStored?.();
            await new Promise((resolve) => setTimeout(resolve, 300));
            try {
              if (!res.writableEnded && !res.destroyed) {
                res.writeHead(200);
                res.end();
              }
            } catch {
              // The client aborted while the response was held.
            }
            return;
          }
          objects.set(key, { bytes: body, contentType });
          res.writeHead(200);
          res.end();
          return;
        }
        if (req.method === "DELETE") {
          objects.delete(key);
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === "HEAD") {
          const stored = objects.get(key);
          if (!stored) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "content-length": String(stored.bytes.byteLength) });
          res.end();
          return;
        }
        if (req.method === "GET") {
          const stored = objects.get(key);
          if (!stored) {
            xmlError(res, 404, "NoSuchKey");
            return;
          }
          const range = req.headers.range;
          const match = typeof range === "string" ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
          if (match) {
            const start = Number(match[1]);
            const end = Math.min(Number(match[2]), stored.bytes.byteLength - 1);
            const slice = stored.bytes.subarray(start, end + 1);
            res.writeHead(206, {
              "content-length": String(slice.byteLength),
              "content-range": `bytes ${start}-${end}/${stored.bytes.byteLength}`,
            });
            res.end(slice);
            return;
          }
          res.writeHead(200, { "content-length": String(stored.bytes.byteLength) });
          res.end(stored.bytes);
          return;
        }
        xmlError(res, 405, "MethodNotAllowed");
      })();
    });
  });
  await new Promise<void>((resolve) => s3Server.listen(0, "127.0.0.1", resolve));
  const port = (s3Server.address() as AddressInfo).port;

  databaseName = `pos_media_accept_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });
  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  media = await import("../src/lib/media-service");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();

  config = {
    ...DEFAULT_MEDIA_CONFIG,
    enabled: true,
    forcePathStyle: true,
    endpoint: `http://127.0.0.1:${port}`,
    region: "us-east-1",
    bucket: "media-test",
    keyPrefix: "media/",
    accessKeyId: "test-access",
    secretAccessKey: "test-secret",
  };
  await dbLib.withoutTenantScope("test", () => media.saveMediaConfig(config, null));
}, 120_000);

afterAll(async () => {
  await db?.end();
  await dbLib?.getPool().end().catch(() => {});
  await new Promise<void>((resolve) => s3Server?.close(() => resolve()));
  process.env.DATABASE_URL = rootDatabaseUrl;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
});

beforeEach(async () => {
  objects.clear();
  putAttempts.clear();
  retrySuffix = null;
  retryFailedOnce = false;
  lostResponseSuffix = null;
  holdSuffix = null;
  heldPutStored = null;

  await db.query("DELETE FROM item_supplier_return_attachments");
  await db.query("DELETE FROM item_supplier_returns");
  await db.query("DELETE FROM media_review_round_items");
  await db.query("DELETE FROM media_review_rounds");
  await db.query("DELETE FROM petty_cash_operations");
  await db.query("DELETE FROM petty_cash_funds");
  await db.query("DELETE FROM media_assets");
  await db.query("DELETE FROM media_folders");
  await db.query("DELETE FROM employees");
  await db.query("DELETE FROM users");
  await db.query("DELETE FROM financial_accounts");
  await db.query("DELETE FROM accounts");
  await db.query("DELETE FROM locations");
  await db.query("DELETE FROM businesses");
  await db.query("UPDATE platform_media_config SET migration_state = 'completed' WHERE id = true");

  const rows = await db.query<{ id: string }>(
    `INSERT INTO businesses (name, slug) VALUES ('Media A', $1), ('Media B', $2) RETURNING id`,
    [`media-a-${randomUUID().slice(0, 8)}`, `media-b-${randomUUID().slice(0, 8)}`],
  );
  bizA.id = rows.rows[0].id;
  bizB.id = rows.rows[1].id;
});

function scoped<T>(businessId: string, run: () => Promise<T>): Promise<T> {
  return dbLib.withTenant(businessId, run);
}

describe("media upload acceptance — local fixture", () => {
  it("round-trips buffered and streamed uploads, Persian names, content type and byte-range reads", async () => {
    const bytes = pngOf(512);
    const asset = await scoped(bizA.id, () =>
      media.storeMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "تست-تصویر.png",
        mimeType: "image/png",
        bytes,
        sha256: sha256(bytes),
      }),
    );
    const key = [...objects.keys()].find((item) => item.includes(asset.id))!;
    expect(key.startsWith(`media/${bizA.id}/${asset.id}/`)).toBe(true);
    expect(objects.get(key)?.contentType).toBe("image/png");
    expect(key.endsWith("/تست-تصویر.png")).toBe(true);

    const read = await scoped(bizA.id, () => media.readMediaObject(bizA.id, asset.id, config));
    expect(read?.bytes.equals(bytes)).toBe(true);

    const streamed = await scoped(bizA.id, () =>
      media.streamMediaObject(bizA.id, key, config, { range: { start: 10, end: 59 } }),
    );
    expect(streamed?.status).toBe(206);
    expect((await readAll(streamed!.stream)).equals(bytes.subarray(10, 60))).toBe(true);

    const dir = await mkdtemp(path.join(os.tmpdir(), "media-stream-upload-"));
    const filePath = path.join(dir, "big.png");
    const big = pngOf(1_200_000);
    await writeFile(filePath, big);
    try {
      const streamedAsset = await scoped(bizA.id, () =>
        media.storeMediaAsset({
          businessId: bizA.id,
          userId: null,
          config,
          kind: "image",
          fileName: "streamed.png",
          mimeType: "image/png",
          filePath,
          byteSize: big.byteLength,
          sha256: sha256(big),
        }),
      );
      const streamedKey = [...objects.keys()].find((item) => item.includes(streamedAsset.id))!;
      expect(objects.get(streamedKey)?.bytes.equals(big)).toBe(true);
      expect(objects.get(streamedKey)?.contentType).toBe("image/png");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("aborts an in-flight provider write promptly, removes staged bytes and inserts no row", async () => {
    const bytes = pngOf(256);
    holdSuffix = "/cancel.png";
    const started = new Promise<void>((resolve) => {
      heldPutStored = resolve;
    });
    const controller = new AbortController();
    const pending = scoped(bizA.id, () =>
      media.dedupeOrStoreMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "cancel.png",
        mimeType: "image/png",
        bytes,
        sha256: sha256(bytes),
        signal: controller.signal,
      }),
    );
    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(objects.size).toBe(0);
    const { rows } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM media_assets WHERE business_id = $1 AND sha256 = $2",
      [bizA.id, sha256(bytes)],
    );
    expect(rows[0].count).toBe("0");
  });

  it("retries a transient provider failure and stores exactly once", async () => {
    const bytes = pngOf(300, 3);
    retrySuffix = "/retry.png";
    const result = await scoped(bizA.id, () =>
      media.dedupeOrStoreMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "retry.png",
        mimeType: "image/png",
        bytes,
        sha256: sha256(bytes),
      }),
    );
    expect(result.action).toBe("created");
    const key = [...objects.keys()].find((item) => item.includes(result.asset.id))!;
    expect(putAttempts.get(key)).toBe(2);
    expect(objects.get(key)?.bytes.equals(bytes)).toBe(true);
    const { rows } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM media_assets WHERE business_id = $1 AND sha256 = $2",
      [bizA.id, sha256(bytes)],
    );
    expect(rows[0].count).toBe("1");
  });

  it("cleans the object when the provider stored bytes but returned an error", async () => {
    const bytes = pngOf(400, 5);
    lostResponseSuffix = "/lost-response.png";
    await expect(
      scoped(bizA.id, () =>
        media.dedupeOrStoreMediaAsset({
          businessId: bizA.id,
          userId: null,
          config,
          kind: "image",
          fileName: "lost-response.png",
          mimeType: "image/png",
          bytes,
          sha256: sha256(bytes),
        }),
      ),
    ).rejects.toMatchObject({ status: 500, providerCode: "InternalError" });

    expect(objects.size).toBe(0);
    const { rows } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM media_assets WHERE business_id = $1 AND sha256 = $2",
      [bizA.id, sha256(bytes)],
    );
    expect(rows[0].count).toBe("0");
  });

  it("cleans the uploaded object when the metadata transaction fails", async () => {
    const bytes = pngOf(450, 8);
    await db.query(`
      CREATE OR REPLACE FUNCTION test_fail_media_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.file_name = 'trigger-fail.png' THEN
          RAISE EXCEPTION 'forced_insert_failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_fail_media_insert_trigger
        BEFORE INSERT ON media_assets
        FOR EACH ROW EXECUTE FUNCTION test_fail_media_insert();
    `);
    try {
      await expect(
        scoped(bizA.id, () =>
          media.dedupeOrStoreMediaAsset({
            businessId: bizA.id,
            userId: null,
            config,
            kind: "image",
            fileName: "trigger-fail.png",
            mimeType: "image/png",
            bytes,
            sha256: sha256(bytes),
          }),
        ),
      ).rejects.toThrow("forced_insert_failure");
    } finally {
      await db.query("DROP TRIGGER IF EXISTS test_fail_media_insert_trigger ON media_assets");
      await db.query("DROP FUNCTION IF EXISTS test_fail_media_insert()");
    }

    expect(objects.size).toBe(0);
    const { rows } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM media_assets WHERE business_id = $1 AND sha256 = $2",
      [bizA.id, sha256(bytes)],
    );
    expect(rows[0].count).toBe("0");
  });

  it("serializes concurrent identical uploads to one row and one surviving object", async () => {
    const bytes = pngOf(540, 11);
    const hash = sha256(bytes);
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        scoped(bizA.id, () =>
          media.dedupeOrStoreMediaAsset({
            businessId: bizA.id,
            userId: null,
            config,
            kind: "image",
            fileName: `race-${index}.png`,
            mimeType: "image/png",
            bytes,
            sha256: hash,
            onDuplicate: "reuse",
          }),
        ),
      ),
    );
    expect(new Set(results.map((result) => result.asset.id)).size).toBe(1);
    expect(results.filter((result) => !result.reused)).toHaveLength(1);
    expect(results.filter((result) => result.reused)).toHaveLength(3);
    const { rows } = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM media_assets WHERE business_id = $1 AND sha256 = $2",
      [bizA.id, hash],
    );
    expect(rows[0].count).toBe("1");
    expect(objects.size).toBe(1);
  });

  it("keeps every tenant object and row inaccessible from another business", async () => {
    const bytes = pngOf(600, 13);
    const asset = await scoped(bizA.id, () =>
      media.storeMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "tenant-a.png",
        mimeType: "image/png",
        bytes,
        sha256: sha256(bytes),
      }),
    );
    const active = await scoped(bizA.id, () => media.getActiveMediaAssetWithStorageKey(bizA.id, asset.id));
    expect(active).not.toBeNull();

    expect(await scoped(bizB.id, () => media.readMediaObject(bizB.id, asset.id, config))).toBeNull();
    expect(await scoped(bizB.id, () => media.streamMediaObject(bizB.id, active!.storageKey, config))).toBeNull();
    expect(await scoped(bizB.id, () => media.deleteMediaAsset(bizB.id, asset.id, config))).toBe(false);

    const foreignFolder = await db.query<{ id: string }>(
      "INSERT INTO media_folders (business_id, name) VALUES ($1, 'B folder') RETURNING id",
      [bizB.id],
    );
    await expect(
      scoped(bizA.id, () =>
        media.storeMediaAsset({
          businessId: bizA.id,
          userId: null,
          config,
          kind: "image",
          fileName: "cross-folder.png",
          mimeType: "image/png",
          bytes: pngOf(120, 14),
          sha256: sha256(pngOf(120, 14)),
          folderId: foreignFolder.rows[0].id,
        }),
      ),
    ).rejects.toBeInstanceOf(media.MediaFolderNotFoundError);

    expect(objects.size).toBe(1);
    expect(await scoped(bizA.id, () => media.getMediaAsset(bizA.id, asset.id))).not.toBeNull();
  });

  it("coordinates uploads with the migration lock and recovers from a stale migrating state", async () => {
    const lock = await db.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked",
      ["biza-miz:media-storage-migration"],
    );
    expect(lock.rows[0].locked).toBe(true);
    try {
      await expect(media.isMediaMigrationLockHeld()).resolves.toBe(true);
      const bytes = pngOf(640, 15);
      await expect(
        scoped(bizA.id, () =>
          media.dedupeOrStoreMediaAsset({
            businessId: bizA.id,
            userId: null,
            config,
            kind: "image",
            fileName: "blocked.png",
            mimeType: "image/png",
            bytes,
            sha256: sha256(bytes),
          }),
        ),
      ).rejects.toBeInstanceOf(MediaStorageBusyError);
      expect(objects.size).toBe(0);
    } finally {
      await db.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [
        "biza-miz:media-storage-migration",
      ]);
    }
    await expect(media.isMediaMigrationLockHeld()).resolves.toBe(false);

    await db.query("UPDATE platform_media_config SET migration_state = 'migrating' WHERE id = true");
    const bytes = pngOf(641, 16);
    const result = await scoped(bizA.id, () =>
      media.dedupeOrStoreMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "after-crash.png",
        mimeType: "image/png",
        bytes,
        sha256: sha256(bytes),
      }),
    );
    expect(result.action).toBe("created");
    expect(objects.size).toBe(1);
  });

  it("surfaces shared-consumer references and protects supplier-return attachments from deletion", async () => {
    const bytes = pngOf(720, 17);
    const asset = await scoped(bizA.id, () =>
      media.storeMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "document",
        fileName: "return-proof.pdf",
        mimeType: "application/pdf",
        bytes: Buffer.concat([Buffer.from("%PDF-1.7"), bytes]),
        sha256: sha256(Buffer.concat([Buffer.from("%PDF-1.7"), bytes])),
      }),
    );
    const location = await db.query<{ id: string }>(
      "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
      [bizA.id],
    );
    const supplierReturn = await db.query<{ id: string }>(
      `INSERT INTO item_supplier_returns
         (business_id, location_id, settlement_method, reason, idempotency_key, return_number)
       VALUES ($1, $2, 'cash', 'damaged', $3, 1) RETURNING id`,
      [bizA.id, location.rows[0].id, `return-${randomUUID()}`],
    );
    await db.query(
      `INSERT INTO item_supplier_return_attachments (business_id, return_id, media_asset_id)
       VALUES ($1, $2, $3)`,
      [bizA.id, supplierReturn.rows[0].id, asset.id],
    );

    const usage = await scoped(bizA.id, () => media.getMediaAssetUsage(asset.id));
    expect(usage.supplierReturns).toEqual([
      expect.objectContaining({ id: supplierReturn.rows[0].id, name: "حوالهٔ بازگشت 1" }),
    ]);
    expect(usage.protectedItems).toContainEqual(
      expect.objectContaining({ kind: "supplier_return_attachment", id: supplierReturn.rows[0].id }),
    );
    expect(media.mediaAssetUsageIsEmpty(usage)).toBe(false);
    await expect(scoped(bizA.id, () => media.softDeleteMediaAsset(bizA.id, asset.id))).rejects.toBeInstanceOf(
      media.MediaAssetProtectedError,
    );
    await expect(scoped(bizA.id, () => media.deleteMediaAsset(bizA.id, asset.id, config))).rejects.toBeInstanceOf(
      media.MediaAssetProtectedError,
    );
    expect(objects.size).toBe(1);

    // Detaching the record's own link makes the file deletable again.
    await db.query("DELETE FROM item_supplier_return_attachments WHERE return_id = $1", [supplierReturn.rows[0].id]);
    const cleared = await scoped(bizA.id, () => media.getMediaAssetUsage(asset.id));
    expect(cleared.supplierReturns).toEqual([]);
    expect(await scoped(bizA.id, () => media.softDeleteMediaAsset(bizA.id, asset.id))).toBe(true);
  });

  it("reports petty-cash receipts and review-round assets as usage", async () => {
    const receiptBytes = pngOf(760, 18);
    const receipt = await scoped(bizA.id, () =>
      media.storeMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "petty-receipt.png",
        mimeType: "image/png",
        bytes: receiptBytes,
        sha256: sha256(receiptBytes),
      }),
    );
    const location = await db.query<{ id: string }>(
      "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
      [bizA.id],
    );
    const custodian = await db.query<{ id: string }>(
      `INSERT INTO users (business_id, location_id, role, full_name, pin_hash)
       VALUES ($1, $2, 'cashier', 'Custodian', 'x') RETURNING id`,
      [bizA.id, location.rows[0].id],
    );
    await db.query("INSERT INTO employees (business_id, id) VALUES ($1, $2)", [bizA.id, custodian.rows[0].id]);
    const [bankGl, pettyGl, categoryAccount] = await Promise.all(
      [
        ["1110", "Bank", "asset"],
        ["1130", "Petty", "asset"],
        ["6100", "Costs", "expense"],
      ].map(async ([code, name, type]) =>
        (await db.query<{ id: string }>(
          "INSERT INTO accounts (business_id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING id",
          [bizA.id, code, name, type],
        )).rows[0].id,
      ),
    );
    const funding = await db.query<{ id: string }>(
      `INSERT INTO financial_accounts (business_id, kind, name, gl_account_id, currency_code)
       VALUES ($1, 'bank', 'Bank', $2, 'IRR') RETURNING id`,
      [bizA.id, bankGl],
    );
    const fundAccount = await db.query<{ id: string }>(
      `INSERT INTO financial_accounts (business_id, location_id, kind, name, gl_account_id, currency_code)
       VALUES ($1, $2, 'petty_cash', 'Petty', $3, 'IRR') RETURNING id`,
      [bizA.id, location.rows[0].id, pettyGl],
    );
    const fund = await db.query<{ id: string }>(
      `INSERT INTO petty_cash_funds
         (business_id, account_id, funding_account_id, location_id, custodian_id, ceiling, policy,
          category_account_ids, approval_roles)
       VALUES ($1, $2, $3, $4, $5, 5000, 'fixed', ARRAY[$6::uuid], ARRAY['owner'])
       RETURNING id`,
      [bizA.id, fundAccount.rows[0].id, funding.rows[0].id, location.rows[0].id, custodian.rows[0].id, categoryAccount],
    );
    await db.query(
      `INSERT INTO petty_cash_operations
         (business_id, fund_id, kind, status, business_date, amount, note, category_account_id,
          receipt_asset_id, receipt_file_name, actor_id, idempotency_key, request_hash)
       VALUES ($1, $2, 'submit', 'pending', CURRENT_DATE, 1000, 'کرایه', $3, $4, 'petty-receipt.png', $5, 'op-1', 'hash')`,
      [bizA.id, fund.rows[0].id, categoryAccount, receipt.id, custodian.rows[0].id],
    );
    const receiptUsage = await scoped(bizA.id, () => media.getMediaAssetUsage(receipt.id));
    expect(receiptUsage.pettyCash).toEqual([
      expect.objectContaining({ name: "عملیات تنخواه: کرایه" }),
    ]);
    expect(media.mediaAssetUsageIsEmpty(receiptUsage)).toBe(false);

    const roundBytes = pngOf(800, 19);
    const roundAsset = await scoped(bizA.id, () =>
      media.storeMediaAsset({
        businessId: bizA.id,
        userId: null,
        config,
        kind: "image",
        fileName: "round-art.png",
        mimeType: "image/png",
        bytes: roundBytes,
        sha256: sha256(roundBytes),
      }),
    );
    const round = await db.query<{ id: string }>(
      "INSERT INTO media_review_rounds (business_id, title) VALUES ($1, 'کمپین بهاره') RETURNING id",
      [bizA.id],
    );
    await db.query(
      "INSERT INTO media_review_round_items (round_id, asset_id, business_id) VALUES ($1, $2, $3)",
      [round.rows[0].id, roundAsset.id, bizA.id],
    );
    const roundUsage = await scoped(bizA.id, () => media.getMediaAssetUsage(roundAsset.id));
    expect(roundUsage.reviewRounds).toEqual([
      expect.objectContaining({ id: round.rows[0].id, name: "کمپین بهاره" }),
    ]);
    expect(media.mediaAssetUsageIsEmpty(roundUsage)).toBe(false);
  });
});
