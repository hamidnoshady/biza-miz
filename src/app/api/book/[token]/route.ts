import type { NextRequest } from "next/server";
import { withTenant } from "@/lib/db";
import { resolveLoginBusinessId } from "@/lib/employee-service";
import { requestHost } from "@/lib/host";
import { appointmentAppAvailable, appointmentBody, appointmentResponse } from "@/lib/crm-appointment-http";
import { changeAppointment, schedule, type Visitor } from "@/lib/crm-appointment-service";
import { ensure } from "@/lib/crm-appointments";

type Params = {params:Promise<{token:string}>};
async function visitor(request: NextRequest, context: Params, fn: (scope: Visitor) => Promise<unknown>) {
  const {token:link} = await context.params;
  ensure(/^[a-f0-9]{64}$/.test(link),"unavailable",404);
  const {businessId} = await resolveLoginBusinessId({host:requestHost(request.headers)});
  ensure(businessId,"unavailable",404);
  return withTenant(businessId,async () => {
    ensure(await appointmentAppAvailable(businessId),"unavailable",404);
    return fn({businessId,link});
  });
}
export function GET(request: NextRequest, context: Params) {
  return appointmentResponse(() => visitor(request,context,scope => schedule(scope,{
    day:request.nextUrl.searchParams.get("day"), receipt:request.headers.get("x-appointment-receipt"),
  })));
}
export function POST(request: NextRequest, context: Params) {
  return appointmentResponse(async () => {
    const input = await appointmentBody(request);
    return visitor(request,context,scope => changeAppointment(scope,input));
  });
}
