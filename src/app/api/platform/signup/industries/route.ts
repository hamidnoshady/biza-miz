import { NextRequest, NextResponse } from "next/server";
import { saveSignupIndustryVisibility } from "@/lib/iam/signup-industries-service";
import { requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";

/**
 * Issue #1578 / ESH-225 — the Superadmin bulk visibility update for public
 * signup business types.
 *
 * One atomic save: `{ updates: [{ industry, visible }] }`. The caller must hold
 * `signup.manage`; the service validates the canonical keys, applies the empty
 * catalogue rule against the live public gate, and audits each changed type
 * with its old and new flag in the same transaction. Reads of the full
 * catalogue ride the existing `GET /api/platform/signup` under `signup.read`.
 */
function noStore(body: unknown, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(body, init);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export const PUT = withPlatformScope(async (request: NextRequest) => {
  const { session, error } = await requirePlatformCapability("signup.manage");
  if (error) return error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStore({ error: "bad_request" }, { status: 400 });
  }

  const updates =
    body && typeof body === "object"
      ? (body as { updates?: unknown }).updates
      : undefined;

  const result = await saveSignupIndustryVisibility(updates, session.padmin);
  if (!result.ok) {
    const status = result.error === "no_visible_industries" ? 409 : 400;
    return noStore({ error: result.error }, { status });
  }

  return noStore({ ok: true, industries: result.catalog });
});
