import type { NextRequest } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { configureAppointments } from "@/lib/crm-appointment-service";
import { appointmentBody, appointmentResponse, staffAppointmentScope } from "@/lib/crm-appointment-http";
import { identifier } from "@/lib/crm-appointments";

export const POST = withTenantScope((request: NextRequest) => appointmentResponse(async () => {
  const {error} = await requirePermission(PERMISSIONS.crmConfigure);
  if (error) return error;
  const input = await appointmentBody(request);
  return configureAppointments(await staffAppointmentScope(identifier(input.locationId),"configure"),input);
}));
