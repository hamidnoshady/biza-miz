import { NextRequest, NextResponse } from "next/server";
import { requestStaffInvitationOtp } from "@/lib/staff-invitation-service";

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

/** Issue #1581 — send the phone-possession OTP for a pending staff invite. */
export async function POST(request: NextRequest) {
  let body: { token?: unknown };
  try {
    body = await request.json();
  } catch {
    return noStore(NextResponse.json({ error: "bad_request" }, { status: 400 }));
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) {
    return noStore(NextResponse.json({ error: "invalid_invitation" }, { status: 404 }));
  }
  const result = await requestStaffInvitationOtp(token);
  if (result.ok) return noStore(NextResponse.json(result));
  const status =
    result.error === "rate_limited"
      ? 429
      : result.error === "sms_not_configured"
        ? 503
        : result.error === "sms_dispatch_failed"
          ? 502
          : result.error === "invalid_invitation"
            ? 404
            : 409;
  return noStore(NextResponse.json(result, { status }));
}
