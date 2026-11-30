/**
 * Archive duplicate product rows in one business's `items`. A DRY RUN unless
 * `--apply` is given.
 *
 * Run `scripts/report-duplicate-items.ts` first: it explains every duplicate
 * SKU. This script plans two proven fingerprints — the ten-minute creation
 * race and the weeks-apart historical duplicate (issue #1592) — and only marks
 * a row `archive` when it is an unmapped twin of a live WooCommerce-mapped row
 * of the same product, nothing references it, and its `item_stock` quantity is
 * zero. A row with sales, stock movements, batches, barcodes, children, a
 * manual price or *any on-hand quantity* is listed as blocked with its evidence
 * and left for a person. Nothing is merged, moved or deleted.
 *
 * Production note (issue #1592): `--apply` here is the same guarded, reversible
 * archive the screen uses (`is_active = false`, audited). Running it against
 * زنی زیبا still requires separate owner approval of the exact per-item plan
 * and quantities. This issue authorises code and previews, not the mutation.
 *
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid>                  # plan only
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> --sku zza05023   # one SKU
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> --location <uuid> # one branch
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> --kind historical_duplicate_candidate
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> --apply          # guarded archive
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> --json          # machine-readable plan
 *
 * A production `--apply` requires the owner-approved manifest:
 *
 *   npx tsx scripts/resolve-duplicate-items.ts --business <uuid> \
 *     --manifest batch1-manifest.csv \
 *     --manifest-sha256 <64 hex> --expected-count 96 --apply
 *
 * The manifest's raw bytes are hashed, every id must be present with the same
 * SKU/kind and be archive-or-already-archived, and **no** archive candidate
 * outside the manifest may exist. Any mismatch aborts before a single write.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { getPool, query, withTenant } from "../src/lib/db";
import { archiveDuplicateOrphans, planDuplicateOrphanArchives } from "../src/lib/duplicate-items-resolve-service";
import { ORPHAN_BLOCKER_LABEL, type OrphanPlan } from "../src/lib/duplicate-items-resolution";
import {
  ApprovedManifestError,
  parseApprovedManifest,
  selectApprovedPlans,
  type ApprovedManifest,
} from "../src/lib/duplicate-items-approved-manifest";
import { formatJalali } from "../src/lib/jalali";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : "";
}

/** Dates a person reads are Shamsi; the --json output keeps ISO for machines. */
function shamsi(iso: string): string {
  return formatJalali(iso, { withTime: true, timeZone: "Asia/Tehran" });
}

function describe(plan: OrphanPlan): void {
  const kind = plan.kind === "historical_duplicate_candidate" ? "historical" : "race";
  console.log(
    `  [${kind}] SKU ${plan.sku}  orphan ${plan.orphanItemId}  qty ${plan.orphanQuantity ?? "—"}  created ${shamsi(plan.orphanCreatedAt)}` +
      (plan.daysApart == null ? "" : `  (${plan.daysApart} day(s) apart)`),
  );
  console.log(`    name: ${plan.orphanName}`);
  console.log(`    kept twin: ${plan.twinItemId ?? "—"}  name ${plan.twinName ?? "—"}  qty ${plan.twinQuantity ?? "—"}`);
  for (const blocker of plan.blockers) console.log(`    blocked: ${ORPHAN_BLOCKER_LABEL[blocker]}`);
  for (const ref of plan.references) console.log(`      ${ref.table}.${ref.column}: ${ref.count} row(s)`);
}

