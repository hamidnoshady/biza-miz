import { withTenantTransaction, type PoolClient } from "./db";
import { isUuid } from "./uuid";
import {
  authorizeEvidence, EVIDENCE_LIMIT, EvidenceError, evidenceReason, parseEvidence,
  type EvidenceScope, type EvidenceTarget,
} from "./journal-evidence";

// Lock the same parent as approve/reject before touching a link. In particular,
// a waiting add must see a vanished draft, not resurrect it after the decision.
const targets = {
  draft: { table: "journal_entry_drafts", column: "draft_id", author: "created_by" },
  entry: { table: "journal_entries", column: "journal_entry_id", author: "proposed_by" },
  rejection: { table: "journal_entry_draft_rejections", column: "rejection_id", author: "proposed_by" },
} as const;

export type EvidenceDocument = { target: EvidenceTarget; id: string };

async function checkDocument(
  client: PoolClient, scope: EvidenceScope, doc: EvidenceDocument, action: "read" | "add" | "remove",
) {
  if (!Object.hasOwn(targets, doc.target) || !isUuid(doc.id)) throw new EvidenceError("document_not_found", 404);
  const { table, column, author } = targets[doc.target];
  const { rows } = await client.query<{ location_id: string | null; author: string | null }>(
    `SELECT location_id, ${author} AS author FROM ${table}
      WHERE business_id = $1 AND id = $2
      ${doc.target === "entry" ? "AND source_type = 'manual' AND source_id IS NULL AND reverses_entry_id IS NULL" : ""}
      ${action === "read" ? "FOR SHARE" : "FOR UPDATE"}`,
    [scope.businessId, doc.id],
  );
  if (!rows[0]) throw new EvidenceError("document_not_found", 404);
  authorizeEvidence(scope, doc.target, rows[0].location_id, rows[0].author, action);
  return column;
}

export async function listJournalEvidence(scope: EvidenceScope, doc: EvidenceDocument) {
  return withTenantTransaction(scope.businessId, async (client) => {
    const column = await checkDocument(client, scope, doc, "read");
    const { rows } = await client.query<{
      id: string; assetId: string; title: string; fileName: string; mimeType: string; byteSize: string;
      uploadedAt: string; uploadedBy: string | null; attachedAt: string; attachedBy: string; reason: string | null;
    }>(
      `SELECT e.id, e.media_asset_id AS "assetId", e.title, m.file_name AS "fileName",
              m.mime_type AS "mimeType", m.byte_size::text AS "byteSize", m.created_by AS "uploadedBy",
              m.created_at::text AS "uploadedAt", e.attached_by AS "attachedBy", e.attached_at::text AS "attachedAt",
              e.supplemental_reason AS reason
         FROM journal_evidence e JOIN media_assets m ON m.id = e.media_asset_id AND m.business_id = e.business_id
        WHERE e.business_id = $1 AND e.${column} = $2 AND m.deleted_at IS NULL ORDER BY e.attached_at, e.id`,
      [scope.businessId, doc.id],
    );
    return rows;
  });
}

// Also used inside createDraft's transaction, before the draft is visible to reviewers.
export async function addJournalEvidenceInTransaction(
  client: PoolClient, scope: EvidenceScope, doc: EvidenceDocument, input: unknown, reason?: unknown,
) {
  const column = await checkDocument(client, scope, doc, "add");
  const files = parseEvidence(input);
  const explanation = doc.target === "entry" ? evidenceReason(reason) : null;
  // Deterministic lock order for overlapping batches. No storage keys or URLs leave this query.
  const { rows: assets } = await client.query<{ id: string; file_name: string }>(
    `SELECT id, file_name FROM media_assets WHERE business_id = $1 AND id = ANY($2::uuid[])
      AND deleted_at IS NULL ORDER BY id FOR SHARE`, [scope.businessId, files.map((f) => f.assetId)],
  );
  if (assets.length !== files.length) throw new EvidenceError("asset_not_found", 404);
  const { rows: links } = await client.query<{ media_asset_id: string; title: string; attached_by: string; supplemental_reason: string | null }>(
    `SELECT media_asset_id, title, attached_by, supplemental_reason FROM journal_evidence
      WHERE business_id = $1 AND ${column} = $2`, [scope.businessId, doc.id],
  );
  let added = 0;
  for (const file of files) {
    const title = file.title ?? assets.find((a) => a.id === file.assetId)!.file_name;
    const previous = links.find((link) => link.media_asset_id === file.assetId);
    if (previous) {
      // An identical retry is a no-op. Changing attribution or metadata isn't a retry.
      if (previous.attached_by !== scope.actorId || previous.title !== title || previous.supplemental_reason !== explanation) {
        throw new EvidenceError("duplicate_evidence", 409);
      }
      continue;
    }
    if (links.length + added >= EVIDENCE_LIMIT) throw new EvidenceError("too_many_attachments", 409);
    await client.query(
      `INSERT INTO journal_evidence (business_id, ${column}, media_asset_id, title, attached_by, supplemental_reason)
       VALUES ($1, $2, $3, $4, $5, $6)`, [scope.businessId, doc.id, file.assetId, title, scope.actorId, explanation],
    );
    added++;
  }
  return { added };
}

export function addJournalEvidence(scope: EvidenceScope, doc: EvidenceDocument, files: unknown, reason?: unknown) {
  return withTenantTransaction(scope.businessId, (client) => addJournalEvidenceInTransaction(client, scope, doc, files, reason));
}

export function removeDraftEvidence(scope: EvidenceScope, draftId: string, linkId: string) {
  if (!isUuid(linkId)) throw new EvidenceError("evidence_not_found", 404);
  return withTenantTransaction(scope.businessId, async (client) => {
    await checkDocument(client, scope, { target: "draft", id: draftId }, "remove");
    const { rowCount } = await client.query(
      `DELETE FROM journal_evidence WHERE business_id = $1 AND draft_id = $2 AND id = $3`,
      [scope.businessId, draftId, linkId],
    );
    return { removed: rowCount === 1 };
  });
}
