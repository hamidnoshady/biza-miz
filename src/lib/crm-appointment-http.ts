import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "./auth";
import { isAppAvailable } from "./app-availability-service";
import { isAppServiceOperational } from "./service-activation/app-gate-service";
import { memberAccessFor } from "./member-access";
import { resolveActiveLocationForUser } from "./setup-state";
import { AppointmentError, ensure, inBranch, type Payload } from "./crm-appointments";
import { canConfigureCrmSection, canViewCrmSection, canWriteCrmSection } from "./crm-permissions";
import { requestHost } from "./host";
import { withTenant } from "./db";

export const NO_CACHE = { "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer" };
export const data = (body: unknown, status = 200) => NextResponse.json(body,{status,headers:NO_CACHE});
export async function appointmentResponse(fn: () => Promise<unknown>) {
  try {
    const result = await fn();
    return result instanceof NextResponse ? result : data(result);
  }
  catch (error) {
    if (error instanceof AppointmentError) return data({error:error.message},error.status);
    // Do not log request data, token-bearing URLs, or database parameters.
    console.error("crm appointments: unexpected error", error instanceof Error ? error.name : "unknown");
    return data({error:"temporary_failure"},500);
  }
}
export async function appointmentAppAvailable(businessId: string) {
  return withTenant(businessId, async () => await isAppAvailable(businessId,"crm") && await isAppServiceOperational(businessId,"crm"));
}
export async function staffAppointmentScope(requested?: string, action: "read"|"write"|"configure" = "read") {
  const session = await getSession();
  ensure(session,"unauthenticated",401);
  const access = await memberAccessFor(session);
  ensure(access && canViewCrmSection(access.permissions,"appointments"),"forbidden",403);
  const canConfigure = canConfigureCrmSection(access.permissions,"appointments");
  ensure(action === "read" || (action === "configure" ? canConfigure : canWriteCrmSection(access.permissions,"appointments")),"forbidden",403);
  const {businessId,sub:actorId,locationId} = session;
  ensure(await appointmentAppAvailable(businessId),"unavailable",404);
  const branch = await resolveActiveLocationForUser(businessId,actorId,requested ?? locationId ?? null);
  ensure(branch,"branch_denied",403);
  inBranch(branch.id,[branch.id],requested);
  return {businessId,locationId:branch.id,actorId,canConfigure};
}

// Require JSON + a same-origin browser request. An explicit Origin takes
// precedence; reject a missing Origin instead of relying on cookies alone.
export async function appointmentBody(request: NextRequest): Promise<Payload> {
  const origin = request.headers.get("origin");
  const host = requestHost(request.headers);
  ensure(origin && host && (origin === `https://${host}` || (process.env.NODE_ENV !== "production" && origin === `http://${host}`)),"origin_denied",403);
  ensure(request.headers.get("content-type")?.split(";")[0].trim() === "application/json","invalid_booking",415);
  const stream = request.body?.getReader();
  ensure(stream);
  const decoder = new TextDecoder("utf-8",{fatal:true});
  let length = 0;
  let json = "";
  try {
    for (;;) {
      const {value,done} = await stream.read();
      if (done) break;
      length += value.byteLength;
      ensure(length <= 16384,"payload_too_large",413);
      json += decoder.decode(value,{stream:true});
    }
    const body: unknown = JSON.parse(json + decoder.decode());
    ensure(body && typeof body === "object" && !Array.isArray(body));
    return body as Payload;
  } catch (error) {
    if (error instanceof AppointmentError) throw error;
    throw new AppointmentError("invalid_booking");
  } finally { void stream.cancel().catch(() => undefined); }
}
