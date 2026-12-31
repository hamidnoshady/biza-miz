/**
 * Persisted Template Studio service (issue #1590 / ESH-233, migration 0352).
 *
 * Mirrors the authored-tour catalogue rules: append-only revisions, explicit
 * expectedVersion concurrency, publish gate + synthetic simulation before a
 * version becomes live, rollback by appending a copy of an earlier published
 * revision, and tenant reads limited to the live published revision. Every
 * registry write is platform-scoped; tenant galleries only read published
 * definitions merged over the typed seed catalogue.
 */
import { query, withoutTenantScopeTransaction, type PoolClient } from "../db";
import { platformAudit } from "../platform-auth";
import { PLAYBOOK_CATALOG, playbookByKey } from "./catalog";
import type { PlaybookTemplate } from "./types";
import {
  applyPublishedOverrides,
  previewStudioTemplate,
  sameCanonicalBinding,
  STUDIO_TEMPLATE_KEY,
  type ParsedStudioTemplateInput,
  type StudioTemplateRecord,
  type StudioTemplateRevision,
  type StudioTemplateStatus,
} from "./studio-persistence";

export type StudioServiceErrorCode =
  | "not_found"
  | "version_conflict"
  | "already_published"
  | "version_not_bumped"
  | "not_publishable"
  | "immutable_binding"
  | "invalid_content";

export class StudioServiceError extends Error {
  readonly code: StudioServiceErrorCode;
  readonly detail: string;
  constructor(code: StudioServiceErrorCode, detail = "") {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

type TemplateRow = {
  id: string;
  template_key: string;
  definition: PlaybookTemplate;
  status: StudioTemplateStatus;
  version: number;
  published_version: number | null;
  updated_by: string;
  updated_at: Date | string;
  published_at: Date | string | null;
};

type RevisionRow = {
  version: number;
  definition: PlaybookTemplate;
  created_by: string;
  created_at: Date | string;
  published_at: Date | string | null;
};

const TEMPLATE_COLUMNS =
  "id, template_key, definition, status, version, published_version, updated_by, updated_at, published_at";

function iso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapTemplate(row: TemplateRow): StudioTemplateRecord {
  return {
    id: row.id,
    templateKey: row.template_key,
    template: row.definition,
    status: row.status,
    version: row.version,
    publishedVersion: row.published_version,
    updatedBy: row.updated_by,
    updatedAt: iso(row.updated_at)!,
    publishedAt: iso(row.published_at),
  };
}

function liveVersionOf(row: { live_version?: number | null; published_version?: number | null }): number | null {
  return row.live_version ?? row.published_version ?? null;
}

function mapRevision(
  row: RevisionRow,
  liveVersion: number | null,
): StudioTemplateRevision {
  return {
    version: row.version,
    template: row.definition,
    createdBy: row.created_by,
    createdAt: iso(row.created_at)!,
    publishedAt: iso(row.published_at),
    live: liveVersion !== null && row.version === liveVersion,
  };
}

function platformWrite<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withoutTenantScopeTransaction("platform", fn);
}

/**
 * Audit inside the caller's mutation transaction. `platformAudit` uses the
 * supplied transaction client, so a failed audit insert aborts and rolls back
 * the state change instead of leaving an unaudited commit behind.
 */
async function auditStudio(
  client: PoolClient,
  entry: Parameters<typeof platformAudit>[0],
): Promise<void> {
  await platformAudit(entry, { query: (sql, values) => client.query(sql, values) });
}

/** Existing rows require the exact revision the editor read; omission is create-only. */
function requireExpectedVersion(expectedVersion: number | null | undefined): number {
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    throw new StudioServiceError(
      "version_conflict",
      "expectedVersion is required for an existing template; reload it and retry",
    );
  }
  return expectedVersion;
}

function requireKey(templateKey: string): void {
  if (!STUDIO_TEMPLATE_KEY.test(templateKey) || !playbookByKey(templateKey)) {
    throw new StudioServiceError("not_found");
  }
}

