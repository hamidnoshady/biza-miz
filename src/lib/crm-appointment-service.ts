import { createHash, randomBytes } from "node:crypto";
import { query, withTenantTransaction } from "./db";
import { getCustomer, createParty, phoneMatchKeys, phoneMatchSql } from "./parties-service";
import { normalizePhone } from "./phone";
import { createActivity } from "./crm-service";
import { isoDateInTimeZone, isValidIsoDate } from "./jalali";
import { normalizeTimeZone, todayIsoInTimeZone, zonedDayBoundsIso } from "./reservations";
import {
  actions, allowedDay, availableSlots, ensure, identifier, nextStatus, settings, statuses, text,
  type Action, type Busy, type Payload, type Resource, type Service, type Status,
} from "./crm-appointments";

export type StaffScope = { businessId: string; locationId: string; actorId: string; canConfigure: boolean };
export type Visitor = { businessId: string; link: string };
type Scope = StaffScope | Visitor;
type Branch = { businessId: string; locationId: string; zone: string; branch: string };
type Booking = {
  id: string; customer_id: string; service_id: string; resource_id: string; starts_at: Date;
  ends_at: Date; status: Status; version: number; service_label: string; price_rial: number | null;
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function tokenHash(value: unknown) {
  ensure(typeof value === "string" && /^[a-f0-9]{64}$/.test(value), "unavailable", 404);
  return digest(value);
}
const resourceKey = (link: string, id: string) => digest(`${link}:${id}`).slice(0, 32);
const scopeArgs = (scope: Branch) => [scope.businessId, scope.locationId];
const filter = "business_id=$1 AND location_id=$2";

// Resolve the branch from a live link (never a public location parameter) or
// a session's validated active location. All subsequent reads repeat BOTH keys.
async function branch(scope: Scope): Promise<Branch> {
  const { rows } = await query<{ id: string; name: string; timezone: string }>(
    `SELECT l.id,l.name,l.timezone FROM locations l JOIN businesses b ON b.id=l.business_id
      WHERE l.business_id=$1 AND l.is_active AND b.status='active' AND ${"link" in scope
        ? `EXISTS (SELECT 1 FROM crm_appointment_services s WHERE s.business_id=l.business_id
                    AND s.location_id=l.id AND s.active AND s.link_hash=$2)` : "l.id=$2"}`,
    [scope.businessId, "link" in scope ? tokenHash(scope.link) : scope.locationId],
  );
  ensure(rows[0], "unavailable", 404);
  return { businessId: scope.businessId, locationId: rows[0].id, branch: rows[0].name, zone: normalizeTimeZone(rows[0].timezone) };
}

// All writes including service edits use this same lock. Always acquire it in
// its OWN statement before reading capacity at READ COMMITTED; a waiting
// transaction must see the winner's commit, not a pre-lock statement snapshot.
async function locked<T>(scope: Scope, fn: (b: Branch) => Promise<T>) {
  return withTenantTransaction(scope.businessId, async () => {
    const initial = await branch(scope);
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`crm-book:${initial.businessId}:${initial.locationId}`]);
    const b = await branch(scope);
    ensure(b.locationId === initial.locationId, "unavailable", 404);
    return fn(b);
  }, "actorId" in scope ? { userId: scope.actorId, locationId: scope.locationId } : {});
}

const hours = `id, label, active, revision, weekdays, opens, closes,
  ARRAY(SELECT d::text FROM unnest(closed_dates) d) AS closed_dates`;
