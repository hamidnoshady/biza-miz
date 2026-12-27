import { query, withoutTenantScope, withTenant } from "./db";
import { APPOINTMENT_LOOKUP_TRIGGERS, triggerEventKey, type AppointmentLookupTrigger } from "./kavenegar/lookup-trigger-facts";
import { dispatchLookupTrigger } from "./kavenegar/lookup-triggers";
import { getCustomer } from "./parties-service";
import { normalizePhone } from "./phone";
import { normalizeTimeZone } from "./reservations";
import { isAppServiceOperational } from "./service-activation/app-gate-service";

export const APPOINTMENT_NOTICE_INTERVAL_MS = 60_000;
const BATCH_PER_KIND = 8;

// Only these hard-coded, indexed scheduling columns are used as SQL identifiers.
const DUE_COLUMN = {
  appointment_confirmed: "confirmation_due",
  appointment_reminder: "reminder_due",
} as const satisfies Record<AppointmentLookupTrigger, string>;

type DueAppointmentEvent = {
  id: string;
  business_id: string;
  location_id: string;
};

async function deliver(event: DueAppointmentEvent, trigger: AppointmentLookupTrigger) {
  const { id, business_id: businessId, location_id: locationId } = event;
  const result = await dispatchLookupTrigger({
    businessId,
    trigger,
    eventKey: triggerEventKey(trigger, id),
    resolveDelivery: async () => {
      if (!(await isAppServiceOperational(businessId, "growth"))) {
        return { status: "blocked", code: "growth_unavailable" };
      }
      const { rows: [appointment] } = await query<{
        customer_id: string | null;
        starts_at: Date;
        started: boolean;
        timezone: string | null;
        store_name: string;
      }>(
        `SELECT p.id AS customer_id, a.starts_at, a.starts_at <= now() AS started,
                l.timezone, b.name AS store_name
           FROM crm_appointment_events e
           JOIN crm_appointments a ON a.id = e.appointment_id
                AND a.business_id = e.business_id AND a.location_id = e.location_id
           JOIN locations l ON l.id = a.location_id AND l.business_id = a.business_id AND l.is_active
           JOIN businesses b ON b.id = a.business_id AND b.status = 'active'
           LEFT JOIN parties p ON p.id = a.customer_id AND p.business_id = a.business_id
                AND p.merged_into_id IS NULL
          WHERE e.id = $1 AND e.business_id = $2 AND e.location_id = $3
            AND a.version = e.version AND a.status = 'confirmed'`,
        [id, businessId, locationId],
      );
      if (!appointment) return { status: "skipped", code: "appointment_changed" };
      if (appointment.started) return { status: "skipped", code: "appointment_started" };
      if (!appointment.customer_id) return { status: "skipped", code: "no_customer" };

      // The canonical party reader handles encrypted and legacy contacts. The
      // send never learns a phone from a historical event or the booking form.
      const customer = await getCustomer(businessId, appointment.customer_id);
      if (!customer?.isActive) return { status: "skipped", code: "no_customer" };
      if (customer.smsConsent !== true) return { status: "skipped", code: "no_consent" };
      const mobile = normalizePhone(customer.phone);
      if (mobile.kind !== "mobile" || !mobile.e164) return { status: "skipped", code: "missing_phone" };
      return {
        receptor: mobile.e164,
        facts: {
          customerName: customer.displayName,
          storeName: appointment.store_name,
          startsAt: appointment.starts_at,
          timeZone: normalizeTimeZone(appointment.timezone),
        },
      };
    },
  });

  // Do not dequeue an unrecorded attempt. Any durable claim (even pending)
  // prevents re-sends. Clear only the scheduling marker, never the audit fact;
  // that also removes it from the partial due index for subsequent passes.
  if (result.status === "error" && !result.recorded) return;
  const column = DUE_COLUMN[trigger];
  await query(
    `UPDATE crm_appointment_events SET ${column} = NULL
      WHERE id = $1 AND business_id = $2 AND location_id = $3 AND ${column} IS NOT NULL`,
    [id, businessId, locationId],
  );
}

let tickInFlight = false;

/** Central only: the bypass enumerates due IDs, not customer data or messages. */
export async function runCrmAppointmentReminderTick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await drainDueEvents();
  } finally {
    tickInFlight = false;
  }
}

async function drainDueEvents(): Promise<void> {
  // Bound each queue separately so a backlog of one kind cannot starve the other.
  for (const trigger of APPOINTMENT_LOOKUP_TRIGGERS) {
    const column = DUE_COLUMN[trigger];
    const events = await withoutTenantScope("platform", async () => {
      const { rows } = await query<DueAppointmentEvent>(
        `SELECT id, business_id, location_id FROM crm_appointment_events
          WHERE ${column} <= now()
          ORDER BY ${column} LIMIT $1`,
        [BATCH_PER_KIND],
      );
      return rows;
    });
    for (const event of events) {
      try {
        await withTenant(event.business_id, () => deliver(event, trigger), { locationId: event.location_id });
      } catch (error) {
        console.error("appointment notification tick failed:", trigger, error instanceof Error ? error.name : "unknown");
      }
    }
  }
}
