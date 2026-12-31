import { NextRequest, NextResponse } from "next/server";
import {
  platformAudit,
  requirePlatformAdmin,
  requirePlatformCapability,
  withPlatformScope,
} from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import {
  archiveStudioTemplate,
  getStudioTemplate,
  listStudioTemplateRevisions,
  publishStudioTemplate,
  rollbackStudioTemplate,
} from "@/lib/playbooks/studio-service";
import { studioError } from "../studio-error";

/**
 * One authored template: working copy + immutable revision history + lifecycle.
 *
 * GET  any platform admin.
 * POST `{ action: "publish" | "rollback" | "archive", … }` needs
 *      `template_studio.publish`, and publish/rollback also require recent
 *      re-authentication. Every successful lifecycle action is audited.
 */
export const GET = withPlatformScope(
  async (_request: NextRequest, context: { params: Promise<{ templateKey: string }> }) => {
    const { error } = await requirePlatformAdmin();
    if (error) return error;
    const { templateKey } = await context.params;
    const template = await getStudioTemplate(templateKey);
    if (!template) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({
      template,
      revisions: await listStudioTemplateRevisions(templateKey),
    });
  },
);

export const POST = withPlatformScope(
  async (request: NextRequest, context: { params: Promise<{ templateKey: string }> }) => {
    const { session, error } = await requirePlatformCapability("template_studio.publish");
    if (error) return error;

    const { templateKey } = await context.params;
    const body: unknown = await request.json().catch(() => null);
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
    const action = raw?.action;

    try {
      if (action === "publish") {
        const recentError = requireRecentAuth(session);
        if (recentError) return recentError;
        const expected = raw?.version;
        const template = await publishStudioTemplate(
          templateKey,
          session.padmin,
          typeof expected === "number" && Number.isInteger(expected) ? expected : null,
        );
        await audited(session.padmin, "template_studio.publish", template.id, {
          templateKey: template.templateKey,
          version: template.publishedVersion,
          templateVersion: template.template.version,
        });
        return NextResponse.json({ ok: true, template });
      }
      if (action === "rollback") {
        const recentError = requireRecentAuth(session);
        if (recentError) return recentError;
        const toVersion = raw?.toVersion;
        if (typeof toVersion !== "number" || !Number.isInteger(toVersion)) {
          return NextResponse.json({ error: "bad_request", detail: "toVersion is required" }, { status: 400 });
        }
        const template = await rollbackStudioTemplate(templateKey, toVersion, session.padmin);
        await audited(session.padmin, "template_studio.rollback", template.id, {
          templateKey: template.templateKey,
          restoredFrom: toVersion,
          version: template.publishedVersion,
          templateVersion: template.template.version,
        });
        return NextResponse.json({ ok: true, template });
      }
      if (action === "archive") {
        const template = await archiveStudioTemplate(templateKey, session.padmin);
        await audited(session.padmin, "template_studio.archive", template.id, {
          templateKey: template.templateKey,
        });
        return NextResponse.json({ ok: true, template });
      }
      return NextResponse.json({ error: "bad_request", detail: "unknown action" }, { status: 400 });
    } catch (err) {
      return studioError(err);
    }
  },
);

async function audited(
  adminId: string,
  action: string,
  entityId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await platformAudit({ adminId, action, entity: "playbook_templates", entityId, payload });
}