async function configuration(b: Branch, scope: Scope, serviceId?: string) {
  const external = "link" in scope;
  const { rows: services } = await query<Service>(
    `SELECT ${hours}, duration, buffer_before, buffer_after, price_rial::float8 AS price_rial,
            require_resource, lead_minutes, cutoff_minutes, allow_move, allow_cancel, reminder_minutes,
            link_hash IS NOT NULL AS published,
            ARRAY(SELECT a.resource_id FROM crm_appointment_assignments a WHERE a.business_id=s.business_id
              AND a.location_id=s.location_id AND a.service_id=s.id ORDER BY a.resource_id) AS resource_ids
       FROM crm_appointment_services s WHERE ${filter}
       ${external ? "AND active AND link_hash=$3" : serviceId ? "AND id=$3" : ""} ORDER BY label,id`,
    [...scopeArgs(b), ...(external ? [tokenHash(scope.link)] : serviceId ? [serviceId] : [])],
  );
  if (external || serviceId) ensure(services[0], "unavailable", 404);
  const { rows: resources } = await query<Resource>(
    `SELECT ${hours},capacity FROM crm_appointment_resources WHERE ${filter}
      ${external || serviceId ? "AND active AND id=ANY($3::uuid[])" : ""} ORDER BY label,id`,
    [...scopeArgs(b), ...(external || serviceId ? [services[0].resource_ids] : [])],
  );
  return { services, resources };
}

/** No client keys are interpolated as SQL identifiers. Only validated settings
 * fields from the two fixed projections are persisted. Optimistic revision
 * checks also cover unpublishing a copied link from a stale browser tab. */
export async function configureAppointments(scope: StaffScope, body: Payload) {
  ensure(scope.canConfigure, "forbidden", 403);
  return locked(scope, async (b) => {
    const id = body.id ? identifier(body.id) : null;
    if (body.kind === "publish" || body.kind === "revoke") {
      ensure(id);
      const token = body.kind === "publish" ? randomBytes(32).toString("hex") : null;
      const { rowCount } = await query(
        `UPDATE crm_appointment_services SET link_hash=$4,revision=revision+1
          WHERE ${filter} AND id=$3 AND revision=$5 AND (active OR $4::text IS NULL)`,
        [...scopeArgs(b), id, token ? digest(token) : null, Number(body.revision) || 0],
      );
      ensure(rowCount, "stale", 409);
      return { token };
    }
    const config = settings(body);
    const service = "resource_ids" in config;
    const table = service ? "crm_appointment_services" : "crm_appointment_resources";
    const fields = Object.keys(config).filter(k => k !== "resource_ids");
    const values: unknown[] = [...scopeArgs(b), ...fields.map(k => (config as Payload)[k])];
    const params = fields.map((_, i) => `$${i+3}`);
    let statement: string;
    if (id) {
      ensure(Number.isSafeInteger(body.revision));
      values.push(id, body.revision);
      statement = `UPDATE ${table} SET ${fields.map((f,i) => `${f}=${params[i]}`).join(",")}, revision=revision+1
        ${service && !config.active ? ",link_hash=NULL" : ""}
        WHERE ${filter} AND id=$${values.length-1} AND revision=$${values.length}`;
    } else {
      statement = `INSERT INTO ${table} (business_id,location_id,${fields.join(",")}) VALUES ($1,$2,${params.join(",")})`;
    }
    const { rows } = await query<{id:string}>(`${statement} RETURNING id`,values);
    ensure(rows[0], "stale", 409);
    const result = rows[0].id;
    if (service) {
      const ids = config.resource_ids;
      const valid = await query(`SELECT id FROM crm_appointment_resources WHERE ${filter} AND id=ANY($3::uuid[])`, [...scopeArgs(b), ids]);
      ensure(valid.rowCount === ids.length, "resource_unavailable", 409);
      await query(`DELETE FROM crm_appointment_assignments WHERE ${filter} AND service_id=$3`, [...scopeArgs(b), result]);
      await query(`INSERT INTO crm_appointment_assignments (business_id,location_id,service_id,resource_id)
                    SELECT $1,$2,$3,unnest($4::uuid[])`, [...scopeArgs(b), result, ids]);
    }
    return { id: result };
  });
}

async function candidates(b: Branch, service: Service, resources: Resource[], day: string, excluded?: string) {
  const now = new Date();
  allowedDay(day, b.zone, now);
  const { fromIso, toIso } = zonedDayBoundsIso(day, b.zone);
  const { rows } = await query<Busy>(
    `SELECT resource_id,busy_from,busy_until FROM crm_appointments WHERE ${filter}
       AND status IN ('requested','confirmed') AND busy_from <= $4 AND busy_until > $3
       AND resource_id=ANY($5::uuid[]) AND ($6::uuid IS NULL OR id<>$6)`,
    [...scopeArgs(b),fromIso,toIso,service.resource_ids,excluded ?? null],
  );
  return availableSlots(service, resources, day, b.zone, rows, now);
}

