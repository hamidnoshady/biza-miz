import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireManager } from "@/lib/setup-state";
import { TeamError } from "@/lib/team-service";
import {
  resendStaffInvitation,
  revokeStaffInvitation,
} from "@/lib/staff-invitation-service";

/** Resend a pending phone invitation (rotates its token and expiry). */
export const POST = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireManager();
    if (error) return error;
    const { id } = await context.params;
    try {
      const result = await resendStaffInvitation({
        businessId: session.businessId,
        invitationId: id,
        origin: request.nextUrl.origin,
        actorId: session.sub,
      });
      return NextResponse.json({
        ok: true,
        status: result.status,
        maskedPhone: result.maskedPhone,
        ttlMinutes: result.ttlMinutes,
        delivery: result.delivery,
      });
    } catch (err) {
      if (err instanceof TeamError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
  },
);

/** Revoke a pending invitation immediately. */
export const DELETE = withTenantScope(
  async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireManager();
    if (error) return error;
    const { id } = await context.params;
    try {
      await revokeStaffInvitation(session.businessId, id, session.sub);
      return NextResponse.json({ ok: true });
    } catch (err) {
      if (err instanceof TeamError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      throw err;
    }
  },
);
