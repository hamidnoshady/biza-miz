/**
 * GitHub #1586 — persistence for the wizard's shared form drafts.
 *
 * One row per (business, step) with optimistic concurrency:
 * `expectedRevision` must match the current revision or the whole patch is
 * refused with the newer draft (never a silent overwrite). AI, manual and
 * upload sources all write this same draft through `setup-fields.ts`
 * normalization — this module never writes domain state or progress markers.
 */
import { withTenantTransaction } from "./db";
import {
  getSetupFieldSchema,
  mergeSetupPatch,
  sanitizeSetupFieldPatch,
  normalizeSetupFieldValue,
  schemaField,
  type SetupFieldError,
  type SetupFieldMeta,
  type SetupSchemaContext,
} from "./setup-fields";

export type SetupDraftSource = "manual" | "ai" | "upload";

export interface SetupDraft {
  step: string;
  revision: number;
  values: Record<string, unknown>;
  fieldMeta: Record<string, SetupFieldMeta>;
  updatedAt: string | null;
  updatedBy: string | null;
}

export function emptySetupDraft(step: string): SetupDraft {
  return {
    step,
    revision: 0,
    values: {},
    fieldMeta: {},
    updatedAt: null,
    updatedBy: null,
  };
}

interface DraftRow extends Record<string, unknown> {
  step: string;
  revision: number;
  values: Record<string, unknown> | null;
  field_meta: Record<string, SetupFieldMeta> | null;
  updated_at: string | Date | null;
  updated_by: string | null;
}

function mapRow(row: DraftRow): SetupDraft {
  return {
    step: row.step,
    revision: Number(row.revision ?? 0),
    values: row.values && typeof row.values === "object" && !Array.isArray(row.values) ? row.values : {},
    fieldMeta:
      row.field_meta && typeof row.field_meta === "object" && !Array.isArray(row.field_meta)
        ? row.field_meta
        : {},
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
  };
}

export async function getSetupDraft(businessId: string, step: string): Promise<SetupDraft> {
  const schema = getSetupFieldSchema(step);
  if (!schema) return emptySetupDraft(step);
  const { query } = await import("./db");
  const { rows } = await query<DraftRow>(
    `SELECT step, revision, values, field_meta, updated_at, updated_by
       FROM setup_form_drafts
      WHERE business_id = $1 AND step = $2`,
    [businessId, step],
  );
  return rows[0] ? mapRow(rows[0]) : emptySetupDraft(step);
}

export type DraftPatchResult =
  | {
      ok: true;
      draft: SetupDraft;
      accepted: Record<string, unknown>;
      rejected: SetupFieldError[];
      needsReview: string[];
    }
  | {
      ok: false;
      conflict: true;
      draft: SetupDraft;
    }
  | {
      ok: false;
      conflict: false;
      error: "unknown_step" | "invalid_patch";
    };

function normalizeManualPatch(
  step: string,
  raw: Record<string, unknown>,
  context: SetupSchemaContext,
): { accepted: Record<string, unknown>; rejected: SetupFieldError[]; needsReview: string[] } {
  const schema = getSetupFieldSchema(step);
  if (!schema) return { accepted: {}, rejected: [{ field: "*", code: "unknown_step" }], needsReview: [] };
  const accepted: Record<string, unknown> = {};
  const rejected: SetupFieldError[] = [];
  const needsReview: string[] = [];
  for (const [id, value] of Object.entries(raw)) {
    const field = schemaField(schema, id);
    if (!field) continue; // forms may carry UI-only keys; drafts store schema fields only
    if (field.persist === false) continue; // credentials are never persisted
    const normalized = normalizeSetupFieldValue(field, value, context);
    if (!normalized.ok) {
      rejected.push({ field: id, code: normalized.code });
      continue;
    }
    accepted[id] = normalized.ok && normalized.value !== undefined ? normalized.value : null;
    if (field.sensitive && accepted[id] !== null) needsReview.push(id);
  }
  return { accepted, rejected, needsReview };
}

export async function applySetupDraftPatch(params: {
  businessId: string;
  step: string;
  expectedRevision: number;
  patch: Record<string, unknown>;
  source: SetupDraftSource;
  actorUserId: string | null;
  context?: SetupSchemaContext;
}): Promise<DraftPatchResult> {
  const { businessId, step, expectedRevision, patch, source, actorUserId } = params;
  const context = params.context ?? {};
  const schema = getSetupFieldSchema(step);
  if (!schema) return { ok: false, conflict: false, error: "unknown_step" };
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    return { ok: false, conflict: false, error: "invalid_patch" };
  }

  const sanitized =
    source === "ai"
      ? sanitizeSetupFieldPatch(schema, patch, context)
      : normalizeManualPatch(step, patch, context);

  return withTenantTransaction(businessId, async (client) => {
    // Serialize per (business, step) even when the row does not exist yet.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      [businessId, `setup_form_drafts:${step}`],
    );
    const { rows } = await client.query<DraftRow>(
      `SELECT step, revision, values, field_meta, updated_at, updated_by
         FROM setup_form_drafts
        WHERE business_id = $1 AND step = $2
        FOR UPDATE`,
      [businessId, step],
    );
    const current = rows[0] ? mapRow(rows[0]) : emptySetupDraft(step);
    if (current.revision !== expectedRevision) {
      return { ok: false, conflict: true, draft: current };
    }
    if (Object.keys(sanitized.accepted).length === 0 && sanitized.rejected.length > 0) {
      return {
        ok: false,
        conflict: false,
        error: "invalid_patch",
      };
    }
    const merged = mergeSetupPatch(
      schema,
      current.values,
      current.fieldMeta,
      sanitized.accepted,
      source,
      actorUserId,
    );
    const nextRevision = current.revision + 1;
    let saved: DraftRow;
    if (rows.length === 0) {
      const inserted = await client.query<DraftRow>(
        `INSERT INTO setup_form_drafts (business_id, step, revision, values, field_meta, updated_by)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
         RETURNING step, revision, values, field_meta, updated_at, updated_by`,
        [
          businessId,
          step,
          nextRevision,
          JSON.stringify(merged.values),
          JSON.stringify(merged.fieldMeta),
          actorUserId,
        ],
      );
      saved = inserted.rows[0]!;
    } else {
      const updated = await client.query<DraftRow>(
        `UPDATE setup_form_drafts
            SET revision = $3,
                values = $4::jsonb,
                field_meta = $5::jsonb,
                updated_by = $6,
                updated_at = now()
          WHERE business_id = $1 AND step = $2
          RETURNING step, revision, values, field_meta, updated_at, updated_by`,
        [
          businessId,
          step,
          nextRevision,
          JSON.stringify(merged.values),
          JSON.stringify(merged.fieldMeta),
          actorUserId,
        ],
      );
      saved = updated.rows[0]!;
    }
    return {
      ok: true,
      draft: mapRow(saved),
      accepted: sanitized.accepted,
      rejected: sanitized.rejected,
      needsReview: sanitized.needsReview,
    };
  });
}

export async function deleteSetupDraft(businessId: string, step: string): Promise<void> {
  const { query } = await import("./db");
  await query(`DELETE FROM setup_form_drafts WHERE business_id = $1 AND step = $2`, [
    businessId,
    step,
  ]);
}