async function main(): Promise<number> {
  const businessId = argValue("--business");
  if (!businessId || !UUID_RE.test(businessId)) {
    console.error(
      "usage: npx tsx scripts/resolve-duplicate-items.ts --business <uuid> [--sku <sku>] [--location <uuid>] [--kind race_orphan|historical_duplicate_candidate|historical_variant_orphan] [--manifest <csv> --manifest-sha256 <hex> --expected-count <n>] [--apply] [--json]",
    );
    return 2;
  }
  const sku = argValue("--sku");
  if (sku === "") {
    console.error("--sku needs a value.");
    return 2;
  }
  const locationId = argValue("--location");
  if (locationId === "" || (locationId && !UUID_RE.test(locationId))) {
    console.error("--location needs a branch (location) uuid.");
    return 2;
  }
  const kind = argValue("--kind");
  if (
    kind !== null &&
    kind !== "race_orphan" &&
    kind !== "historical_duplicate_candidate" &&
    kind !== "historical_variant_orphan"
  ) {
    console.error("--kind takes race_orphan, historical_duplicate_candidate or historical_variant_orphan.");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const asJson = process.argv.includes("--json");
  if (apply && asJson) {
    console.error("--json prints the plan only; run it without --apply to review, then without --json to apply.");
    return 2;
  }

  const manifestPath = argValue("--manifest");
  const manifestSha = argValue("--manifest-sha256");
  const expectedCountRaw = argValue("--expected-count");
  if (apply && (!manifestPath || !manifestSha || !expectedCountRaw)) {
    console.error(
      "--apply requires --manifest <csv> --manifest-sha256 <hex> --expected-count <n>; a production archive must name the approved list.",
    );
    return 2;
  }
  if (manifestPath === "" || manifestSha === "" || expectedCountRaw === "") {
    console.error("--manifest, --manifest-sha256 and --expected-count need values.");
    return 2;
  }
  let manifest: ApprovedManifest | null = null;
  if (manifestPath) {
    if (!manifestSha || !expectedCountRaw) {
      console.error("--manifest also needs --manifest-sha256 and --expected-count.");
      return 2;
    }
    const expectedCount = Number(expectedCountRaw);
    try {
      manifest = parseApprovedManifest({
        csv: readFileSync(manifestPath),
        expectedSha256: manifestSha,
        expectedCount,
      });
    } catch (cause) {
      if (cause instanceof ApprovedManifestError) {
        console.error(cause.message);
        return 2;
      }
      throw cause;
    }
  }

  const planned = await planDuplicateOrphanArchives(businessId, { sku, locationId });
  const plans = kind ? planned.filter((plan) => plan.kind === kind) : planned;

  if (manifest) {
    const selection = selectApprovedPlans(plans, manifest);
    const summary = {
      approvedManifest: { path: manifestPath, sha256: manifest.hash, count: manifest.entries.size },
      approvedToArchive: selection.approved.map((plan) => plan.orphanItemId),
      alreadyArchived: selection.alreadyArchived.map((plan) => plan.orphanItemId),
      issues: selection.issues,
    };
    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
      return selection.issues.length > 0 ? 1 : 0;
    }
    console.log(
      `Approved manifest ${manifest.hash}: ${manifest.entries.size} row(s); ` +
        `${selection.approved.length} ready to archive, ${selection.alreadyArchived.length} already archived.`,
    );
    if (selection.issues.length > 0) {
      console.error("ABORT — the approved set does not match production:");
      for (const issue of selection.issues) console.error(`  ${issue}`);
      return 1;
    }
    if (!apply) {
      console.log("Dry run only; pass --apply to archive exactly the approved rows.");
      return 0;
    }

    // Tenant + branch isolation: every approved row must be in this business
    // (RLS/withTenant) and in one branch.
    const ids = [...selection.approved, ...selection.alreadyArchived].map((plan) => plan.orphanItemId);
    const locations = await withTenant(businessId, async () => {
      const { rows } = await query<{ location_id: string }>(
        `SELECT DISTINCT location_id::text AS location_id FROM items WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      return rows.map((row) => row.location_id);
    });
    if (locations.length !== 1) {
      console.error(`ABORT — approved rows span ${locations.length} branches (expected exactly 1).`);
      return 1;
    }
    if (locationId && locations[0] !== locationId) {
      console.error(`ABORT — approved rows are in branch ${locations[0]}, not the requested ${locationId}.`);
      return 1;
    }

    if (selection.approved.length === 0) {
      console.log(JSON.stringify({ ...summary, archived: [], changedSincePlan: [], alreadyArchivedCount: selection.alreadyArchived.length }));
      console.log(`Nothing to archive; ${selection.alreadyArchived.length} approved row(s) are already archived.`);
      return 0;
    }

    const result = await archiveDuplicateOrphans(businessId, [...selection.approved, ...selection.alreadyArchived]);
    const report = {
      ...summary,
      archived: result.archived.map((plan) => plan.orphanItemId),
      changedSincePlan: result.changedSincePlan.map(({ plan, blockers }) => ({
        itemId: plan.orphanItemId,
        blockers,
      })),
    };
    console.log(JSON.stringify(report, null, 2));
    console.log(`Archived ${result.archived.length} approved orphan(s); ${result.changedSincePlan.length} changed since the plan.`);
    return result.changedSincePlan.length > 0 ? 1 : 0;
  }

  if (asJson) {
    console.log(JSON.stringify(plans, null, 2));
    return 0;
  }

  const toArchive = plans.filter((p) => p.status === "archive");
  const done = plans.filter((p) => p.status === "already_archived");
  const blocked = plans.filter((p) => p.status === "blocked");
  const raceCount = plans.filter((p) => p.kind === "race_orphan").length;
  const historicalCount = plans.filter((p) => p.kind === "historical_duplicate_candidate").length;
  const variantCount = plans.filter((p) => p.kind === "historical_variant_orphan").length;
  console.log(
    `${plans.length} duplicate row(s) (${raceCount} race, ${historicalCount} historical, ${variantCount} variant-family): ` +
      `${toArchive.length} can be archived, ${done.length} already archived, ${blocked.length} blocked.\n`,
  );
  console.log(
    "Expected inventory effect of the archive plan: 0 — only rows whose item_stock quantity is zero and that nothing references are selected. " +
      "Blocked rows keep their stock and history untouched; they are not merged.\n",
  );
  if (toArchive.length > 0) {
    console.log(apply ? "Archiving:" : "Would archive (dry run — pass --apply to do it):");
    toArchive.forEach(describe);
    console.log("");
  }
  if (blocked.length > 0) {
    console.log("Blocked — a person decides these:");
    blocked.forEach(describe);
    console.log("");
  }

  return 0;
}

main()
  .then(async (code) => {
    await getPool().end().catch(() => {});
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err);
    await getPool().end().catch(() => {});
    process.exit(1);
  });