function assertBinding(template: PlaybookTemplate): void {
  const canonical = playbookByKey(template.key);
  if (!canonical || !sameCanonicalBinding(canonical, template)) {
    throw new StudioServiceError(
      "immutable_binding",
      "key, owning app and execution binding cannot change in the Template Studio",
    );
  }
}

function assertPublishable(template: PlaybookTemplate): void {
  const preview = previewStudioTemplate(template);
  if (!preview.publishable) {
    throw new StudioServiceError(
      "not_publishable",
      preview.problems.map((p) => p.messageFa).join("; "),
    );
  }
}

// ---------------------------------------------------------------------------
// Console reads
// ---------------------------------------------------------------------------

export async function listStudioTemplates(): Promise<StudioTemplateRecord[]> {
  const { rows } = await query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM playbook_templates ORDER BY template_key`,
  );
  return rows.map(mapTemplate);
}

export async function getStudioTemplate(templateKey: string): Promise<StudioTemplateRecord | null> {
  if (!STUDIO_TEMPLATE_KEY.test(templateKey)) return null;
  const { rows } = await query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM playbook_templates WHERE template_key = $1`,
    [templateKey],
  );
  return rows[0] ? mapTemplate(rows[0]) : null;
}

/** Revision history, newest first, with the live revision marked. */
export async function listStudioTemplateRevisions(templateKey: string): Promise<StudioTemplateRevision[]> {
  if (!STUDIO_TEMPLATE_KEY.test(templateKey)) return [];
  const { rows } = await query<RevisionRow & { live_version: number | null }>(
    `SELECT r.version, r.definition, r.created_by, r.created_at, r.published_at,
            t.published_version AS live_version
       FROM playbook_template_revisions r
       JOIN playbook_templates t ON t.id = r.template_id
      WHERE t.template_key = $1
      ORDER BY r.version DESC`,
    [templateKey],
  );
  return rows.map((row) => mapRevision(row, liveVersionOf(row)));
}

// ---------------------------------------------------------------------------
// Console writes
// ---------------------------------------------------------------------------

export interface SavedStudioTemplate {
  id: string;
  templateKey: string;
  version: number;
  created: boolean;
}

