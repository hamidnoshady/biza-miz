import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { appointmentAppAvailable } from "@/lib/crm-appointment-http";
import { uiV18Enabled } from "@/lib/ui-v18";
import { isUuid } from "@/lib/uuid";
import { canViewCrmSection, crmFallbackHref } from "../crm-routes";
import { StaffAppointments } from "./staff-appointments";

export default async function AppointmentsPage({searchParams}: {searchParams:Promise<{customer?:string}>}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewCrmSection(permissions, "appointments") || !await appointmentAppAvailable(session.businessId)) redirect(crmFallbackHref(permissions));
  const {customer} = await searchParams;
  return <StaffAppointments legacyHeading={!uiV18Enabled()} customer={isUuid(customer) ? customer : undefined}/>;
}
