import { NextRequest, NextResponse } from "next/server";
import {
  platformAudit,
  requirePlatformAdmin,
  requirePlatformCapability,
  withPlatformScope,
} from "@/lib/platform-auth";
import { parseStudioTemplateInput } from "@/lib/playbooks/studio-persistence";
import { listStudioTemplates, saveStudioTemplate } from "@/lib/playbooks/studio-service";
import { studioError } from "./studio-error";

/**
 * Superadmin Template Studio registry (issue #1590 / ESH-233, migration 0352).
 *
 * GET  lists authored canonical-template working copies (any platform admin).
 * POST validates and saves a new working-copy revision; needs
 * `template_studio.edit`. The canonical execution binding cannot be changed,
 * expectedVersion prevents silent overwrites, and every save is audited.
 */
export const GET = withPlatformScope(async (_request: NextRequest) => {
  const { error } = await requirePlatformAdmin();
  if (error) return error;
  return NextResponse.json({ templates: await listStudioTemplates() });
});

export const POST = withPlatformScope(async (request: NextRequest) => {
  const { session, error } = await requirePlatformCapability("template_studio.edit");
  if (error) return error;

  const body: unknown = await request.json().catch(() => null);
  const parsed = parseStudioTemplateInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error, detail: parsed.detail }, { status: 400 });
  }
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const expected = raw?.expectedVersion;
  const expectedVersion =
    typeof expected === "number" && Number.isInteger(expected) && expected >= 1 ? expected : null;

  try {
    const saved = await saveStudioTemplate(parsed.input, session.padmin, expectedVersion);
    await platformAudit({
      adminId: session.padmin,
      action: saved.created ? "template_studio.create" : "template_studio.save",
      entity: "playbook_templates",
      entityId: saved.id,
      payload: {
        templateKey: parsed.input.templateKey,
        version: saved.version,
        templateVersion: parsed.input.template.version,
      },
    });
    return NextResponse.json({ ok: true, ...saved });
  } catch (err) {
    return studioError(err);
  }
});