async function managed(b: Branch, service: Service, secret: unknown) {
  const { rows } = await query<Booking>(
    `SELECT * FROM crm_appointments WHERE ${filter} AND service_id=$3 AND management_hash=$4 AND source='public'`,
    [...scopeArgs(b), service.id, tokenHash(secret)],
  );
  ensure(rows[0], "unavailable", 404);
  return rows[0];
}
function receipt(row: Booking) {
  return { status: row.status, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
    version: row.version, label: row.service_label, price: row.price_rial === null ? null : Number(row.price_rial) };
}
export async function schedule(scope: Scope, input: Payload) {
  const b = await branch(scope);
  const { zone, branch: branchName } = b;
  const today = todayIsoInTimeZone(zone);
  const external = "link" in scope;
  const serviceId = !external && input.serviceId ? identifier(input.serviceId) : undefined;
  const { services, resources } = await configuration(b, scope, serviceId);
  const service = services[0];
  const day = input.day == null ? today : text(input.day, 10);
  if (external || serviceId) {
    const booking = external && input.receipt ? await managed(b, service, input.receipt) : null;
    const previous = !external && input.id ? identifier(input.id) : booking?.id;
    if (previous && !external) {
      const current = await query(`SELECT id FROM crm_appointments WHERE ${filter} AND id=$3 AND service_id=$4`, [...scopeArgs(b),previous,service.id]);
      ensure(current.rowCount,"unavailable",404);
    }
    const slots = await candidates(b, service, resources, day, previous);
    // Do not publish occupancy, internal IDs, contact fields, the consent state,
    // employee names or even the number of workers when assignment is automatic.
    const choices = resources.map(r => ({ key: external ? resourceKey(scope.link,r.id) : r.id, label:r.label }));
    return { branch: branchName, zone, today, day,
      service: { label: service.label, price: service.price_rial, duration: service.duration,
        cutoff: service.cutoff_minutes, move: service.allow_move, cancel: service.allow_cancel,
        requireResource: service.require_resource, lead: service.lead_minutes },
      choices: external && !service.require_resource ? [] : choices,
      booking: booking ? receipt(booking) : null,
      slots: external && !service.require_resource
        ? [...new Map(slots.map(s => [s.startsAt,{...s,resourceId:""}])).values()]
        : slots.map(s => ({ ...s, resourceId:external ? resourceKey(scope.link,s.resourceId) : s.resourceId })),
    };
  }
  ensure(isValidIsoDate(day));
  const {fromIso,toIso} = zonedDayBoundsIso(day,zone);
  const customer = input.customer ? identifier(input.customer) : null;
  const { rows: agenda } = await query(
    `SELECT a.id,a.service_id,a.customer_id,a.service_label,a.status,a.starts_at,a.ends_at,a.version,
        a.price_rial::float8 AS price_rial,a.source,r.label AS resource,CASE WHEN p.location_id IS NULL OR p.location_id=a.location_id THEN p.name ELSE NULL END AS customer,
        history.events
       FROM crm_appointments a
       JOIN parties p ON (p.business_id,p.id)=(a.business_id,a.customer_id)
       JOIN crm_appointment_resources r ON (r.business_id,r.location_id,r.id)=(a.business_id,a.location_id,a.resource_id)
       CROSS JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('action',e.action,'at',e.occurred_at,'reason',e.reason,
           'actor',u.full_name,'previous',e.previous,'current',e.current_state) ORDER BY e.version DESC) AS events
           FROM crm_appointment_events e LEFT JOIN users u ON u.id=e.actor_id AND u.business_id=e.business_id
           WHERE e.business_id=a.business_id AND e.location_id=a.location_id AND e.appointment_id=a.id) history
       WHERE a.business_id=$1 AND a.location_id=$2
       AND (($5::uuid IS NULL AND a.starts_at BETWEEN $3 AND $4) OR a.customer_id=$5)
       ORDER BY a.starts_at LIMIT 501`, [...scopeArgs(b),fromIso,toIso,customer],
  );
  const { rows: followups } = await query(
    `SELECT id,service_label,starts_at,status FROM crm_appointments WHERE ${filter}
      AND status IN ('requested','confirmed') AND starts_at>=now()
      ORDER BY (status='requested') DESC,starts_at LIMIT 20`, scopeArgs(b),
  );
  return { branch: branchName, locationId:b.locationId, zone, today, day, services, resources, agenda: agenda.slice(0,500),
    truncated:agenda.length > 500, followups, canConfigure: scope.canConfigure };
}

