import { NextRequest, NextResponse } from "next/server";
import {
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
 *      re-authentication plus the exact working-copy `version` (and rollback
 *      target `toVersion`). State + audit commit atomically in the service.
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
        const expectedVersion = parsePositiveInteger(raw?.version);
        if (expectedVersion === null) {
          return NextResponse.json(
            { error: "bad_request", detail: "version must be a positive integer" },
            { status: 400 },
          );
        }
        const recentError = requireRecentAuth(session);
        if (recentError) return recentError;
        const template = await publishStudioTemplate(templateKey, session.padmin, expectedVersion);
        return NextResponse.json({ ok: true, template });
      }
      if (action === "rollback") {
        const toVersion = parsePositiveInteger(raw?.toVersion);
        if (toVersion === null) {
          return NextResponse.json(
            { error: "bad_request", detail: "toVersion must be a positive integer" },
            { status: 400 },
          );
        }
        const expectedVersion = parsePositiveInteger(raw?.version);
        if (expectedVersion === null) {
          return NextResponse.json(
            { error: "bad_request", detail: "version must be a positive integer" },
            { status: 400 },
          );
        }
        const recentError = requireRecentAuth(session);
        if (recentError) return recentError;
        const template = await rollbackStudioTemplate(
          templateKey,
          toVersion,
          session.padmin,
          expectedVersion,
        );
        return NextResponse.json({ ok: true, template });
      }
      if (action === "archive") {
        const template = await archiveStudioTemplate(templateKey, session.padmin);
        return NextResponse.json({ ok: true, template });
      }
      return NextResponse.json({ error: "bad_request", detail: "unknown action" }, { status: 400 });
    } catch (err) {
      return studioError(err);
    }
  },
);

function parsePositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}
