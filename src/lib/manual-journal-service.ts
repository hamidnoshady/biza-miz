/**
 * Phase 16 — manual journals, properly: draft -> review -> post, and
 * reversal rather than deletion.
 *
 * A draft has no financial effect until approved; approving it posts a real
 * journal entry through the same postJournalEntry() path (and the same
 * fiscal-period lock trigger) any other posting goes through. Reversing a
 * posted manual entry always posts a new, real, immediate entry too — Debit
 * and Credit swapped from the original — rather than editing or deleting
 * it, so both stay visible and the net effect is zero (the Phase 16 exit
 * criterion this satisfies).
 *
 * DB-touching, so per repo convention it has no direct unit test; the line
 * validation this reuses is the same shape src/app/api/ledger/entries/
 * route.ts already validated inline before this existed. Covered by
 * integration/manual-journal.integration.test.ts.
 */
import type { PoolClient } from "pg";
import { getPool, pinToClient, query } from "./db";
import { postExactJournalEntry, postJournalEntry } from "./ledger-service";
import { assertDimensionsPostable, dimensionColumnValues, dimensionsFromColumns } from "./accounting-dimensions-service";
import type { LineDimensions } from "./accounting-dimensions";
import type { JournalLine } from "./ledger";
import type { Role } from "./auth-edge";
import { appendSyncOutboxEvent } from "./sync-outbox";
import { normalizeOptionalIsoDate } from "./iso-date";
import {
  MANUAL_LINES_MAX,
  MANUAL_MEMO_MAX,
  manualDocumentProblem,
  manualMemoProblem,
  manualRejectionReasonProblem,
  nonZeroLines,
} from "./manual-journal";
import type { RialText } from "./inventory-exact";
import { isUuid } from "./uuid";
import { addJournalEvidenceInTransaction } from "./journal-evidence-service";
import type { EvidenceScope, EvidenceInput } from "./journal-evidence";
import { locationBusinessToday } from "./business-day-service";
import { voucherReferenceProblem } from "./voucher-numbering";
import { journalMemoForDisplay, systemJournalMemo } from "./journal-memo";

export { MANUAL_LINES_MAX, MANUAL_MEMO_MAX };

/** The review queue is read a page at a time — see `listDrafts`. */
export const MANUAL_DRAFTS_PAGE_SIZE = 25;

export class ManualJournalError extends Error {
  status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.status = status;
  }
}

export interface DraftLineInput {
  accountId: string;
  debit: number;
  credit: number;
  /**
   * The counterparty this leg belongs to, when the document names one.
   * Optional and carried through to `journal_lines.party_id` on approval.
   */
  partyId?: string | null;
  /** Optional accounting dimensions (issue #868). Checked when the draft is written AND again at approval. */
  dimensions?: LineDimensions | null;
}

/**
 * The document's date, or `null` for "whenever this is posted".
 *
 * The month-length table this used to carry by hand is `iso-date.ts` now —
 * the module that exists for exactly this check, and the one A/R aging, A/P
 * aging, bank reconciliation and «دفتر روزنامه» validate through. A
 * well-shaped impossible day (`2026-02-31`) must be a named 400 here rather
 * than a `date` cast error three layers down.
 */
function normalizeEntryDate(
  entryDate: string | null | undefined,
): string | null {
  const normalized = normalizeOptionalIsoDate(entryDate);
  if (!normalized.ok) throw new ManualJournalError("invalid_entry_date");
  return normalized.value;
}

/**
 * The submitted rows, or a `ManualJournalError` naming the first thing wrong
 * with them. The rules themselves live in the framework-free `manual-journal.ts`
 * so the browser applies exactly the same ones before enabling «ثبت پیش‌نویس» —
 * the screen calling a document balanced that this then refuses is the class of
 * bug that module exists to prevent.
 */
function validatedNonZeroLines(lines: DraftLineInput[]): DraftLineInput[] {
  const problem = manualDocumentProblem(lines);
  if (problem) throw new ManualJournalError(problem);
  return nonZeroLines(lines);
}

/**
 * Every referenced account must belong to this business, be active, and be a
 * leaf.
 *
 * The leaf rule is deliberately enforced here rather than in
 * `postJournalEntry`, even though it reads like a universal ledger invariant.
 * It is not one in this chart of accounts: the shipped templates post to `2300`
 * (حقوق پرداختنی), `1240` (اسناد دریافتنی) and `2120` (اسناد پرداختنی) while
 * each of those carries children, so payroll, commissions and every cheque
 * operation legitimately write to a parent. A blanket check on the shared
 * posting function would reject them in all eight industry templates.
 *
 * A *hand-typed* document is different: nothing chooses the account but the
 * person, the picker already offers leaves only, and posting to a parent
 * silently corrupts any report that sums children into it. So the rule belongs
 * to the manual path, and this is the one query it already makes.
 */
