import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { TeamError, rehireMembership } from "@/lib/team-service";
import { lockoutMessage } from "@/lib/team";

/**
 * Issue #854 (pass 4, gap 4) — the rehire ceremony for an offboarded member.
 *
 * Offboarding severed the identity linkage, revoked the credentials and wiped
 * the branch assignments; a plain «فعال‌سازی» cannot put those back. This
 * endpoint runs the explicit restore (`rehireMembership`): the same
 * `team.manage` gate as every membership write plus `team.permissions.manage`,
 * because a rehire re-grants the stored role and permission set and the
 * service re-checks the whole grant against the actor's own capabilities.
 *
 * Issue #1005 — a password-role member with no retained (verified) email cannot
 * be relinked synchronously. When the request supplies an email (or the
 * membership has only an unverified one), the service issues a recovery
 * invitation and this route returns its one-time link; the membership is
 * restored only after the person completes the verified-identity acceptance.
 */
export const POST = withTenantScope(async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { session, error } = await requirePermission(PERMISSIONS.teamManage);
  if (error) return error;
  const escalation = await requirePermission(PERMISSIONS.teamPermissionsManage);
  if (escalation.error) return escalation.error;

  const { id } = await context.params;

  let body: {
    locationIds?: string[];
    defaultLocationId?: string | null;
    locationScope?: "all" | "selected" | "home" | "none";
    pin?: string;
    /** Issue #1005 — email for a password-role member with none on the row. */
    email?: string;
    reason?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  if (body.locationScope !== undefined && !["all", "selected", "home", "none"].includes(body.locationScope)) {
    return NextResponse.json({ error: "invalid_location_scope" }, { status: 400 });
  }
  if (body.locationScope === "selected" && (!body.locationIds || body.locationIds.length === 0)) {
    return NextResponse.json({ error: "selected_locations_required" }, { status: 400 });
  }

  try {
    const result = await rehireMembership({
      businessId: session.businessId,
      userId: id,
      actorId: session.sub,
      locationIds: body.locationIds,
      defaultLocationId: body.defaultLocationId,
      locationScope: body.locationScope,
      pin: body.pin,
      email: body.email,
      reason: body.reason,
    });
    if (result.status === "recovery_invited") {
      const url = new URL(
        `/invite/${result.recovery.token}`,
        request.nextUrl.origin,
      ).toString();
      return NextResponse.json({
        ok: true,
        recovery: { url, email: result.recovery.email },
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamError) {
      const reasonText =
        err.reason ?? (err.message === "last_owner" ? lockoutMessage("last_owner") : undefined);
      return NextResponse.json({ error: err.message, reason: reasonText }, { status: err.status });
    }
    throw err;
  }
});
