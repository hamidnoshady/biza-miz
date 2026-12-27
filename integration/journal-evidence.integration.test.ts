import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import type { EvidenceScope } from "../src/lib/journal-evidence";
let evidence: typeof import("../src/lib/journal-evidence-service");
let media: typeof import("../src/lib/media-service");
let scope: EvidenceScope;

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let manualJournal: typeof import("../src/lib/manual-journal-service");

const biz = { id: "" };
const loc = { front: "", back: "" };
const acct = { cash: "", expense: "" };
const user = { id: "" };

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

beforeAll(async () => {
  databaseName = `pos_evidence_${randomUUID().replaceAll("-", "")}`;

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
  manualJournal = await import("../src/lib/manual-journal-service");

  evidence = await import("../src/lib/journal-evidence-service");
  media = await import("../src/lib/media-service");
  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
}, 120_000);

afterAll(async () => {
  await db?.end();
  await dbLib
    ?.getPool()
    .end()
    .catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;

  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(
      `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
    );
  } finally {
    await maintenance.end();
  }
});

beforeEach(async () => {
  const bizRow = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ('Journal Co', $1) RETURNING id",
    [`journal-${randomUUID().slice(0, 8)}`],
  );
  biz.id = bizRow.rows[0].id;

  const locations = await db.query<{ id: string; name: string }>(
    `INSERT INTO locations (business_id, name)
     VALUES ($1, 'Front branch'), ($1, 'Back branch')
     RETURNING id, name`,
    [biz.id],
  );
  for (const row of locations.rows) {
    if (row.name === "Front branch") loc.front = row.id;
    if (row.name === "Back branch") loc.back = row.id;
  }

  const userRow = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash) VALUES ($1, 'owner', 'Owner', 'x') RETURNING id`,
    [biz.id],
  );
  user.id = userRow.rows[0].id;
  scope = {
    businessId: biz.id, locationIds: [loc.front], actorId: user.id,
    canViewLedger: true, canViewMedia: true, canPropose: true, canApprove: true,
  };

  const accounts = await db.query<{ id: string; code: string }>(
    `INSERT INTO accounts (business_id, code, name, type)
     VALUES ($1, '1100', 'Cash', 'asset'), ($1, '5100', 'Rent expense', 'expense')
     RETURNING id, code`,
    [biz.id],
  );
  for (const r of accounts.rows) {
    if (r.code === "1100") acct.cash = r.id;
    if (r.code === "5100") acct.expense = r.id;
  }
});