async function assertAccountsPostable(
  businessId: string,
  accountIds: string[],
  client?: Pick<PoolClient, "query">,
): Promise<void> {
  /*
   * Inside a transaction (the approval path) the validated rows are locked
   * while they are validated.
   *
   * Validation and posting are two statements: an account that had no children
   * a millisecond ago can gain one, or be archived, by a concurrent edit before
   * the journal lines are inserted — the check then describes a chart of
   * accounts that no longer exists. `FOR UPDATE` holds those rows until the
   * transaction commits, so an archive or a reparent waits rather than racing
   * the insert.
   *
   * `ORDER BY a.id` is part of that, not decoration: two concurrent approvals
   * touching overlapping accounts then take their locks in the same order, so
   * they queue instead of deadlocking.
   */
  const sql = client
    ? `SELECT a.id,
                      EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id = a.id) AS has_children
                 FROM accounts a
                WHERE a.business_id = $1 AND a.id = ANY($2::uuid[]) AND a.is_active
                ORDER BY a.id
                FOR UPDATE OF a`
    : `SELECT a.id,
                      EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id = a.id) AS has_children
                 FROM accounts a
                WHERE a.business_id = $1 AND a.id = ANY($2::uuid[]) AND a.is_active`;
  /*
   * Checked here, not only at the HTTP boundary, because this query is the
   * first place a submitted id meets a `::uuid[]` cast — and `WHERE id =
   * ANY($2::uuid[])` does not answer "no such account" for a non-UUID, it
   * raises `invalid input syntax for type uuid` and the caller gets a 500
   * under «خطای غیرمنتظره». The API route parses strictly now, but the
   * autopilot's journal-draft executor builds these rows itself, so the
   * service is where every caller is actually covered.
   */
  if (accountIds.some((id) => !isUuid(id))) throw new ManualJournalError("unknown_account");

  const args = [businessId, accountIds];
  const { rows } = client
    ? await client.query<{ id: string; has_children: boolean }>(sql, args)
    : await query<{ id: string; has_children: boolean }>(sql, args);
  if (rows.length !== new Set(accountIds).size)
    throw new ManualJournalError("unknown_account");
  if (rows.some((r) => r.has_children)) throw new ManualJournalError("not_a_leaf_account");
}

export interface DraftLine extends DraftLineInput {
  accountCode: string;
  accountName: string;
  dimensions: LineDimensions;
}

export interface JournalDraft {
  id: string;
  entryDate: string | null;
  locationId: string | null;
  /**
   * The branch this draft will post to. The review queue is business-wide, so
   * without it a reviewer approves a branch's document without being able to
   * see whose books it lands in — and approval posts to the draft's own
   * location, not the approver's, which makes the badge the only place the
   * answer is visible.
   */
  locationName: string | null;
  memo: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  /** Who proposed it — `journal_entry_drafts.proposed_by`, migration 0211. */
  proposedBy: string | null;
  proposedByName: string | null;
  proposedAt: string | null;
  /**
   * The accountant's own reference number for the document (issue #867).
   * Advisory metadata: `approveDraft` carries it onto the posted entry as
   * `journal_entries.voucher_reference`, never into the fiscal-year sequence.
   */
  voucherReference: string | null;
  lines: DraftLine[];
}

interface DraftRow extends Record<string, unknown> {
  id: string;
  entry_date: string | null;
  location_id: string | null;
  location_name: string | null;
  memo: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  proposed_by: string | null;
  proposed_by_name: string | null;
  proposed_at: string | null;
  voucher_reference: string | null;
}
interface DraftLineRow extends Record<string, unknown> {
  draft_id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  debit: string;
  credit: string;
  party_id: string | null;
  cost_center_id: string | null;
  profit_center_id: string | null;
  department_id: string | null;
  detail_dimension_id: string | null;
}


