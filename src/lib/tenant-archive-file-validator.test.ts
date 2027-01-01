import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TENANT_ARCHIVE_MAGIC,
  buildTenantArchive,
  serializeTenantArchive,
} from "./tenant-archive";
import { validateTenantArchiveFile } from "./tenant-archive-file-validator";
import type { TenantExportTable } from "./tenant-export";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const ALLOWED = new Set(["accounts", "orders"]);
const dirs: string[] = [];

async function writeTemp(content: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tenant-archive-validator-"));
  dirs.push(dir);
  const file = path.join(dir, "archive.json");
  await fs.writeFile(file, content);
  return file;
}

function validArchive(rows = 2) {
  const tables: TenantExportTable[] = [
    {
      name: "accounts",
      columns: ["id", "name", "parent_id"],
      rows: Array.from({ length: rows }, (_, index) => ({
        id: `a${index}`,
        name: `Account ${index} — صندوق`,
        parent_id: index === 0 ? null : "a0",
      })),
    },
  ];
  return serializeTenantArchive(
    buildTenantArchive({
      businessId: BUSINESS,
      capturedAt: new Date("2026-10-01T00:00:00.000Z"),
      schemaVersion: 268,
      tables,
    }),
  );
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe("validateTenantArchiveFile", () => {
  it("accepts a streamed archive and counts its tables", async () => {
    const file = await writeTemp(validArchive(1200));
    await expect(
      validateTenantArchiveFile(file, { allowedTables: ALLOWED, businessId: BUSINESS, maxSchemaVersion: 268 }),
    ).resolves.toEqual({ ok: true, tables: 1, schemaVersion: 268 });
  });

  it("accepts row fields before the table columns declaration", async () => {
    const archive = `{"magic":"${TENANT_ARCHIVE_MAGIC}","version":1,"businessId":"${BUSINESS}","capturedAt":"2026-10-01T00:00:00.000Z","schemaVersion":268,"tables":[{"name":"accounts","rows":[{"id":"a1"}],"columns":["id"]}]}`;
    const file = await writeTemp(archive);
    await expect(validateTenantArchiveFile(file, { allowedTables: ALLOWED, businessId: BUSINESS })).resolves.toEqual({
      ok: true, tables: 1, schemaVersion: 268,
    });
  });

  it("matches JSON escape decoding, decoded duplicate keys, and property order", async () => {
    const prefix = `{"magic":"${TENANT_ARCHIVE_MAGIC}","version":1,"businessId":"${BUSINESS}","capturedAt":"2026-10-01T00:00:00.000Z","schemaVersion":268,"tables":[{"name":"accounts","rows":[{"id":"a1"}],"columns":["id"]}]}`;
    const valid = await writeTemp(prefix);
    expect(await validateTenantArchiveFile(valid, { allowedTables: ALLOWED, businessId: BUSINESS })).toEqual({
      ok: true, tables: 1, schemaVersion: 268,
    });

    const duplicateDecodedKey = await writeTemp(prefix.replace('{\"id\":\"a1\"}', '{\"id\":\"a1\",\"i\\u0064\":\"a2\"}'));
    expect(await validateTenantArchiveFile(duplicateDecodedKey, { allowedTables: ALLOWED })).toEqual({
      ok: false, error: "archive_row_columns_mismatch",
    });

    const escapedKey = await writeTemp(prefix.replace('{\"id\":\"a1\"}', '{\"i\\u0064\":\"a1\"}'));
    expect(await validateTenantArchiveFile(escapedKey, { allowedTables: ALLOWED })).toEqual({
      ok: true, tables: 1, schemaVersion: 268,
    });
  });

  it("preserves parseTenantArchive's structural rejections", async () => {
    const file = await writeTemp(validArchive());
    expect(
      await validateTenantArchiveFile(file, { allowedTables: ALLOWED, businessId: "other" }),
    ).toEqual({ ok: false, error: "archive_business_mismatch" });
    expect(
      await validateTenantArchiveFile(file, { allowedTables: new Set(), businessId: BUSINESS }),
    ).toEqual({ ok: false, error: "archive_table_not_allowed:accounts" });
    expect(
      await validateTenantArchiveFile(file, { allowedTables: ALLOWED, businessId: BUSINESS, maxSchemaVersion: 267 }),
    ).toEqual({ ok: false, error: "archive_schema_newer_than_installation" });

    const tampered = validArchive().replace('"name":"Account 0 — صندوق"', '"unexpected":"x"');
    const badRow = await writeTemp(tampered);
    expect(await validateTenantArchiveFile(badRow, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_row_columns_mismatch",
    });

    const wrongMagic = await writeTemp(validArchive().replace(TENANT_ARCHIVE_MAGIC, "POSTARC0"));
    expect(await validateTenantArchiveFile(wrongMagic, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_magic_invalid",
    });

    const empty = await writeTemp("");
    expect(await validateTenantArchiveFile(empty, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_empty",
    });

    const broken = await writeTemp(validArchive().slice(0, -10));
    expect(await validateTenantArchiveFile(broken, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_not_json",
    });

    const array = await writeTemp("[]");
    expect(await validateTenantArchiveFile(array, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_not_object",
    });

    const noTables = await writeTemp(
      JSON.stringify({
        magic: TENANT_ARCHIVE_MAGIC,
        version: 1,
        businessId: BUSINESS,
        capturedAt: "2026-10-01T00:00:00.000Z",
        schemaVersion: 268,
        tables: [],
      }),
    );
    expect(await validateTenantArchiveFile(noTables, { allowedTables: ALLOWED })).toEqual({
      ok: false,
      error: "archive_tables_missing",
    });
  });
});