export async function saveStudioTemplate(
  input: ParsedStudioTemplateInput,
  actor: string,
  expectedVersion?: number | null,
): Promise<SavedStudioTemplate> {
  assertBinding(input.template);
  return platformWrite(async (client) => {
    const existing = await query<TemplateRow>(
      `SELECT ${TEMPLATE_COLUMNS} FROM playbook_templates WHERE template_key = $1 FOR UPDATE`,
      [input.templateKey],
    );
    const current = existing.rows[0];

    if (!current) {
      if (expectedVersion !== undefined && expectedVersion !== null) {
        throw new StudioServiceError("not_found");
      }
      const { rows } = await query<{ id: string; version: number }>(
        `INSERT INTO playbook_templates
           (template_key, definition, status, version, created_by, updated_by)
         VALUES ($1, $2::jsonb, 'draft', 1, $3, $3)
         RETURNING id, version`,
        [input.templateKey, JSON.stringify(input.template), actor],
      );
      const { id, version } = rows[0];
      await insertRevision(id, version, input.template, actor);
      await auditStudio(client, {
        adminId: actor,
        action: "template_studio.create",
        entity: "playbook_templates",
        entityId: id,
        payload: {
          templateKey: input.templateKey,
          version,
          templateVersion: input.template.version,
        },
      });
      return { id, templateKey: input.templateKey, version, created: true };
    }

    const expected = requireExpectedVersion(expectedVersion);
    if (current.version !== expected) {
      throw new StudioServiceError("version_conflict");
    }

    await assertSemanticVersionFresh(current.id, input.template.version);

    const { rows } = await query<{ version: number }>(
      `UPDATE playbook_templates
          SET definition = $2::jsonb, version = version + 1,
              updated_by = $3, updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [current.id, JSON.stringify(input.template), actor],
    );
    const version = rows[0].version;
    await insertRevision(current.id, version, input.template, actor);
    await auditStudio(client, {
      adminId: actor,
      action: "template_studio.save",
      entity: "playbook_templates",
      entityId: current.id,
      payload: {
        templateKey: input.templateKey,
        version,
        templateVersion: input.template.version,
      },
    });
    return { id: current.id, templateKey: input.templateKey, version, created: false };
  });
}

async function insertRevision(
  templateId: string,
  version: number,
  definition: PlaybookTemplate,
  actor: string,
  published = false,
): Promise<void> {
  await query(
    `INSERT INTO playbook_template_revisions
       (template_id, version, definition, created_by, published_at)
     VALUES ($1, $2, $3::jsonb, $4, ${published ? "now()" : "NULL"})`,
    [templateId, version, JSON.stringify(definition), actor],
  );
}

export async function publishStudioTemplate(
  templateKey: string,
  actor: string,
  expectedVersion: number,
): Promise<StudioTemplateRecord> {
  const expected = requireExpectedVersion(expectedVersion);
  return platformWrite(async (client) => {
    const template = await lockTemplate(templateKey);
    if (template.version !== expected) {
      throw new StudioServiceError("version_conflict");
    }
    if (template.status === "published" && template.published_version === template.version) {
      throw new StudioServiceError("already_published");
    }
    const revision = await currentRevision(template);
    assertBinding(revision.definition);
    await assertSemanticVersionFresh(template.id, revision.definition.version);
    assertPublishable(revision.definition);
    await query(
      `UPDATE playbook_templates
          SET status = 'published', published_version = version,
              published_at = coalesce(published_at, now()),
              updated_by = $2, updated_at = now()
        WHERE id = $1`,
      [template.id, actor],
    );
    await query(
      `UPDATE playbook_template_revisions
          SET published_at = coalesce(published_at, now())
        WHERE template_id = $1 AND version = $2`,
      [template.id, template.version],
    );
    const updated = (await getStudioTemplate(templateKey))!;
    await auditStudio(client, {
      adminId: actor,
      action: "template_studio.publish",
      entity: "playbook_templates",
      entityId: updated.id,
      payload: {
        templateKey: updated.templateKey,
        version: updated.publishedVersion,
        templateVersion: updated.template.version,
      },
    });
    return updated;
  });
}

/**
 * Restores an earlier previously-published revision by appending a copy as a
 * NEW version and making it live. Launched playbook instances keep their own
 * `template_version` + config snapshot and are never mutated.
 */
export async function rollbackStudioTemplate(
  templateKey: string,
  toVersion: number,
  actor: string,
  expectedVersion: number,
): Promise<StudioTemplateRecord> {
  const expected = requireExpectedVersion(expectedVersion);
  return platformWrite(async (client) => {
    const template = await lockTemplate(templateKey);
    if (template.version !== expected) {
      throw new StudioServiceError("version_conflict");
    }
    if (!Number.isInteger(toVersion) || toVersion < 1) {
      throw new StudioServiceError("not_found");
    }
    if (template.published_version === toVersion) {
      throw new StudioServiceError("already_published", "that revision is already live");
    }
    const target = await revisionByVersion(template.id, toVersion);
    if (!target) throw new StudioServiceError("not_found");
    if (target.published_at === null) {
      throw new StudioServiceError("not_publishable", "rollback target was never published");
    }
    assertBinding(target.definition);
    assertPublishable(target.definition);

    const { rows } = await query<{ version: number }>(
      `UPDATE playbook_templates
          SET definition = $2::jsonb, version = version + 1,
              status = 'published', published_version = version + 1,
              updated_by = $3, updated_at = now(),
              published_at = coalesce(published_at, now())
        WHERE id = $1
        RETURNING version`,
      [template.id, JSON.stringify(target.definition), actor],
    );
    const newVersion = rows[0].version;
    await insertRevision(template.id, newVersion, target.definition, actor, true);
    const updated = (await getStudioTemplate(templateKey))!;
    await auditStudio(client, {
      adminId: actor,
      action: "template_studio.rollback",
      entity: "playbook_templates",
      entityId: updated.id,
      payload: {
        templateKey: updated.templateKey,
        restoredFrom: toVersion,
        version: updated.publishedVersion,
        templateVersion: updated.template.version,
      },
    });
    return updated;
  });
}

/** Removes the template from tenant galleries while preserving immutable history. */
export async function archiveStudioTemplate(
  templateKey: string,
  actor: string,
): Promise<StudioTemplateRecord> {
  return platformWrite(async (client) => {
    const template = await lockTemplate(templateKey);
    await query(
      `UPDATE playbook_templates
          SET status = 'archived', updated_by = $2, updated_at = now()
        WHERE id = $1`,
      [template.id, actor],
    );
    const updated = (await getStudioTemplate(templateKey))!;
    await auditStudio(client, {
      adminId: actor,
      action: "template_studio.archive",
      entity: "playbook_templates",
      entityId: updated.id,
      payload: { templateKey: updated.templateKey },
    });
    return updated;
  });
}

async function lockTemplate(templateKey: string): Promise<TemplateRow> {
  requireKey(templateKey);
  const { rows } = await query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM playbook_templates WHERE template_key = $1 FOR UPDATE`,
    [templateKey],
  );
  if (!rows[0]) throw new StudioServiceError("not_found");
  return rows[0];
}

/** A semantic version once published is immutable; edits must bump past every published version. */
async function assertSemanticVersionFresh(templateId: string, semanticVersion: string): Promise<void> {
  const { rows } = await query<{ version: number }>(
    `SELECT version
       FROM playbook_template_revisions
      WHERE template_id = $1
        AND published_at IS NOT NULL
        AND definition->>'version' = $2
      LIMIT 1`,
    [templateId, semanticVersion],
  );
  if (rows[0]) {
    throw new StudioServiceError(
      "version_not_bumped",
      `published version ${semanticVersion} is immutable; bump the semantic version`,
    );
  }
}

async function revisionByVersion(templateId: string, version: number): Promise<RevisionRow | null> {
  const { rows } = await query<RevisionRow>(
    `SELECT version, definition, created_by, created_at, published_at
       FROM playbook_template_revisions
      WHERE template_id = $1 AND version = $2`,
    [templateId, version],
  );
  return rows[0] ?? null;
}

async function currentRevision(template: TemplateRow): Promise<RevisionRow> {
  const revision = await revisionByVersion(template.id, template.version);
  if (!revision) {
    throw new StudioServiceError(
      "invalid_content",
      "the working copy revision is missing; save the template again",
    );
  }
  return revision;
}

// ---------------------------------------------------------------------------
// Tenant-facing published reads
// ---------------------------------------------------------------------------

/**
 * Valid published definitions merged over the typed seed catalogue. Used by
 * `/api/playbooks` so a Studio publish changes the tenant gallery, while an
 * invalid/archived/draft row is ignored and the seed remains as fallback.
 */
export async function effectivePlaybookCatalog(): Promise<PlaybookTemplate[]> {
  const { rows } = await query<{ definition: PlaybookTemplate }>(
    `SELECT r.definition
       FROM playbook_templates t
       JOIN playbook_template_revisions r
         ON r.template_id = t.id AND r.version = t.published_version
      WHERE t.status = 'published'`,
  );
  const overrides = rows.flatMap((row) => {
    try {
      const definition = row.definition;
      if (!definition || typeof definition !== "object") return [];
      const canonical = playbookByKey(definition.key);
      if (!canonical || !sameCanonicalBinding(canonical, definition)) return [];
      if (definition.publicationState !== "published") return [];
      const preview = previewStudioTemplate(definition);
      return preview.publishable ? [definition] : [];
    } catch {
      return [];
    }
  });
  return applyPublishedOverrides(PLAYBOOK_CATALOG, overrides);
}

export async function effectivePlaybookByKey(key: string): Promise<PlaybookTemplate | null> {
  const catalog = await effectivePlaybookCatalog();
  return catalog.find((entry) => entry.key === key) ?? null;
}
