import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ApprovedManifestError,
  parseApprovedManifest,
  parseCsv,
  selectApprovedPlans,
} from "./duplicate-items-approved-manifest";
import type { OrphanPlan } from "./duplicate-items-resolution";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

function csv(rows: string[], header = "sku,orphan_item,orphan_name,kind"): string {
  return [header, ...rows].join("\n") + "\n";
}

function sha(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function manifest(text: string, count = 1, hash = sha(text)) {
  return parseApprovedManifest({ csv: Buffer.from(text, "utf8"), expectedSha256: hash, expectedCount: count });
}

function plan(overrides: Partial<OrphanPlan> = {}): OrphanPlan {
  return {
    kind: "historical_duplicate_candidate",
    sku: "zza1",
    orphanItemId: ID_A,
    orphanName: "کرم",
    orphanQuantity: "0",
    orphanCreatedAt: "2026-08-26T08:00:00.000Z",
    twinItemId: "twin-1",
    twinName: "کرم",
    twinQuantity: "2",
    status: "archive",
    blockers: [],
    references: [],
    daysApart: 34,
    ...overrides,
  };
}

describe("parseCsv", () => {
  it("handles quoted commas, escaped quotes and CRLF", () => {
    const rows = parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n"line\nbreak",z\r\n');
    expect(rows).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
      ["line\nbreak", "z"],
    ]);
  });
});

describe("parseApprovedManifest", () => {
  it("accepts the exact approved bytes and keeps the approved ids", () => {
    const text = csv([`zza1,${ID_A},"کرم, مرطوب‌کننده",historical_duplicate_candidate`]);
    const parsed = manifest(text);
    expect(parsed.hash).toBe(sha(text));
    expect([...parsed.entries.keys()]).toEqual([ID_A]);
    expect(parsed.entries.get(ID_A)).toMatchObject({ sku: "zza1", kind: "historical_duplicate_candidate" });
  });

  it("refuses a file whose bytes changed after approval", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    expect(() => manifest(text, 1, sha(text).replace(/^./, (c) => (c === "0" ? "1" : "0")))).toThrowError(
      /manifest_hash_mismatch/,
    );
  });

  it("refuses a count that does not match the approved number", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    expect(() => manifest(text, 2)).toThrowError(/manifest_count_mismatch/);
  });

  it("refuses duplicate ids, a missing column and a non-uuid id", () => {
    const dup = csv([
      `zza1,${ID_A},کرم,historical_duplicate_candidate`,
      `zza1,${ID_A},کرم,historical_duplicate_candidate`,
    ]);
    expect(() => manifest(dup, 2)).toThrowError(/manifest_duplicate_id/);
    expect(() => manifest(csv([`zza1,${ID_A},کرم`], "sku,orphan_item"), 1)).toThrowError(
      /manifest_missing_column/,
    );
    expect(() => manifest(csv(["zza1,not-a-uuid,کرم,historical_duplicate_candidate"]), 1)).toThrowError(
      /manifest_invalid/,
    );
  });

  it("exposes a typed error code for the caller", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    try {
      manifest(text, 1, "0".repeat(64));
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApprovedManifestError);
      expect((error as ApprovedManifestError).code).toBe("manifest_hash_mismatch");
    }
  });
});

describe("selectApprovedPlans", () => {
  it("selects exactly the approved archive row and reports nothing else", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    const selection = selectApprovedPlans([plan()], manifest(text));
    expect(selection.issues).toEqual([]);
    expect(selection.approved.map((row) => row.orphanItemId)).toEqual([ID_A]);
    expect(selection.alreadyArchived).toEqual([]);
  });

  it("aborts when a plan outside the manifest would be archived", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    const selection = selectApprovedPlans(
      [plan(), plan({ orphanItemId: ID_B, sku: "zza2" })],
      manifest(text),
    );
    expect(selection.approved.map((row) => row.orphanItemId)).toEqual([ID_A]);
    expect(selection.issues).toContain(`unexpected_archive_candidate:${ID_B}:zza2`);
  });

  it("aborts when an approved id is missing, blocked, or has a different sku/kind", () => {
    const text = csv([
      `zza1,${ID_A},کرم,historical_duplicate_candidate`,
      `zza2,${ID_B},کرم,historical_duplicate_candidate`,
    ]);
    const missing = selectApprovedPlans([plan()], manifest(text, 2));
    expect(missing.issues).toEqual(expect.arrayContaining([`approved_id_missing:${ID_B}`]));

    const blocked = selectApprovedPlans(
      [plan(), plan({ orphanItemId: ID_B, sku: "zza2", status: "blocked", blockers: ["nonzero_stock"] })],
      manifest(text, 2),
    );
    expect(blocked.issues).toContain(`approved_blocked:${ID_B}:nonzero_stock`);

    const changed = selectApprovedPlans([plan({ sku: "other" })], manifest(text, 2));
    expect(changed.issues).toEqual(expect.arrayContaining([`approved_sku_mismatch:${ID_A}`]));
  });

  it("is idempotent: an already archived approved row is not work and not an error", () => {
    const text = csv([`zza1,${ID_A},کرم,historical_duplicate_candidate`]);
    const selection = selectApprovedPlans([plan({ status: "already_archived" })], manifest(text));
    expect(selection.issues).toEqual([]);
    expect(selection.approved).toEqual([]);
    expect(selection.alreadyArchived.map((row) => row.orphanItemId)).toEqual([ID_A]);
  });
});
