/**
 * Issue #1592 — the approved-manifest gate for a production archive batch.
 *
 * The planner decides which duplicate rows are *safe* to archive. That is not
 * the same as "approved to archive": an owner approves an exact list, with a
 * hash, at a point in time. This module turns that list into a gate:
 *
 *  - the CSV the owner signed is parsed (RFC 4180 — product names contain
 *    commas) and its raw bytes are hashed;
 *  - the hash and the expected row count must match;
 *  - every approved id must be present, with the same SKU and kind, and be
 *    either `archive` (to do now) or `already_archived` (idempotent rerun);
 *  - **no** plan outside the manifest may be in `archive` state — otherwise a
 *    duplicate created after approval would ride along with the batch.
 *
 * Anything unexpected aborts before a single row is written. Pure: no database,
 * no filesystem, no clock.
 */
import { createHash } from "node:crypto";
import type { OrphanPlan } from "./duplicate-items-resolution";

export class ApprovedManifestError extends Error {
  constructor(
    readonly code:
      | "manifest_hash_mismatch"
      | "manifest_count_mismatch"
      | "manifest_invalid"
      | "manifest_duplicate_id"
      | "manifest_missing_column",
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ApprovedManifestError";
  }
}

export interface ApprovedManifestEntry {
  itemId: string;
  sku: string;
  kind: string;
}

export interface ApprovedManifest {
  /** Lower-case hex of the CSV bytes the owner approved. */
  hash: string;
  /** Exactly the approved rows, keyed by local item id. */
  entries: ReadonlyMap<string, ApprovedManifestEntry>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

/** Parse RFC 4180 CSV into rows. Handles quotes, escaped quotes, commas and newlines inside fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((candidate) => candidate.some((value) => value.trim() !== ""));
}

/**
 * Validate and parse the approved manifest.
 *
 * `csv` is the exact byte sequence the owner approved: the hash is computed
 * here, so re-formatting the file after approval fails loudly.
 */
export function parseApprovedManifest(input: {
  csv: Buffer | string;
  expectedSha256: string;
  expectedCount: number;
}): ApprovedManifest {
  if (!SHA256_RE.test(input.expectedSha256)) {
    throw new ApprovedManifestError("manifest_invalid", "expected sha256 must be 64 hex characters");
  }
  if (!Number.isInteger(input.expectedCount) || input.expectedCount <= 0) {
    throw new ApprovedManifestError("manifest_invalid", "expected count must be a positive integer");
  }
  const bytes = Buffer.isBuffer(input.csv) ? input.csv : Buffer.from(input.csv, "utf8");
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== input.expectedSha256.toLowerCase()) {
    throw new ApprovedManifestError(
      "manifest_hash_mismatch",
      `approved sha256 ${input.expectedSha256.toLowerCase()} but the file hashes to ${hash}`,
    );
  }

  const rows = parseCsv(bytes.toString("utf8"));
  if (rows.length < 2) throw new ApprovedManifestError("manifest_invalid", "the manifest has no data rows");
  const header = rows[0].map((cell) => cell.trim());
  const idColumn = header.indexOf("orphan_item");
  const skuColumn = header.indexOf("sku");
  const kindColumn = header.indexOf("kind");
  if (idColumn < 0) throw new ApprovedManifestError("manifest_missing_column", "orphan_item");
  if (skuColumn < 0) throw new ApprovedManifestError("manifest_missing_column", "sku");
  if (kindColumn < 0) throw new ApprovedManifestError("manifest_missing_column", "kind");

  const entries = new Map<string, ApprovedManifestEntry>();
  for (const row of rows.slice(1)) {
    const itemId = (row[idColumn] ?? "").trim();
    const sku = (row[skuColumn] ?? "").trim();
    const kind = (row[kindColumn] ?? "").trim();
    if (!UUID_RE.test(itemId)) {
      throw new ApprovedManifestError("manifest_invalid", `row has an invalid item id: ${itemId || "(empty)"}`);
    }
    if (!sku) throw new ApprovedManifestError("manifest_invalid", `row ${itemId} has no SKU`);
    if (!kind) throw new ApprovedManifestError("manifest_invalid", `row ${itemId} has no kind`);
    if (entries.has(itemId)) {
      throw new ApprovedManifestError("manifest_duplicate_id", itemId);
    }
    entries.set(itemId, { itemId, sku, kind });
  }
  if (entries.size !== input.expectedCount) {
    throw new ApprovedManifestError(
      "manifest_count_mismatch",
      `expected ${input.expectedCount} rows but the manifest has ${entries.size}`,
    );
  }
  return { hash, entries };
}

export interface ApprovedSelection {
  /** Approved ids the planner still marks safe to archive. */
  approved: OrphanPlan[];
  /** Approved ids already archived by this workflow (idempotent rerun). */
  alreadyArchived: OrphanPlan[];
  /** Everything that must abort the run, before any write. */
  issues: string[];
}

/**
 * Intersect the planner's plans with the approved manifest.
 *
 * The returned `issues` are fatal: the caller must abort before archiving when
 * it is non-empty. `unexpected_archive_candidate` is the important one — it
 * means the planner would archive a row the owner did not approve.
 */
export function selectApprovedPlans(
  plans: readonly OrphanPlan[],
  manifest: ApprovedManifest,
): ApprovedSelection {
  const byId = new Map(plans.map((plan) => [plan.orphanItemId, plan]));
  const approved: OrphanPlan[] = [];
  const alreadyArchived: OrphanPlan[] = [];
  const issues: string[] = [];

  for (const entry of manifest.entries.values()) {
    const plan = byId.get(entry.itemId);
    if (!plan) {
      issues.push(`approved_id_missing:${entry.itemId}`);
      continue;
    }
    if (plan.sku !== entry.sku) issues.push(`approved_sku_mismatch:${entry.itemId}`);
    if (plan.kind !== entry.kind) issues.push(`approved_kind_mismatch:${entry.itemId}`);
    if (plan.status === "blocked") {
      issues.push(`approved_blocked:${entry.itemId}:${plan.blockers.join(",")}`);
      continue;
    }
    if (plan.status === "archive") approved.push(plan);
    else alreadyArchived.push(plan);
  }

  for (const plan of plans) {
    if (manifest.entries.has(plan.orphanItemId)) continue;
    if (plan.status === "archive") {
      issues.push(`unexpected_archive_candidate:${plan.orphanItemId}:${plan.sku}`);
    }
  }

  if (approved.length + alreadyArchived.length !== manifest.entries.size) {
    issues.push(`approved_count_mismatch:${approved.length + alreadyArchived.length}/${manifest.entries.size}`);
  }
  return { approved, alreadyArchived, issues };
}
