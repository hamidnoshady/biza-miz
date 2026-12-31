import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAdmin, withPlatformScope } from "@/lib/platform-auth";
import { parseStudioTemplateInput, previewStudioTemplate } from "@/lib/playbooks/studio-persistence";

/**
 * Synthetic Template Studio preview (issue #1590): validates the posted
 * definition and runs the solo/small/large/industry/role/capability matrix.
 * Writes nothing, sends nothing and touches no tenant data.
 */
export const POST = withPlatformScope(async (request: NextRequest) => {
  const { error } = await requirePlatformAdmin();
  if (error) return error;
  const body: unknown = await request.json().catch(() => null);
  const parsed = parseStudioTemplateInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error, detail: parsed.detail }, { status: 400 });
  }
  return NextResponse.json(previewStudioTemplate(parsed.input.template));
});