async function attachLines(
  businessId: string,
  drafts: DraftRow[],
  client?: Pick<PoolClient, "query">,
): Promise<JournalDraft[]> {
  if (drafts.length === 0) return [];
  const args = [businessId, drafts.map((d) => d.id)];
  /*
   * `ORDER BY dl.line_no`, never `dl.id`: the draft-line key is a random
   * `gen_random_uuid()`, so ordering by it handed the review queue a document
   * whose rows were shuffled out of the order they were typed in (migration
   * 0151 adds the ordinal this sorts on). journal_lines can order by its own
   * id because that one is an identity bigint.
   */
  const lineSelect = `SELECT dl.draft_id, dl.account_id, a.code AS account_code, a.name AS account_name, dl.debit::text AS debit, dl.credit::text AS credit,
                  dl.party_id, dl.cost_center_id, dl.profit_center_id, dl.department_id, dl.detail_dimension_id
           FROM journal_entry_draft_lines dl
           JOIN accounts a ON a.id = dl.account_id
           JOIN journal_entry_drafts d ON d.id = dl.draft_id
          WHERE d.business_id = $1 AND dl.draft_id = ANY($2::uuid[])
          ORDER BY dl.draft_id, dl.line_no`;
  const { rows: lines } = client
    ? await client.query<DraftLineRow>(lineSelect, args)
    : await query<DraftLineRow>(lineSelect, args);
  const linesByDraft = new Map<string, DraftLine[]>();
  for (const l of lines) {
    const list = linesByDraft.get(l.draft_id) ?? [];
    list.push({
      accountId: l.account_id,
      accountCode: l.account_code,
      accountName: l.account_name,
      debit: Number(l.debit),
      credit: Number(l.credit),
      partyId: l.party_id,
      dimensions: dimensionsFromColumns(l),
    });
    linesByDraft.set(l.draft_id, list);
  }
  return drafts.map((d) => ({
    id: d.id,
    entryDate: d.entry_date,
    locationId: d.location_id,
    locationName: d.location_name,
    memo: d.memo,
    createdBy: d.created_by,
    createdByName: d.created_by_name,
    createdAt: d.created_at,
    proposedBy: d.proposed_by,
    proposedByName: d.proposed_by_name,
    proposedAt: d.proposed_at,
    voucherReference: d.voucher_reference,
    lines: linesByDraft.get(d.id) ?? [],
  }));
}