function balancedLines() {
  return [
    { accountId: acct.expense, debit: 100_000, credit: 0 },
    { accountId: acct.cash, debit: 0, credit: 100_000 },
  ];
}
async function addMediaAsset(businessId: string, ownerUserId: string | null, fileName: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO media_assets
       (business_id, kind, file_name, mime_type, byte_size, storage_key, sha256, created_by)
     VALUES ($1, 'document', $2, 'application/pdf', 1024, $3, repeat(md5($4), 2), $5::uuid)
     RETURNING id`,
    [businessId, fileName, `docs/${randomUUID()}.pdf`, randomUUID(), ownerUserId],
  );
  return rows[0].id;
}

function draftInput() {
  return { businessId: biz.id, locationId: loc.front, memo: "Rent", lines: balancedLines(), createdBy: user.id };
}
async function draftWithFile() {
  const assetId = await addMediaAsset(biz.id, user.id, "receipt.pdf");
  const { id } = await manualJournal.createDraft({ ...draftInput(), evidence: { scope, files: [{ assetId }] } });
  return { draft: { target: "draft", id } as const, assetId };
}

describe("journal evidence #1320", () => {
  it.each(["resetBusiness", "hardDeleteBusiness"] as const)("%s clears draft, posted and rejected evidence", async (operation) => {
    const platform = await import("../src/lib/platform-service");
    const identity = await db.query(`INSERT INTO platform_users (email, password_hash, full_name)
      VALUES ($1, 'hash', 'Owner') RETURNING id`, [`${randomUUID()}@example.com`]);
    await db.query("UPDATE users SET platform_user_id=$1 WHERE id=$2", [identity.rows[0].id, user.id]);
    await draftWithFile();
    const posted = await draftWithFile();
    const rejected = await draftWithFile();
    const decision = { businessId: biz.id, actorId: user.id, evidenceAccess: async () => scope };
    await manualJournal.approveDraft({ ...decision, locationId: loc.front, draftId: posted.draft.id });
    await manualJournal.rejectDraft({ ...decision, draftId: rejected.draft.id, requireReason: true, reason: "duplicate" });
    const links = await db.query(`SELECT count(draft_id)::int AS drafts, count(journal_entry_id)::int AS posted,
      count(rejection_id)::int AS rejected FROM journal_evidence WHERE business_id=$1`, [biz.id]);
    expect(links.rows[0]).toEqual({ drafts: 1, posted: 1, rejected: 1 });
    for (const asset of [posted, rejected]) {
      await expect(db.query("DELETE FROM journal_evidence WHERE media_asset_id=$1", [asset.assetId]))
        .rejects.toThrow("evidence_immutable");
    }
    await platform[operation](biz.id);
    expect((await db.query("SELECT id FROM journal_evidence WHERE business_id=$1", [biz.id])).rowCount).toBe(0);
    expect((await db.query("SELECT id FROM businesses WHERE id=$1", [biz.id])).rowCount).toBe(operation === "resetBusiness" ? 1 : 0);
  });

  it("rolls back the whole draft on an unavailable file; no tenant, branch or media grant bypass", async () => {
    const { draft, assetId } = await draftWithFile();
    const { rows: [other] } = await db.query("INSERT INTO businesses (name,slug) VALUES ('Other',$1) RETURNING id", [randomUUID()]);
    const foreign = await addMediaAsset(other.id, null, "other.pdf");
    const trash = await addMediaAsset(biz.id, user.id, "trash.pdf");
    await db.query("UPDATE media_assets SET deleted_at=now() WHERE id=$1", [trash]);
    for (const invalid of [foreign, trash, randomUUID()]) {
      await expect(manualJournal.createDraft({ ...draftInput(), evidence: { scope, files: [{ assetId }, { assetId: invalid }] } }))
        .rejects.toThrow("asset_not_found");
    }
    expect((await db.query("SELECT id FROM journal_entry_drafts WHERE business_id=$1", [biz.id])).rowCount).toBe(1);
    for (const overrides of [{ businessId: other.id }, { locationIds: [loc.back] }, { canViewMedia: false }, { canViewLedger: false }]) {
      const denied = { ...scope, ...overrides };
      await expect(evidence.listJournalEvidence(denied, draft)).rejects.toMatchObject({ status: expect.any(Number) });
      await expect(evidence.addJournalEvidence(denied, draft, [{ assetId }])).rejects.toThrow();
    }
    await expect(evidence.addJournalEvidence({ ...scope, actorId: randomUUID() }, draft, [{ assetId }])).rejects.toThrow("forbidden");
  });

  it("serializes retries, removes only draft associations and never deletes uploaded bytes", async () => {
    const { draft, assetId } = await draftWithFile();
    await expect(manualJournal.deleteDraft(biz.id, draft.id)).rejects.toThrow("draft_has_evidence");
    const second = await addMediaAsset(biz.id, user.id, "second.pdf");
    const append = () => evidence.addJournalEvidence(scope, draft, [{ assetId: second }]);
    const results = await Promise.all([append(), append()]);
    expect(results.map((r) => r.added).sort()).toEqual([0, 1]);
    const links = await evidence.listJournalEvidence(scope, draft);
    expect(links).toHaveLength(2);
    const receipt = links.find((l) => l.assetId === assetId)!;
    expect(receipt).toMatchObject({ title: "receipt.pdf", uploadedBy: user.id, attachedBy: user.id, byteSize: "1024" });
    expect(receipt).not.toHaveProperty("storage_key");
    await expect(dbLib.withTenant(biz.id, () => media.softDeleteMediaAsset(biz.id, assetId))).rejects.toThrow("asset_protected");
    await expect(evidence.removeDraftEvidence({ ...scope, actorId: randomUUID() }, draft.id, receipt.id)).rejects.toThrow("forbidden");
    expect(await evidence.removeDraftEvidence(scope, draft.id, receipt.id)).toEqual({ removed: true });
    expect(await evidence.removeDraftEvidence(scope, draft.id, receipt.id)).toEqual({ removed: false });
    expect((await db.query("SELECT id FROM media_assets WHERE id=$1 AND deleted_at IS NULL", [assetId])).rowCount).toBe(1);
  });

  it("moves links exactly once on concurrent approval, then permits only reasoned additions", async () => {
    const { draft, assetId } = await draftWithFile();
    const decision = { businessId: biz.id, locationId: loc.front, draftId: draft.id, evidenceAccess: async () => scope, actorId: user.id };
    await expect(manualJournal.approveDraft({ ...decision, evidenceAccess: async () => ({ ...scope, locationIds: [loc.back] }) }))
      .rejects.toThrow("forbidden");
    await expect(manualJournal.approveDraft({ ...decision, evidenceAccess: async () => ({ ...scope, canApprove: false }) }))
      .rejects.toThrow("forbidden");
    const attempts = await Promise.allSettled([manualJournal.approveDraft(decision), manualJournal.approveDraft(decision)]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const { rows: [posted] } = await db.query("SELECT * FROM journal_entries WHERE draft_id=$1", [draft.id]);
    const doc = { target: "entry", id: posted.id } as const;
    const [original] = await evidence.listJournalEvidence(scope, doc);
    expect(original).toMatchObject({ assetId, reason: null, attachedBy: user.id });
    const more = [{ assetId: await addMediaAsset(biz.id, user.id, "more.pdf") }];
    await expect(evidence.addJournalEvidence(scope, doc, more)).rejects.toThrow("evidence_reason_required");
    await expect(evidence.addJournalEvidence({ ...scope, canApprove: false }, doc, more, "proof")).rejects.toThrow("forbidden");
    await expect(evidence.addJournalEvidence(scope, doc, [{ assetId }], "replace")).rejects.toThrow("duplicate_evidence");
    expect(await evidence.addJournalEvidence(scope, doc, more, "proof")).toEqual({ added: 1 });
    expect(await evidence.addJournalEvidence(scope, doc, more, "proof")).toEqual({ added: 0 });
    const items = await evidence.listJournalEvidence(scope, doc);
    expect(items).toContainEqual(original);
    expect(items).toContainEqual(expect.objectContaining({ reason: "proof", attachedBy: user.id, attachedAt: expect.any(String) }));
    expect((await db.query("SELECT * FROM journal_entries WHERE id=$1", [posted.id])).rows).toEqual([posted]);
    await expect(db.query("UPDATE journal_evidence SET title='changed' WHERE id=$1", [original.id])).rejects.toThrow("evidence_immutable");
    await expect(db.query("DELETE FROM journal_evidence WHERE id=$1", [original.id])).rejects.toThrow("evidence_immutable");
    await expect(db.query("UPDATE media_assets SET deleted_at=now() WHERE id=$1", [assetId])).rejects.toThrow("asset_protected");
    await expect(db.query("DELETE FROM media_assets WHERE id=$1", [assetId])).rejects.toMatchObject({ code: "23503" });
  });

  it("keeps the draft, lines and attachments if the final transfer fails after posting", async () => {
    const { draft, assetId } = await draftWithFile();
    await db.query(`CREATE FUNCTION fail_evidence_move() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated_transfer_failure'; END $$;
      CREATE TRIGGER test_rollback BEFORE UPDATE ON journal_evidence FOR EACH ROW EXECUTE FUNCTION fail_evidence_move()`);
    try {
      await expect(manualJournal.approveDraft({ businessId: biz.id, locationId: loc.front, actorId: user.id, evidenceAccess: async () => scope, draftId: draft.id }))
        .rejects.toThrow("simulated_transfer_failure");
    } finally {
      await db.query("DROP TRIGGER test_rollback ON journal_evidence; DROP FUNCTION fail_evidence_move()");
    }
    expect((await manualJournal.getDraft(biz.id, draft.id))?.lines).toHaveLength(2);
    expect(await evidence.listJournalEvidence(scope, draft)).toMatchObject([{ assetId }]);
    expect((await db.query("SELECT id FROM journal_entries WHERE business_id=$1", [biz.id])).rowCount).toBe(0);
  });

  it.each([true, false])("preserves a durable decision and protects media on rejection/withdrawal (review=%s)", async (review) => {
    const { draft, assetId } = await draftWithFile();
    await manualJournal.rejectDraft({ businessId: biz.id, draftId: draft.id, evidenceAccess: async () => scope, actorId: user.id, requireReason: review, reason: review ? "duplicate" : null });
    const { rows: [decision] } = await db.query("SELECT id FROM journal_entry_draft_rejections WHERE draft_id=$1", [draft.id]);
    const doc = { target: "rejection", id: decision.id } as const;
    expect(await evidence.listJournalEvidence(scope, doc)).toMatchObject([{ assetId }]);
    await expect(evidence.addJournalEvidence(scope, doc, [{ assetId }])).rejects.toThrow("forbidden");
    await expect(evidence.listJournalEvidence(scope, draft)).rejects.toThrow("document_not_found");
    await expect(dbLib.withTenant(biz.id, () => media.softDeleteMediaAsset(biz.id, assetId))).rejects.toThrow("asset_protected");
  });
});
