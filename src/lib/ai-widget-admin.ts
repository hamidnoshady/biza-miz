/**
 * Issue #799 §22 (Wave 10) — the **platform** half of the AI widget catalogue.
 *
 * §22's last sentence is the requirement this file exists for: \"Super-admin
 * should be able to provide recommended industry widgets without preventing
 * users from creating their own.\" That is exactly the shape of the two tables
 * migration 0188 created, and it is worth writing down because it is easy to
 * break by accident:
 *
 *   * `ai_widget_templates` rows with `business_id IS NULL` are the **platform
 *     catalogue** — what a business of an industry is *offered* (never imposed)
 *     through `listRecommendedAiWidgets`. This module owns those rows, and only
 *     those rows: a tenant-scoped template is not the platform's to edit.
 *   * `ai_widgets` rows are a **member's own widgets**. Nothing here inserts,
 *     updates or deletes one. A recommendation is an offer in the "add a widget"
 *     list, and a user who never takes it is unaffected; a user who writes
 *     their own prompt is equally unaffected. §22's sentence is therefore true
 *     by construction rather than by careful UI.
 *
 * Reject unregistered eligibility keys instead of silently dropping a
 * constraint and widening the audience. A widget's prompt still runs under
 * the viewer's own permissions; editing a recommendation never grants access.
 *
 * `enabled = false` is the delete: a template that has been taken by somebody
 * is referenced by `ai_widgets.template_id` (`ON DELETE SET NULL`), so removing
 * the row would silently orphan the provenance of existing widgets. Disabling
 * keeps the history and stops the offer, which is what an operator actually
 * means when they retire a recommendation.
 */
import { query } from "./db";
import {
  AI_WIDGET_OUTPUT_FORMATS,
  validateWidgetTemplateInput,
  type AiWidgetOutputFormat,
  type WidgetFieldErrors,
  type WidgetInputError,
  type WidgetTemplateInput,
} from "./ai-widget-template-policy";

export {
  WIDGET_TEMPLATE_INDUSTRIES, widgetTemplateIndustryOptions, type WidgetTemplateIndustry, type WidgetTemplateInput,
} from "./ai-widget-template-policy";

export interface AiWidgetTemplate {
  id: string;
  name: string;
  description: string;
  // Preserve old catalogue keys so they can be inspected and corrected, not silently widened.
  industry: string;
  sourceApp: string;
  prompt: string;
  outputFormat: AiWidgetOutputFormat;
  requiredPermissions: string[];
  defaultWidth: number;
  defaultHeight: number;
  enabled: boolean;
  version: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface TemplateRow extends Record<string, unknown> {
  id: string;
  name: string;
  description: string;
  industry: string;
  source_app: string;
  prompt: string;
  output_format: string;
  required_permissions: string[];
  default_width: number;
  default_height: number;
  enabled: boolean;
  version: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const OUTPUT_FORMATS = new Set<string>(AI_WIDGET_OUTPUT_FORMATS);

function toTemplate(row: TemplateRow): AiWidgetTemplate {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    industry: row.industry,
    sourceApp: row.source_app,
    prompt: row.prompt,
    outputFormat: OUTPUT_FORMATS.has(row.output_format)
      ? (row.output_format as AiWidgetOutputFormat)
      : "summary",
    requiredPermissions: [...new Set((row.required_permissions ?? []).filter((value) => typeof value === "string"))],
    defaultWidth: row.default_width,
    defaultHeight: row.default_height,
    enabled: row.enabled,
    version: row.version,
    createdBy: row.created_by,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const TEMPLATE_COLUMNS = `id, name, description, industry, source_app, prompt, output_format,
                          required_permissions, default_width, default_height, enabled,
                          version, created_by, created_at, updated_at`;

/** Every platform recommendation, enabled or retired, industry by industry. */
export async function listAiWidgetTemplates(): Promise<AiWidgetTemplate[]> {
  const { rows } = await query<TemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM ai_widget_templates
      WHERE business_id IS NULL
      ORDER BY industry, enabled DESC, created_at, name`,
  );
  return rows.map(toTemplate);
}

export type WidgetTemplateSaveResult =
  | { ok: true; template: AiWidgetTemplate }
  | { ok: false; error: WidgetInputError | "version_conflict"; fields?: WidgetFieldErrors };

/** Creates or updates a platform recommendation; omitted status preserves existing offers. */
export async function saveAiWidgetTemplate(
  adminId: string,
  input: WidgetTemplateInput & { expectedVersion?: unknown },
): Promise<WidgetTemplateSaveResult> {
  const validation = validateWidgetTemplateInput(input);
  if (!validation.ok) return validation;
  const normalized = validation.input;
  const { expectedVersion } = input;
  if (expectedVersion !== undefined && (!normalized.id || typeof expectedVersion !== "number" ||
    !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2_147_483_647)) {
    return { ok: false, error: "invalid_request" };
  }

  if (normalized.id) {
    const { rows } = await query<TemplateRow>(
      `UPDATE ai_widget_templates
          SET name = $2, description = $3, industry = $4, source_app = $5, prompt = $6,
              output_format = $7, required_permissions = $8, default_width = $9,
              default_height = $10, enabled = coalesce($11, enabled), version = version + 1, updated_at = now()
        WHERE id = $1 AND business_id IS NULL AND ($12::integer IS NULL OR version = $12)
        RETURNING ${TEMPLATE_COLUMNS}`,
      [
        normalized.id,
        normalized.name,
        normalized.description,
        normalized.industry,
        normalized.sourceApp,
        normalized.prompt,
        normalized.outputFormat,
        normalized.requiredPermissions,
        normalized.width,
        normalized.height,
        normalized.enabled ?? null,
        expectedVersion ?? null,
      ],
    );
    if (!rows[0]) {
      // The UPDATE is the atomic check. Only classify a miss, never disclose tenant rows.
      if (expectedVersion !== undefined) {
        const existing = await query("SELECT id FROM ai_widget_templates WHERE id = $1 AND business_id IS NULL", [normalized.id]);
        if (existing.rows.length) return { ok: false, error: "version_conflict" };
      }
      return { ok: false, error: "template_not_found" };
    }
    return { ok: true, template: toTemplate(rows[0]) };
  }

  const { rows } = await query<TemplateRow>(
    `INSERT INTO ai_widget_templates
       (business_id, name, description, industry, source_app, prompt, output_format,
        required_permissions, default_width, default_height, enabled, created_by)
     VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${TEMPLATE_COLUMNS}`,
    [
      normalized.name,
      normalized.description,
      normalized.industry,
      normalized.sourceApp,
      normalized.prompt,
      normalized.outputFormat,
      normalized.requiredPermissions,
      normalized.width,
      normalized.height,
      normalized.enabled ?? true,
      `platform:${adminId}`,
    ],
  );
  return { ok: true, template: toTemplate(rows[0]) };
}

/** Offers or retires one recommendation. Retiring keeps the row (see the header). */
export async function setAiWidgetTemplateEnabled(
  id: string,
  enabled: boolean,
): Promise<AiWidgetTemplate | null> {
  const { rows } = await query<TemplateRow>(
    `UPDATE ai_widget_templates
        SET enabled = $2, version = version + 1, updated_at = now()
      WHERE id = $1 AND business_id IS NULL
      RETURNING ${TEMPLATE_COLUMNS}`,
    [id, enabled],
  );
  return rows[0] ? toTemplate(rows[0]) : null;
}