/** One page of the review queue plus the count the pager needs. */
export interface DraftPage {
  drafts: JournalDraft[];
  /** Every pending draft, not just this page — the number the heading shows. */
  total: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

/**
 * The same SELECT for one draft, so the queue, the detail read and the
 * approver's `FOR UPDATE` lock cannot drift into listing different columns.
 */
const DRAFT_SELECT = `SELECT d.id, d.entry_date::text AS entry_date, d.location_id,
              l.name AS location_name, d.memo, d.created_by,
              u.full_name AS created_by_name, d.created_at::text AS created_at,
              d.proposed_by, p.full_name AS proposed_by_name,
              d.proposed_at::text AS proposed_at, d.voucher_reference
       FROM journal_entry_drafts d
       LEFT JOIN users u ON u.id = d.created_by
       LEFT JOIN users p ON p.id = d.proposed_by
       LEFT JOIN locations l ON l.id = d.location_id`;

/**
 * One page of pending drafts, newest first.
 *
 * Bounded on purpose. The queue used to load every draft in the business and
 * then every line of every one of them, and the screen rendered all of it —
 * fine at five drafts, and a review page that never finishes drawing once the
 * AI assistant has been proposing journals for a month. `total` is a separate
 * `count(*)` rather than "the page was full, so there is probably more",
 * because the heading says «N سند» and a floor is not a count.
 */
export async function listDrafts(
  businessId: string,
  page: { limit?: number; offset?: number } = {},
): Promise<DraftPage> {
  const limit = Math.min(Math.max(Math.trunc(page.limit ?? MANUAL_DRAFTS_PAGE_SIZE), 1), MANUAL_DRAFTS_PAGE_SIZE);
  const offset = Math.max(Math.trunc(page.offset ?? 0), 0);
  const [{ rows }, countRows] = await Promise.all([
    query<DraftRow>(
      `${DRAFT_SELECT} WHERE d.business_id = $1
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT $2 OFFSET $3`,
      [businessId, limit, offset],
    ),
    query<{ total: string }>(
      `SELECT count(*)::text AS total FROM journal_entry_drafts WHERE business_id = $1`,
      [businessId],
    ),
  ]);
  const drafts = await attachLines(businessId, rows);
  const total = Number(countRows.rows[0]?.total ?? 0);
  return { drafts, total, hasMore: offset + drafts.length < total, limit, offset };
}

export async function getDraft(
  businessId: string,
  id: string,
): Promise<JournalDraft | null> {
  // A non-UUID cannot match a row, and asking Postgres anyway raises
  // `invalid input syntax for type uuid` — a 500 under «خطای غیرمنتظره»
  // instead of the 404 the caller is entitled to. See `isUuid`.
  if (!isUuid(id)) return null;
  const { rows } = await query<DraftRow>(
    `${DRAFT_SELECT} WHERE d.business_id = $1 AND d.id = $2`,
    [businessId, id],
  );
  if (!rows[0]) return null;
  const [draft] = await attachLines(businessId, rows);
  return draft;
}

export async function createDraft(params: {
  businessId: string;
  locationId: string | null;
  entryDate?: string | null;
  memo: string;
  lines: DraftLineInput[];
  createdBy: string | null;
  evidence?: { scope: EvidenceScope; files: EvidenceInput[] };
  /** Client-supplied dedupe key; a retry with the same key returns the first draft. */
  idempotencyKey?: string | null;
  /**
   * Issue #867 — the accountant's own reference number for the document
   * (what it was called in the system it came from). Optional advisory
   * metadata; the route parses it, this owns the rule so a direct caller
   * cannot store a reference the entry's column (0217) would reject.
   */
  voucherReference?: string | null;
}): Promise<{ id: string; duplicate: boolean }> {
  if (params.evidence) {
    const { scope } = params.evidence;
    if (scope.businessId !== params.businessId || scope.actorId !== params.createdBy ||
        !scope.canViewLedger || !scope.canViewMedia || !scope.canPropose ||
        !params.locationId || !scope.locationIds.includes(params.locationId)) {
      throw new ManualJournalError("forbidden", 403);
    }
  }
  const memo = typeof params.memo === "string" ? params.memo.trim() : "";
  const memoProblem = manualMemoProblem(memo);
  if (memoProblem) throw new ManualJournalError(memoProblem);

  // Validate the reference before any write, so a malformed one is a named
  // 400 here rather than a CHECK violation from the INSERT three lines down.
  let voucherReference: string | null = null;
  if (params.voucherReference) {
    const trimmed = params.voucherReference.trim();
    if (trimmed && voucherReferenceProblem(trimmed)) {
      throw new ManualJournalError("voucher_reference_invalid");
    }
    voucherReference = trimmed || null;
  }
  /*
   * «خالی یعنی امروز» is a promise the form makes, so it is kept *here*, at
   * the moment the draft is written — not at approval.
   *
   * The date used to be stored as NULL and left to `COALESCE(entry_date,
   * CURRENT_DATE)` inside `postJournalEntry`, so a draft written on the 30th
   * and approved on the 1st posted on the 1st: the accountant dates a document,
   * watches the screen agree, and the ledger disagrees with both. `CURRENT_DATE`
   * is worse than merely late — it is the *database server's* date, UTC inside
   * the Docker image, so an evening in Tehran was filed under the next calendar
   * day. `locationBusinessToday` is the branch's own clock, the same one
   * `ar-service.ts` documents for receipts.
   */
  const entryDate = normalizeEntryDate(params.entryDate) ?? (await locationBusinessToday(params.businessId, params.locationId));
  const nonZero = validatedNonZeroLines(params.lines);
  await assertAccountsPostable(
    params.businessId,
    nonZero.map((l) => l.accountId),
  );

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    /*
     * Idempotency: a retried «ثبت پیش‌نویس» — a flaky connection, a double
     * tap, a reconnecting client, an external caller replaying — used to
     * create two drafts, each of which could then be approved separately and
     * post the same document twice. The unique index (migration 0211) is what
     * actually decides; this read is what lets the retry report 200 with the
     * id it already got rather than 500 on the constraint.
     */
    const checkEvidenceReplay = (draft: { created_by: string | null; location_id: string | null }) => {
      if (params.evidence && (draft.created_by !== params.createdBy || draft.location_id !== params.locationId)) {
        throw new ManualJournalError("idempotency_conflict", 409);
      }
    };
    if (params.idempotencyKey) {
      const { rows: existing } = await client.query<{ id: string; created_by: string | null; location_id: string | null }>(
        `SELECT id, created_by, location_id FROM journal_entry_drafts
          WHERE business_id = $1 AND idempotency_key = $2`,
        [params.businessId, params.idempotencyKey],
      );
      if (existing[0]) {
        checkEvidenceReplay(existing[0]);
        await client.query("COMMIT");
        return { id: existing[0].id, duplicate: true };
      }
    }

    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO journal_entry_drafts
         (business_id, location_id, entry_date, memo, created_by, proposed_by, proposed_at, idempotency_key, voucher_reference)
       VALUES ($1, $2, $3, $4, $5, $5, now(), $6, $7)
       ON CONFLICT (business_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        params.businessId,
        params.locationId,
        entryDate,
        memo,
        params.createdBy,
        params.idempotencyKey ?? null,
        voucherReference,
      ],
    );
    // The concurrent case: two identical requests racing past the read above.
    // The loser's insert is a no-op, so it re-reads the winner's row and
    // reports it back as a duplicate rather than as a failure.
    if (!rows[0]) {
      if (!params.idempotencyKey) throw new ManualJournalError("draft_not_found", 500);
      const { rows: winner } = await client.query<{ id: string; created_by: string | null; location_id: string | null }>(
        `SELECT id, created_by, location_id FROM journal_entry_drafts WHERE business_id = $1 AND idempotency_key = $2`,
        [params.businessId, params.idempotencyKey],
      );
      if (!winner[0]) throw new ManualJournalError("bad_request");
      checkEvidenceReplay(winner[0]);
      await client.query("COMMIT");
      return { id: winner[0].id, duplicate: true };
    }
    const draftId = rows[0].id;
    // Attribution is checked as the draft is written, so the drafter hears about
    // a closed cost centre now, not when a reviewer finally opens the document.
    // Approval checks it again: a value can be archived in between.
    await assertDimensionsPostable(client, {
      businessId: params.businessId,
      locationId: params.locationId,
      entryDate,
      lines: nonZero,
    });
    // `line_no` is the row's place in the document as it was typed; see
    // attachLines above for why the read cannot recover it from the key.
    for (const [index, l] of nonZero.entries()) {
      const dims = dimensionColumnValues(l.dimensions);
      await client.query(
        `INSERT INTO journal_entry_draft_lines
           (draft_id, account_id, debit, credit, line_no, party_id, cost_center_id, profit_center_id, department_id, detail_dimension_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [draftId, l.accountId, l.debit, l.credit, index, l.partyId ?? null, dims.cost_center_id, dims.profit_center_id, dims.department_id, dims.detail_dimension_id],
      );
    }
    if (params.evidence) {
      const { scope, files } = params.evidence;
      await addJournalEvidenceInTransaction(client, scope, { target: "draft", id: draftId }, files);
    }
    await client.query("COMMIT");
    return { id: draftId, duplicate: false };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// Approval and withdrawal already hold the draft lock. A concurrent add cannot
// slip between this check and the decision. Do not change permission requirements
// for drafts without evidence, or grant an implicit override to a background job.
async function checkEvidenceReview(client: PoolClient, params: {
  businessId: string; draftId: string; actorId: string; evidenceAccess?: () => Promise<EvidenceScope>;
}, locationId: string | null, requiresApprover: boolean) {
  const { rowCount } = await client.query(
    "SELECT 1 FROM journal_evidence WHERE business_id = $1 AND draft_id = $2 LIMIT 1",
    [params.businessId, params.draftId],
  );
  if (!rowCount) return;
  const scope = params.evidenceAccess ? await pinToClient(client, params.evidenceAccess) : undefined;
  if (!scope || !scope.canViewLedger || !scope.canViewMedia || (requiresApprover && !scope.canApprove) || scope.actorId !== params.actorId ||
      scope.businessId !== params.businessId || !locationId || !scope.locationIds.includes(locationId)) {
    throw new ManualJournalError("forbidden", 403);
  }
}

/**
 * Discards a draft and records why.
 *
 * The draft row itself is still deleted — it never had any financial effect,
 * so unlike a posted entry there is nothing to keep visible — but the
 * *decision* is written to `journal_entry_draft_rejections` first, in the same
 * transaction. A rejection used to be a bare DELETE with no actor, no time and
 * no reason, so «چه کسی این سند را رد کرد و چرا» had no answer anywhere in the
 * system, and a reviewer had no way to tell a discarded duplicate from a
 * refused expense claim.
 *
 * `requireReason` is the difference between the two ways a draft can go: a
 * reviewer rejecting somebody else's work has to say why, while the drafter
 * withdrawing their own draft («اشتباه تایپ کردم») is allowed to say nothing.
 */
export async function rejectDraft(params: {
  businessId: string;
  draftId: string;
  evidenceAccess?: () => Promise<EvidenceScope>;
  actorId: string;
  reason?: string | null;
  requireReason?: boolean;
}): Promise<{ draftId: string; reason: string | null }> {
  const reason = (params.reason ?? "").trim() || null;
  // A reviewer's rejection has to say why; a drafter's withdrawal does not.
  // Either way a *given* reason is length-checked, so nobody stores a novel.
  const reasonProblem = manualRejectionReasonProblem(reason);
  if (reasonProblem && !(reasonProblem === "rejection_reason_required" && !params.requireReason)) {
    throw new ManualJournalError(reasonProblem);
  }
  // A malformed id is a draft that does not exist, said that way — asking
  // Postgres would raise `invalid input syntax for type uuid` instead.
  if (!isUuid(params.draftId)) throw new ManualJournalError("draft_not_found", 404);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{
      id: string;
      business_id: string;
      location_id: string | null;
      memo: string;
      entry_date: string | null;
      created_by: string | null;
      proposed_by: string | null;
      proposed_at: string | null;
    }>(
      `SELECT id, business_id, location_id, memo, entry_date::text AS entry_date, created_by,
              proposed_by, proposed_at::text AS proposed_at
         FROM journal_entry_drafts
        WHERE business_id = $1 AND id = $2
        FOR UPDATE`,
      [params.businessId, params.draftId],
    );
    const draft = rows[0];
    if (!draft) throw new ManualJournalError("draft_not_found", 404);

    await checkEvidenceReview(client, params, draft.location_id, draft.created_by !== params.actorId);
    const decision = await client.query<{ id: string }>(
      `INSERT INTO journal_entry_draft_rejections
         (business_id, draft_id, location_id, memo, entry_date, proposed_by, proposed_at,
          rejected_by, rejected_at, rejection_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9) RETURNING id`,
      [
        params.businessId,
        draft.id,
        draft.location_id,
        draft.memo,
        draft.entry_date,
        draft.proposed_by,
        draft.proposed_at,
        params.actorId,
        reason,
      ],
    );
    await client.query(
      `UPDATE journal_evidence SET draft_id = NULL, rejection_id = $3
        WHERE business_id = $1 AND draft_id = $2`,
      [params.businessId, draft.id, decision.rows[0].id],
    );
    // Settled *before* the draft is deleted: `occurrences.draft_id` is
    // `ON DELETE SET NULL`, so after the delete there is no row left to point
    // at the decision.
    await settleRecurringOccurrencesForDraft(client, {
      businessId: params.businessId,
      draftId: params.draftId,
      reason: "draft_rejected",
    });
    const { rowCount } = await client.query(
      `DELETE FROM journal_entry_drafts WHERE id = $1 AND business_id = $2`,
      [params.draftId, params.businessId],
    );
    if (!rowCount) throw new ManualJournalError("draft_not_found", 404);
    await client.query("COMMIT");
    return { draftId: params.draftId, reason };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Close the recurring-voucher occurrence that produced this draft, in the same
 * transaction as the decision.
 *
 * Approval moves it to `posted` and records the journal entry; a rejection or
 * withdrawal moves it to `skipped` with the reason. Writing it here — rather
 * than in a route-level follow-up — is what keeps «approved» and «occurrence
 * posted» from disagreeing after a crash between the two.
 */
async function settleRecurringOccurrencesForDraft(
  client: Pick<PoolClient, "query">,
  params: {
    businessId: string;
    draftId: string;
    entryId?: string | null;
    reason?: string | null;
  },
): Promise<void> {
  const status = params.entryId ? "posted" : "skipped";
  const { rows } = await client.query<{ id: string; template_id: string }>(
    `UPDATE recurring_journal_occurrences
        SET status = $3,
            entry_id = coalesce($4::uuid, entry_id),
            posted_at = CASE WHEN $3 = 'posted' THEN now() ELSE posted_at END,
            held_reason = $5,
            updated_at = now()
      WHERE business_id = $1 AND draft_id = $2 AND status <> 'posted'
      RETURNING id, template_id`,
    [params.businessId, params.draftId, status, params.entryId ?? null, params.reason ?? null],
  );
  for (const row of rows) {
    await client.query(
      `INSERT INTO recurring_journal_occurrence_events
         (business_id, template_id, occurrence_id, action, actor_user_id, detail)
       VALUES ($1, $2, $3, $4, NULL, $5)`,
      [
        params.businessId,
        row.template_id,
        row.id,
        status === "posted" ? "occurrence_posted" : "occurrence_skipped",
        { draftId: params.draftId, entryId: params.entryId ?? null, reason: params.reason ?? null },
      ],
    );
  }
}

/** Discards a draft — it never had any financial effect, so unlike a posted entry there's nothing to keep visible. */
export async function deleteDraft(
  businessId: string,
  id: string,
): Promise<void> {
  if (!isUuid(id)) throw new ManualJournalError("draft_not_found", 404);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const draft = await client.query(
      "SELECT id FROM journal_entry_drafts WHERE business_id = $1 AND id = $2 FOR UPDATE", [businessId, id],
    );
    if (!draft.rowCount) throw new ManualJournalError("draft_not_found", 404);
    const evidence = await client.query(
      "SELECT 1 FROM journal_evidence WHERE business_id = $1 AND draft_id = $2 LIMIT 1", [businessId, id],
    );
    if (evidence.rowCount) throw new ManualJournalError("draft_has_evidence", 409);
    await settleRecurringOccurrencesForDraft(client, {
      businessId,
      draftId: id,
      reason: "draft_deleted",
    });
    const { rowCount } = await client.query(
      `DELETE FROM journal_entry_drafts WHERE id = $1 AND business_id = $2`,
      [id, businessId],
    );
    if (!rowCount) throw new ManualJournalError("draft_not_found", 404);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Approves a draft: posts it as a real journal entry (through the normal fiscal-period-checked path) and removes the draft. */
export async function approveDraft(params: {
  businessId: string;
  /** Kept for API compatibility; the posted entry uses the draft's own location. */
  locationId: string | null;
  draftId: string;
  evidenceAccess?: () => Promise<EvidenceScope>;
  actorId: string;
}): Promise<{ entryId: string }> {
  // See `rejectDraft`: a malformed id is answered as a missing draft, not as a
  // PostgreSQL type error.
  if (!isUuid(params.draftId)) throw new ManualJournalError("draft_not_found", 404);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query<DraftRow>(
      `${DRAFT_SELECT} WHERE d.business_id = $1 AND d.id = $2 FOR UPDATE OF d`,
      [params.businessId, params.draftId],
    );
    if (!rows[0]) throw new ManualJournalError("draft_not_found", 404);
    const [draft] = await attachLines(params.businessId, rows, client);
    await checkEvidenceReview(client, params, draft.locationId, true);

    // Re-validated at approval time, not just draft creation: an account the
    // draft referenced may have been edited or removed since.
    const nonZero = validatedNonZeroLines(draft.lines);
    await assertAccountsPostable(
      params.businessId,
      nonZero.map((l) => l.accountId),
      client,
    );

    /*
     * A draft written before migration 0211 resolved «امروز» has NULL here.
     * Resolve it against the draft's own branch rather than letting
     * `postJournalEntry` fall back to `CURRENT_DATE` — the database server's
     * date, UTC in the container — which is the whole defect this function
     * exists to remove.
     */
    const entryDate =
      draft.entryDate ?? (await locationBusinessToday(params.businessId, draft.locationId));

    const entryId = await postJournalEntry(client, {
      businessId: params.businessId,
      locationId: draft.locationId,
      entryDate,
      memo: draft.memo,
      sourceType: "manual",
      sourceId: null,
      createdBy: params.actorId,
      // Issue #867 — the reference the accountant typed with the draft is
      // metadata on the posted document, carried over exactly as stored.
      voucherReference: draft.voucherReference ?? null,
      lines: nonZero as JournalLine[],
    });
    /*
     * Who proposed it and who approved it, written onto the row that lives for
     * ever — because the draft that held the proposal is deleted three lines
     * below this one.
     *
     * `created_by` on the posted entry is the approver (the person whose
     * action created the posting, which is what that column has always meant);
     * `proposed_by`/`proposed_at` are the draft's, carried across by hand.
     * Without this the only surviving name on an approved journal was the
     * approver's, and an audit of «who put this entry in the books» answered
     * with the wrong person.
     */
    if (entryId) {
      await client.query(
        `UPDATE journal_entries
            SET proposed_by = $3, proposed_at = $4, approved_by = $5, approved_at = now(), draft_id = $6
          WHERE id = $1 AND business_id = $2`,
        [
          entryId,
          params.businessId,
          draft.proposedBy ?? draft.createdBy,
          draft.proposedAt ?? draft.createdAt,
          params.actorId,
          draft.id,
        ],
      );
    }
    // A failed post or transfer rolls back both the entry and the evidence links.
    if (!entryId) throw new ManualJournalError("posting_failed", 409);
    await client.query(
      `UPDATE journal_evidence SET draft_id = NULL, journal_entry_id = $3
        WHERE business_id = $1 AND draft_id = $2`,
      [params.businessId, draft.id, entryId],
    );
    // Settled *before* the draft is deleted — see `rejectDraft` for why the
    // order is load-bearing (`draft_id ON DELETE SET NULL`).
    await settleRecurringOccurrencesForDraft(client, {
      businessId: params.businessId,
      draftId: params.draftId,
      entryId: entryId ?? null,
    });
    const { rowCount } = await client.query(
      `DELETE FROM journal_entry_drafts WHERE id = $1 AND business_id = $2`,
      [params.draftId, params.businessId],
    );
    if (!rowCount) throw new ManualJournalError("draft_not_found", 404);
    await client.query("COMMIT");
    return { entryId: entryId! };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Reverses a posted manual entry: a new entry with every line's debit and
 * credit swapped, dated whenever it's recorded (not backdated into the
 * original's period). Only a manual entry may be reversed — an auto-posted
 * one (an order payment, a purchase receipt, …) already has its own
 * correction flow (a void, a refund, a return).
 */
export interface ReverseManualEntryParams {
  businessId: string;
  /**
   * The caller's active location — a *fallback*, never the routing.
   *
   * Both the reversing journal and its sync event follow the original entry's
   * own branch; where the accountant happens to be standing is not where the
   * document lives. This value is consulted only for a document that has no
   * branch at all, and only so the event has a queue to travel in (see
   * `reverseEntryInTransaction`).
   */
  locationId: string | null;
  entryId: string;
  actorId: string;
  memo?: string | null;
  entryDate?: string | null;
  sync?: { actorRole: Role; clientEventId?: string };
}

export async function reverseEntryInTransaction(
  client: PoolClient,
  params: ReverseManualEntryParams,
): Promise<{ entryId: string }> {
  const entryDate = normalizeEntryDate(params.entryDate);
  const { rows: entryRows } = await client.query<{
    id: string;
    location_id: string | null;
    source_type: string | null;
    memo: string | null;
    reverses_entry_id: string | null;
    reversed_at: string | null;
  }>(
    `SELECT id, location_id, source_type, memo, reverses_entry_id, reversed_at::text AS reversed_at
       FROM journal_entries
      WHERE id = $1 AND business_id = $2
      FOR UPDATE`,
    [params.entryId, params.businessId],
  );
  const original = entryRows[0];
  if (!original) throw new ManualJournalError("entry_not_found", 404);
  if (original.source_type !== "manual") throw new ManualJournalError("not_reversible", 409);
  if (original.reverses_entry_id) throw new ManualJournalError("cannot_reverse_a_reversal", 409);
  if (original.reversed_at) throw new ManualJournalError("already_reversed", 409);

  const { rows: lineRows } = await client.query<
    {
      account_id: string;
      debit: string;
      credit: string;
      cost_center_id: string | null;
      profit_center_id: string | null;
      department_id: string | null;
      detail_dimension_id: string | null;
    }
  >(
    `SELECT account_id, debit::text AS debit, credit::text AS credit,
            cost_center_id, profit_center_id, department_id, detail_dimension_id
       FROM journal_lines WHERE entry_id = $1 ORDER BY id`,
    [params.entryId],
  );
  if (lineRows.length === 0) throw new ManualJournalError("entry_has_no_lines", 409);

  const entryId = await postExactJournalEntry(client, {
    businessId: params.businessId,
    locationId: original.location_id,
    entryDate,
    // The default quotes the original's memo as the journal *shows* it
    // (issue #1060): identical for a manual original today — a person's own
    // text is never rewritten — and it keeps a future system original from
    // re-persisting its historical English memo into the reversing document.
    memo:
      (typeof params.memo === "string" ? params.memo.trim() : "") ||
      systemJournalMemo("journal_reversal", {
        originalMemo: journalMemoForDisplay(original.memo, original.source_type) ?? "",
      }),
    sourceType: "manual",
    sourceId: null,
    createdBy: params.actorId,
    lines: lineRows.map((line) => ({
      accountId: line.account_id,
      debit: line.credit as RialText,
      credit: line.debit as RialText,
      // Mirrored, not re-decided: the reversal undoes what the original recorded,
      // and must do so even if a value has since been archived (issue #868).
      dimensions: dimensionsFromColumns(line),
    })),
    dimensionMirror: true,
  });
  await client.query("UPDATE journal_entries SET reverses_entry_id = $2 WHERE id = $1", [entryId, params.entryId]);
  await client.query("UPDATE journal_entries SET reversed_at = now(), reversed_by = $2 WHERE id = $1", [params.entryId, params.actorId]);
  /*
   * The outbox event is routed by the *original document's* branch, never by
   * the approver's currently active one.
   *
   * The reversing journal is posted to `original.location_id` (right above),
   * but the event used to carry `params.locationId` — which the route reads
   * from `resolveActiveLocation(session)`, i.e. wherever the accountant
   * happens to be standing. `accounting.manual_journal.reversed` is registered
   * with `locationRule: "event_location"` and `sync-outbox.ts` routes
   * cloud/site delivery by that value, so an accountant active in Branch B
   * reversing Branch A's journal wrote the row to A and queued the event for
   * B: the desktop at A never learned its own document had been reversed, and
   * the one at B was handed an entry id it does not own. In a hybrid
   * deployment that is a permanent divergence, not a delayed one.
   *
   * The caller's branch survives only as a last resort, for a document that
   * has none of its own (`location_id IS NULL` — a business-wide entry, or a
   * single-location business that predates branches). `sync_events.location_id`
   * is NOT NULL and a site's own writes reach the central server only through
   * this queue, so dropping the event there would lose a desktop's reversal
   * rather than merely delay it. Delivering it to the actor's branch is safe
   * because the applying side derives the branch from the original too: the
   * handler's `locationId` is an envelope, not an instruction.
   */
  const syncLocationId = original.location_id ?? params.locationId;
  if (params.sync && syncLocationId) await appendSyncOutboxEvent(client, {
    locationId: syncLocationId,
    clientEventId: params.sync.clientEventId ?? `journal:reverse:${params.entryId}`,
    eventType: "accounting.manual_journal.reversed",
    payload: { entryId: params.entryId, memo: params.memo ?? null, entryDate: params.entryDate ?? null },
    actorUserId: params.actorId,
    actorRole: params.sync.actorRole,
  });
  return { entryId: entryId! };
}

export async function reverseEntry(params: ReverseManualEntryParams): Promise<{ entryId: string }> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await reverseEntryInTransaction(client, params);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
