import { NextRequest, NextResponse } from "next/server";
import {
  requirePlatformAdmin,
  requirePlatformCapability,
  withPlatformScope,
} from "@/lib/platform-auth";
import { parseStudioTemplateInput } from "@/lib/playbooks/studio-persistence";
import { listStudioTemplates, saveStudioTemplate } from "@/lib/playbooks/studio-service";
import { studioError } from "./studio-error";

/**
 * Superadmin Template Studio registry (issue #1590 / ESH-233, migration 0353).
 *
 * GET  lists authored canonical-template working copies (any platform admin).
 * POST validates and saves a new working-copy revision; needs
 * `template_studio.edit`. The canonical execution binding cannot be changed,
 * existing rows require their exact expectedVersion, and save + audit commit
 * atomically in the service transaction.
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
  const hasExpectedVersion =
    raw !== null && Object.prototype.hasOwnProperty.call(raw, "expectedVersion");
  const expected = raw?.expectedVersion;
  const expectedVersion =
    typeof expected === "number" && Number.isInteger(expected) && expected >= 1 ? expected : null;
  if (hasExpectedVersion && expectedVersion === null) {
    return NextResponse.json(
      { error: "bad_request", detail: "expectedVersion must be a positive integer" },
      { status: 400 },
    );
  }

  try {
    // Omission is allowed for create; the service rejects it when the row exists.
    const saved = await saveStudioTemplate(
      parsed.input,
      session.padmin,
      expectedVersion ?? undefined,
    );
    return NextResponse.json({ ok: true, ...saved });
  } catch (err) {
    return studioError(err);
  }
});
