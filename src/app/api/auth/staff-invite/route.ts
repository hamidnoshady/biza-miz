import { NextRequest, NextResponse } from "next/server";
import { TeamError } from "@/lib/team-service";
import { previewStaffInvitation } from "@/lib/staff-invitation-service";

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

/**
 * Issue #1581 — preview the phone invitation behind the link.
 *
 * Public/session-less: the holder has no account in the inviting business yet.
 * Only the business name, invited name/role and a masked phone are returned —
 * the link token itself is never echoed back.
 */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return noStore(NextResponse.json({ error: "invalid_invitation" }, { status: 404 }));
  try {
    const preview = await previewStaffInvitation(token);
    return noStore(NextResponse.json(preview));
  } catch (err) {
    if (err instanceof TeamError) {
      return noStore(NextResponse.json({ error: err.message }, { status: err.status }));
    }
    throw err;
  }
}