async function bookingCustomer(b: Branch, scope: Scope, input: Payload) {
  if (!("link" in scope) && input.customerId) {
    const id = identifier(input.customerId);
    const allowed = await query(`SELECT id FROM parties WHERE business_id=$1 AND id=$2
      AND (location_id IS NULL OR location_id=$3) AND merged_into_id IS NULL FOR UPDATE`, [b.businessId,id,b.locationId]);
    ensure(allowed.rowCount,"customer_unavailable",409);
    const customer = await getCustomer(b.businessId,id);
    ensure(customer?.isActive, "customer_unavailable", 409);
    return customer.id;
  }
  const name = text(input.name);
  const phone = normalizePhone(text(input.phone,32));
  ensure(phone.kind === "mobile" && phone.e164, "invalid_mobile");
  // Cross-branch submissions for this number serialize before canonical lookup.
  await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`crm-book-contact:${b.businessId}:${phone.e164}`]);
  const keys = await phoneMatchKeys(b.businessId,phone.e164);
  const { rows } = await query<{id:string;location_id:string|null;merged_into_id:string|null}>(
    `SELECT p.id,p.location_id,p.merged_into_id FROM parties p WHERE p.business_id=$1 AND ${phoneMatchSql("p","$2","$3")}
      ORDER BY p.id LIMIT 2 FOR UPDATE`, [b.businessId,keys.bidx,keys.e164],
  );
  ensure(rows.length < 2, "contact_review",409);
  if (rows[0]) {
    ensure(!rows[0].merged_into_id && (!rows[0].location_id || rows[0].location_id === b.locationId),"contact_review",409);
    const customer = await getCustomer(b.businessId,rows[0].id);
    ensure(customer?.isActive && customer.displayName.normalize("NFC") === name.normalize("NFC"), "contact_review",409);
    return customer.id; // Never edit identity, contacts or consent from the public form.
  }
  return (await createParty(b.businessId,{displayName:name,phone:phone.e164,role:"Customer"}, {
    locationId:b.locationId,actorId:"actorId" in scope ? scope.actorId : null,
  })).id;
}

