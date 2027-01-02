import { NextRequest, NextResponse } from "next/server";
import { TeamError } from "@/lib/team-service";
import {
  STAFF_INVITE_COOKIE,
  signStaffInviteContinuation,
  staffInviteContinuationCookieOptions,
  verifyStaffInvitationOtp,
} from "@/lib/staff-invitation-service";

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

/**
 * Issue #1581 — redeem the phone OTP and atomically accept the invitation.
 *
 * The invitation token is not proof of identity by itself: the code must match
 * the purpose-bound `staff_invitation` challenge sent to the invitation's own
 * phone. No tenant session is minted here; the short-lived encrypted
 * continuation cookie only authorizes setting the member's own credential.
 */
export async function POST(request: NextRequest) {
  let body: { token?: unknown; code?: unknown };
  try {
    body = await request.json();
  } catch {
    return noStore(NextResponse.json({ error: "bad_request" }, { status: 400 }));
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const code = typeof body.code === "string" ? body.code : "";
  if (!token) {
    return noStore(NextResponse.json({ error: "invalid_invitation" }, { status: 404 }));
  }
  if (!code) {
    return noStore(NextResponse.json({ error: "invalid_code" }, { status: 401 }));
  }

  let verified: Awaited<ReturnType<typeof verifyStaffInvitationOtp>>;
  try {
    verified = await verifyStaffInvitationOtp(token, code);
  } catch (err) {
    if (err instanceof TeamError) {
      return noStore(NextResponse.json({ error: err.message }, { status: err.status }));
    }
    throw err;
  }
  if (!verified.ok) {
    const status =
      verified.error === "invalid_code"
        ? 401
        : verified.error === "invalid_invitation"
          ? 404
          : 409;
    return noStore(NextResponse.json({ error: verified.error }, { status }));
  }

  const continuation = await signStaffInviteContinuation({
    userId: verified.accepted.userId,
    businessId: verified.accepted.businessId,
    invitationId: verified.accepted.invitationId,
  });
  const res = noStore(
    NextResponse.json({
      ok: true,
      accepted: true,
      role: verified.accepted.role,
      fullName: verified.accepted.fullName,
      pinRequired: verified.accepted.pinRequired,
      passwordRequired: verified.accepted.passwordRequired,
    }),
  );
  res.cookies.set(
    STAFF_INVITE_COOKIE,
    continuation,
    staffInviteContinuationCookieOptions(),
  );
  return res;
}
