import type { NextRequest } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { schedule, changeAppointment } from "@/lib/crm-appointment-service";
import { appointmentBody, appointmentResponse, staffAppointmentScope } from "@/lib/crm-appointment-http";
import { identifier } from "@/lib/crm-appointments";

export const GET = withTenantScope((request: NextRequest) => appointmentResponse(async () => {
  const {error} = await requirePermission(PERMISSIONS.crmManage);
  if (error) return error;
  const params = request.nextUrl.searchParams;
  const scope = await staffAppointmentScope(params.get("locationId") ?? undefined);
  return schedule(scope,{day:params.get("day"),serviceId:params.get("serviceId"),id:params.get("id"),customer:params.get("customer")});
}));

export const POST = withTenantScope((request: NextRequest) => appointmentResponse(async () => {
  const {error} = await requirePermission(PERMISSIONS.crmManage);
  if (error) return error;
  const input = await appointmentBody(request);
  const scope = await staffAppointmentScope(identifier(input.locationId),"write");
  return changeAppointment(scope,input);
}));