export async function changeAppointment(scope: Scope, input: Payload) {
  const external = "link" in scope;
  const action = input.action;
  ensure(typeof action === "string" && Object.hasOwn(actions,action));
  const command = action as Action;
  if (external) ensure(command === "book" || command === "cancel" || command === "reschedule", "forbidden",403);
  const requestId = identifier(input.requestId);
  const secretHash = external ? tokenHash(input.receipt) : null;
  const reason = external || input.reason == null ? actions[command] : text(input.reason,250);
  return locked(scope, async (b) => {
    let previous: Booking | undefined;
    const publicService = external ? (await configuration(b,scope)).services[0] : undefined;
    if (command !== "book") {
      if (external && publicService) previous = await managed(b,publicService,input.receipt);
      else {
        const { rows } = await query<Booking>(`SELECT * FROM crm_appointments WHERE ${filter} AND id=$3`, [...scopeArgs(b),identifier(input.id)]);
        previous = rows[0];
      }
      ensure(previous, "unavailable",404);
    }
    const serviceId = publicService?.id ?? previous?.service_id ?? identifier(input.serviceId);
    const fingerprint = digest(JSON.stringify([command,serviceId,previous?.id,external ? secretHash : scope.actorId,
      input.version,input.startsAt,input.resourceId,input.customerId,input.name,input.phone,reason]));
    const { rows: retries } = await query<{fingerprint:string;appointment_id:string}>(
      `SELECT fingerprint,appointment_id FROM crm_appointment_events WHERE ${filter} AND request_id=$3`, [...scopeArgs(b),requestId]);
    if (retries[0]) {
      ensure(retries[0].fingerprint === fingerprint,"idempotency_conflict",409);
      const { rows } = await query<Booking>(`SELECT * FROM crm_appointments WHERE ${filter} AND id=$3`, [...scopeArgs(b),retries[0].appointment_id]);
      ensure(rows[0],"unavailable",404);
      return { ...receipt(rows[0]), ...(external ? {} : {id:rows[0].id}) };
    }
    const { services:[service],resources } = await configuration(b,scope,serviceId);
    const now = new Date();
    let status: Status = external ? "requested" : "confirmed";
    if (previous && command !== "book") {
      ensure(previous.version === input.version,"stale",409);
      status = nextStatus(previous.status,command,+previous.starts_at,+now,service,external);
    }
    let slot;
    if (command === "book" || command === "reschedule") {
      const starts = text(input.startsAt,24);
      ensure(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(starts));
      const day = isoDateInTimeZone(starts,b.zone);
      ensure(day);
      const choices = await candidates(b,service,resources,day,previous?.id);
      const selected = input.resourceId;
      ensure(!service.require_resource || typeof selected === "string" && selected, "select_resource");
      slot = choices.find(s => s.startsAt === starts && (!selected || (external ? resourceKey(scope.link,s.resourceId) : s.resourceId) === selected));
      ensure(slot,"slot_unavailable",409);
    }
    const move = slot ? [slot.resourceId,slot.startsAt,slot.endsAt,
      new Date(Date.parse(slot.startsAt)-service.buffer_before*60000),
      new Date(Date.parse(slot.endsAt)+service.buffer_after*60000)] : [];
    let saved: Booking;
    if (previous) {
      const { rows } = await query<Booking>(
        `UPDATE crm_appointments SET status=$4,version=version+1,updated_at=now()
          ${slot ? ",resource_id=$5,starts_at=$6,ends_at=$7,busy_from=$8,busy_until=$9" : ""}
          WHERE ${filter} AND id=$3 RETURNING *`,[...scopeArgs(b),previous.id,status,...move]);
      saved = rows[0];
    } else {
      const customer = await bookingCustomer(b,scope,input);
      const { rows } = await query<Booking>(
        `INSERT INTO crm_appointments (business_id,location_id,customer_id,service_id,service_label,price_rial,
          status,source,source_id,management_hash,resource_id,starts_at,ends_at,busy_from,busy_until)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [...scopeArgs(b),customer,serviceId,service.label,service.price_rial,status,external?"public":"staff",requestId,secretHash,...move]);
      saved = rows[0];
    }
    const send = status === "confirmed";
    const snapshot = (r: Booking) => ({...receipt(r),resourceId:r.resource_id});
    await query(`INSERT INTO crm_appointment_events (business_id,location_id,appointment_id,version,request_id,fingerprint,
      action,actor_id,reason,previous,current_state,confirmation_due,reminder_due)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [...scopeArgs(b),saved.id,saved.version,requestId,fingerprint,command,external ? null : scope.actorId,reason,
      previous ? JSON.stringify(snapshot(previous)) : null,JSON.stringify(snapshot(saved)),send ? now : null,
      send && service.reminder_minutes ? new Date(+saved.starts_at-service.reminder_minutes*60000) : null]);
    await createActivity(b.businessId,{customerId:saved.customer_id,kind:"meeting",subject:`${actions[command]}: ${saved.service_label}`,
      body:statuses[saved.status],dueAt:saved.starts_at.toISOString(),completed:true});
    return { ...receipt(saved), ...(external ? {} : {id:saved.id}) };
  });
}
