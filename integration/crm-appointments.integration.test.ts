/** #1088: real booking transactions, capacity, canonical CRM history and RLS. */
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { createAppRole, dropAppRole } from "../src/lib/create-app-role";
import type { StaffScope } from "../src/lib/crm-appointment-service";
import { todayIsoInTimeZone } from "../src/lib/reservations";

const bootstrapUrl = process.env.DATABASE_URL;
if (!bootstrapUrl) throw new Error("DATABASE_URL is required for database integration tests");

const suffix = randomUUID().replaceAll("-", "");
const database = `pos_crm_appt_${suffix}`;
const runtimeRole = `pos_appt_app_${suffix}`;
const password = randomBytes(24).toString("hex");
const zone = "Asia/Tehran";
const today = todayIsoInTimeZone(zone);
const actorName = "Appointment test manager";
const allDays = [0, 1, 2, 3, 4, 5, 6];
const tables = [
  "crm_appointment_resources", "crm_appointment_services", "crm_appointment_assignments",
  "crm_appointments", "crm_appointment_events",
];

let createdDatabase = false;
let owner: Client | undefined;
let db: typeof import("../src/lib/db");
let appointments: typeof import("../src/lib/crm-appointment-service");
let parties: typeof import("../src/lib/parties-service");

function urlFor(name: string, runtime = false) {
  const url = new URL(bootstrapUrl!);
  url.pathname = `/${name}`;
  if (runtime) {
    url.username = runtimeRole;
    url.password = password;
  }
  return url.toString();
}

async function maintenance<T>(fn: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: urlFor("postgres") });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

beforeAll(async () => {
  await maintenance(async (client) => {
    await client.query(`CREATE DATABASE "${database}"`);
    createdDatabase = true;
  });
  await runMigrations({ databaseUrl: urlFor(database), quiet: true });
  await createAppRole({ databaseUrl: urlFor(database), roleName: runtimeRole, password, quiet: true });
  owner = new Client({ connectionString: urlFor(database) });
  await owner.connect();

  // The actual application pool logs in with the restricted runtime role. Two
  // submissions must be able to check out independent connections, even if a
  // developer's default pool limit is one.
  vi.stubEnv("DATABASE_URL", urlFor(database, true));
  vi.stubEnv("DB_POOL_MAX", "4");
  db = await import("../src/lib/db");
  appointments = await import("../src/lib/crm-appointment-service");
  parties = await import("../src/lib/parties-service");
}, 180_000);

afterAll(async () => {
  try {
    await db?.closeDatabasePool();
  } finally {
    vi.unstubAllEnvs();
    try {
      await owner?.end();
    } finally {
      if (createdDatabase) {
        await maintenance(async (client) => {
          await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
          await dropAppRole(client, runtimeRole);
        });
      }
    }
  }
});

function futureDay(offset = 2) {
  return new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
}

async function seedBranch(businessId?: string): Promise<StaffScope> {
  const fixture = owner!;
  if (!businessId) {
    const { rows } = await fixture.query<{ id: string }>(
      "INSERT INTO businesses (name, slug) VALUES ('Appointment test', $1) RETURNING id",
      [`appt-${randomUUID()}`],
    );
    businessId = rows[0].id;
  }
  const { rows: locations } = await fixture.query<{ id: string }>(
    "INSERT INTO locations (business_id, name, timezone) VALUES ($1,'Test branch',$2) RETURNING id",
    [businessId, zone],
  );
  const locationId = locations[0].id;
  const { rows: actors } = await fixture.query<{ id: string }>(
    `INSERT INTO users (business_id, location_id, role, full_name, email, password_hash)
     VALUES ($1, $2, 'manager', $3, $4, 'test-only') RETURNING id`,
    [businessId, locationId, actorName, `${randomUUID()}@example.test`],
  );
  return { businessId, locationId, actorId: actors[0].id, canConfigure: true };
}

async function addResource(scope: StaffScope) {
  const configured = await appointments.configureAppointments(scope, {
    kind: "resource", label: "Resource 1", capacity: 1, active: true,
    weekdays: allDays, opens: 585, closes: 750, closed_dates: [futureDay(5)],
  });
  if (!configured.id) throw new Error("Resource configuration did not return an ID");
  return configured.id;
}

async function addService(scope: StaffScope, resourceId: string, label = "Consultation") {
  const configured = await appointments.configureAppointments(scope, {
    kind: "service", label, active: true,
    weekdays: allDays, opens: 540, closes: 780, closed_dates: [futureDay(4)],
    duration: 30, buffer_before: 15, buffer_after: 15, price_rial: 250_000,
    require_resource: true, lead_minutes: 60, cutoff_minutes: 60, reminder_minutes: 45,
    allow_move: true, allow_cancel: true, resource_ids: [resourceId],
  });
  if (!configured.id) throw new Error("Service configuration did not return an ID");
  return configured.id;
}

async function setup(scope: StaffScope) {
  const resourceId = await addResource(scope);
  const serviceId = await addService(scope, resourceId);
  const { token } = await appointments.configureAppointments(scope, { kind: "publish", id: serviceId, revision: 1 });
  if (!token) throw new Error("Publish did not return a link token");
  return { resourceId, serviceId, visitor: { businessId: scope.businessId, link: token } };
}

async function publicSlots(visitor: { businessId: string; link: string }, day: string) {
  const schedule = await db.withTenant(visitor.businessId, () => appointments.schedule(visitor, { day }));
  if (!schedule.slots) throw new Error("Public availability did not return slots");
  return schedule.slots;
}

async function addCustomer(scope: StaffScope, name: string, phone?: string, smsConsent = false) {
  return parties.createCustomer(scope.businessId, { name, phone, smsConsent });
}

async function waitForRuntimeWaiters(guard: Client) {
  const deadline = Date.now() + 5_000;
  let pids: number[] = [];
  do {
    const { rows } = await guard.query<{ pid: number }>(
      `SELECT DISTINCT waiter.pid
         FROM pg_locks AS holder
         JOIN pg_locks AS waiter USING (locktype, database, classid, objid, objsubid)
         JOIN pg_stat_activity AS activity ON activity.pid = waiter.pid
        WHERE holder.pid = pg_backend_pid() AND holder.locktype = 'advisory' AND holder.granted
          AND NOT waiter.granted AND activity.usename = $1`,
      [runtimeRole],
    );
    pids = rows.map(({ pid }) => pid);
    if (pids.length === 2) return pids;
    await delay(20);
  } while (Date.now() < deadline);
  throw new Error(`Expected two runtime booking backends to wait on the same lock, found ${pids.length}`);
}

function staffBooking(serviceId: string, resourceId: string, customerId: string, startsAt: string) {
  return { action: "book", requestId: randomUUID(), serviceId, resourceId, customerId, startsAt };
}

function publicBooking(slot: { startsAt: string; resourceId: string }, name: string, phone: string) {
  return {
    action: "book", requestId: randomUUID(), receipt: randomBytes(32).toString("hex"),
    startsAt: slot.startsAt, resourceId: slot.resourceId, name, phone,
  };
}

describe("CRM service appointments on PostgreSQL", () => {
  it("serializes staff and public submissions on two runtime backends for one resource across services", async () => {
    const scope = await seedBranch();
    const { resourceId, visitor } = await setup(scope);
    const staffServiceId = await addService(scope, resourceId, "Staff consultation");
    const customer = await addCustomer(scope, "Staff customer");
    const day = futureDay();
    const slots = await publicSlots(visitor, day);
    const slot = slots[0];
    expect(slot).toMatchObject({ label: "10:00", startsAt: `${day}T06:30:00.000Z`, endsAt: `${day}T07:00:00.000Z` });
    expect(slot.resourceId).toMatch(/^[a-f0-9]{32}$/);
    expect(slot.resourceId).not.toBe(resourceId);
    expect(await publicSlots(visitor, futureDay(4))).toEqual([]); // service holiday
    expect(await publicSlots(visitor, futureDay(5))).toEqual([]); // resource closure
    const staff = staffBooking(staffServiceId, resourceId, customer.id, slot.startsAt);
    const visitorRequest = publicBooking(slot, "Public customer", "09121112233");

    const guard = owner!;
    const lockKey = `crm-book:${scope.businessId}:${scope.locationId}`;
    // Gate both real transactions before their capacity reads. Unlike just
    // Promise.all(), the lock view proves they overlapped on separate backends.
    await guard.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
    const submissions = Promise.allSettled([
      appointments.changeAppointment(scope, staff),
      appointments.changeAppointment(visitor, visitorRequest),
    ]);
    try {
      expect(await waitForRuntimeWaiters(guard)).toHaveLength(2);
    } finally {
      await guard.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]);
      await submissions;
    }

    const results = await submissions;
    const winner = results.findIndex((result) => result.status === "fulfilled");
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const loser = results[1 - winner];
    expect(loser).toMatchObject({ status: "rejected", reason: { message: "slot_unavailable", status: 409 } });
    const { rows } = await db.withTenant(scope.businessId, () => db.query(
      `SELECT a.source, a.source_id, a.status, e.action, e.request_id, e.version
         FROM crm_appointments a LEFT JOIN crm_appointment_events e ON e.appointment_id = a.id
        WHERE a.location_id = $1`, [scope.locationId],
    ));
    const sourceId = winner === 0 ? staff.requestId : visitorRequest.requestId;
    expect(rows).toEqual([{
      source: winner === 0 ? "staff" : "public", source_id: sourceId,
      status: winner === 0 ? "confirmed" : "requested", action: "book", request_id: sourceId, version: 1,
    }]);
    const remaining = await publicSlots(visitor, day);
    expect(remaining.map(({ label }) => label)).not.toContain("10:30"); // would overlap the buffers
    expect(remaining.map(({ label }) => label)).toContain("11:00"); // touches the buffer boundary only
  });

  it("replays commands without duplicating audit or activity and shows lifecycle on the canonical customer file", async () => {
    const scope = await seedBranch();
    const { visitor } = await setup(scope);
    const customer = await addCustomer(scope, "Canonical customer", "+989122233344", true);
    const day = futureDay();
    const slots = await publicSlots(visitor, day);
    const first = slots[0];
    const later = slots.at(-1)!;
    expect(later.startsAt).not.toBe(first.startsAt);
    const request = publicBooking(first, customer.displayName, "۰۹۱۲۲۲۳۳۳۴۴");
    const booking = await appointments.changeAppointment(visitor, request);
    expect(booking).toMatchObject({ startsAt: first.startsAt, status: "requested", version: 1, price: 250_000 });
    expect(booking).not.toHaveProperty("id");
    expect(await appointments.changeAppointment(visitor, request)).toEqual(booking);
    await expect(appointments.changeAppointment(visitor, { ...request, startsAt: later.startsAt }))
      .rejects.toMatchObject({ message: "idempotency_conflict", status: 409 });

    const agenda = () => db.withTenant(scope.businessId, () => appointments.schedule(scope, { customer: customer.id, day }));
    const initial = (await agenda()).agenda;
    expect(initial).toEqual([expect.objectContaining({ customer_id: customer.id, status: "requested" })]);
    const id = initial![0].id as string;
    const confirm = { action: "confirm", id, requestId: randomUUID(), version: 1, reason: "Agreed by phone" };
    const confirmed = await appointments.changeAppointment(scope, confirm);
    expect(confirmed).toMatchObject({ id, status: "confirmed", version: 2 });
    expect(await appointments.changeAppointment(scope, confirm)).toEqual(confirmed);
    await expect(appointments.changeAppointment(scope, { ...confirm, requestId: randomUUID() }))
      .rejects.toMatchObject({ message: "stale", status: 409 });

    const cancel = { action: "cancel", receipt: request.receipt, requestId: randomUUID(), version: 3 };
    const moved = await appointments.changeAppointment(visitor, {
      action: "reschedule", receipt: request.receipt, requestId: randomUUID(), version: 2,
      startsAt: later.startsAt, resourceId: later.resourceId,
    });
    expect(moved).toMatchObject({ status: "requested", version: 3, startsAt: later.startsAt });
    await expect(appointments.changeAppointment(visitor, { ...cancel, receipt: randomBytes(32).toString("hex") }))
      .rejects.toMatchObject({ message: "unavailable", status: 404 });
    expect(await appointments.changeAppointment(visitor, cancel)).toMatchObject({ status: "cancelled", version: 4 });
    await expect(appointments.changeAppointment(scope, { ...confirm, requestId: randomUUID(), version: 4 }))
      .rejects.toMatchObject({ message: "transition_denied", status: 409 });
    expect((await publicSlots(visitor, day)).map(({ startsAt }) => startsAt)).toContain(later.startsAt);

    expect((await agenda()).agenda).toEqual([expect.objectContaining({
      customer_id: customer.id, status: "cancelled", version: 4,
      events: [
        expect.objectContaining({ action: "cancel", actor: null, at: expect.any(String),
          previous: expect.objectContaining({ status: "requested", startsAt: later.startsAt }),
          current: expect.objectContaining({ status: "cancelled" }) }),
        expect.objectContaining({ action: "reschedule", actor: null,
          previous: expect.objectContaining({ startsAt: first.startsAt }),
          current: expect.objectContaining({ status: "requested", startsAt: later.startsAt }) }),
        expect.objectContaining({ action: "confirm", actor: actorName, reason: confirm.reason,
          previous: expect.objectContaining({ status: "requested" }), current: expect.objectContaining({ status: "confirmed" }) }),
        expect.objectContaining({ action: "book", actor: null, previous: null, current: expect.objectContaining({ status: "requested" }) }),
      ],
    })]);
    const { rows: activities } = await db.withTenant(scope.businessId, () => db.query(
      "SELECT customer_id, kind FROM crm_activities",
    ));
    expect(activities).toEqual(Array.from({ length: 4 }, () => ({ customer_id: customer.id, kind: "meeting" })));
    const { rows: customers } = await db.withTenant(scope.businessId, () => db.query(
      "SELECT id, sms_consent, marketing_consent FROM parties WHERE 'customer' = ANY(roles)",
    ));
    expect(customers).toEqual([{ id: customer.id, sms_consent: true, marketing_consent: false }]);
  });

  it("refuses an ambiguous phone and does not grant consent when creating a canonical customer", async () => {
    const scope = await seedBranch();
    const { visitor } = await setup(scope);
    await addCustomer(scope, "Same phone A", "+989123344455");
    await addCustomer(scope, "Same phone B", "+989123344455");
    const slot = (await publicSlots(visitor, futureDay()))[0];
    const ambiguous = publicBooking(slot, "Same phone A", "09123344455");
    await expect(appointments.changeAppointment(visitor, ambiguous))
      .rejects.toMatchObject({ message: "contact_review", status: 409 });

    const request = publicBooking(slot, "New customer", "09124445566");
    expect(await appointments.changeAppointment(visitor, { ...request, smsConsent: true, marketingConsent: true }))
      .toMatchObject({ status: "requested", version: 1 });
    const { rows } = await db.withTenant(scope.businessId, () => db.query(
      `SELECT a.source_id, p.name, p.roles, p.sms_consent, p.marketing_consent
         FROM crm_appointments a JOIN parties p ON (p.business_id, p.id) = (a.business_id, a.customer_id)`,
    ));
    expect(rows).toEqual([{
      source_id: request.requestId, name: request.name, roles: ["customer"], sms_consent: false, marketing_consent: false,
    }]);
  });

  it("enforces runtime tenant RLS, service branch scoping and composite foreign keys", async () => {
    const main = await seedBranch();
    const sibling = await seedBranch(main.businessId);
    const foreign = await seedBranch();
    const a = await setup(main);
    const b = await setup(sibling);
    const c = await setup(foreign);
    const customer = await addCustomer(main, "Primary customer");
    const foreignCustomer = await addCustomer(foreign, "Foreign customer");
    const day = futureDay();
    const slot = (await publicSlots(a.visitor, day))[0];
    const booking = await appointments.changeAppointment(main, staffBooking(a.serviceId, a.resourceId, customer.id, slot.startsAt));
    await appointments.changeAppointment(foreign, staffBooking(c.serviceId, c.resourceId, foreignCustomer.id, slot.startsAt));

    const { rows: role } = await db.query(`SELECT current_user AS role, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
      FROM pg_roles WHERE rolname = current_user`);
    expect(role).toEqual([{ role: runtimeRole, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }]);
    const { rows: flags } = await db.query(`SELECT relname, relrowsecurity, relforcerowsecurity, relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS owned
      FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname::text = ANY($1::text[]) ORDER BY relname`, [tables]);
    expect(flags).toEqual([...tables].sort().map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true, owned: false })));
    for (const table of tables) {
      const select = `SELECT DISTINCT business_id FROM ${table}`;
      expect((await db.query(select)).rows).toEqual([]);
      expect((await db.withTenant(main.businessId, () => db.query(select))).rows).toEqual([{ business_id: main.businessId }]);
      expect((await db.withTenant(foreign.businessId, () => db.query(select))).rows).toEqual([{ business_id: foreign.businessId }]);
    }
    await expect(db.withTenant(main.businessId, () => db.query(
      `INSERT INTO crm_appointment_resources (business_id, location_id, label, capacity, weekdays, opens, closes)
       VALUES ($1, $2, 'Foreign insert', 1, ARRAY[0]::smallint[], 0, 60)`, [foreign.businessId, foreign.locationId],
    ))).rejects.toMatchObject({ code: "42501" });
    expect((await db.withTenant(main.businessId, () => db.query(
      "UPDATE crm_appointment_services SET label = 'Foreign update' WHERE id = $1", [c.serviceId],
    ))).rowCount).toBe(0);

    await expect(db.withTenant(foreign.businessId, () => appointments.schedule({ ...a.visitor, businessId: foreign.businessId }, { day })))
      .rejects.toMatchObject({ message: "unavailable", status: 404 });
    await expect(db.withTenant(sibling.businessId, () => appointments.schedule(sibling, { day, serviceId: a.serviceId })))
      .rejects.toMatchObject({ message: "unavailable", status: 404 });
    await expect(appointments.changeAppointment(sibling, { action: "cancel", id: booking.id, requestId: randomUUID(), version: 1 }))
      .rejects.toMatchObject({ message: "unavailable", status: 404 });
    await expect(appointments.configureAppointments({ ...main, canConfigure: false }, { kind: "revoke", id: a.serviceId, revision: 2 }))
      .rejects.toMatchObject({ message: "forbidden", status: 403 });
    await expect(db.withTenant(main.businessId, () => db.query(
      `INSERT INTO crm_appointment_assignments (business_id, location_id, service_id, resource_id) VALUES ($1, $2, $3, $4)`,
      [main.businessId, main.locationId, a.serviceId, b.resourceId],
    ))).rejects.toMatchObject({ code: "23503" });
    await expect(db.withTenant(main.businessId, () => db.query(
      "UPDATE crm_appointments SET customer_id = $2 WHERE id = $1", [booking.id, foreignCustomer.id],
    ))).rejects.toMatchObject({ code: "23503" });
  });

  it("permits completion and no-show only after a confirmed appointment starts", async () => {
    const scope = await seedBranch();
    const { serviceId, resourceId, visitor } = await setup(scope);
    const customer = await addCustomer(scope, "Terminal outcomes customer");
    const slots = await publicSlots(visitor, futureDay());
    const first = await appointments.changeAppointment(scope, staffBooking(serviceId, resourceId, customer.id, slots[0].startsAt));
    const second = await appointments.changeAppointment(scope, staffBooking(serviceId, resourceId, customer.id, slots.at(-1)!.startsAt));
    const complete = { action: "complete", id: first.id, requestId: randomUUID(), version: 1 };
    const noShow = { action: "no_show", id: second.id, requestId: randomUUID(), version: 1 };
    await expect(appointments.changeAppointment(scope, complete)).rejects.toMatchObject({ message: "transition_denied", status: 409 });
    await expect(appointments.changeAppointment(scope, noShow)).rejects.toMatchObject({ message: "transition_denied", status: 409 });

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.parse(first.startsAt) - 30 * 60_000));
      await expect(appointments.changeAppointment(scope, { ...complete, action: "cancel" }))
        .rejects.toMatchObject({ message: "cutoff", status: 409 });
      vi.setSystemTime(new Date(Date.parse(second.startsAt) + 60_000));
      expect(await appointments.changeAppointment(scope, complete)).toMatchObject({ status: "completed", version: 2 });
      expect(await appointments.changeAppointment(scope, noShow)).toMatchObject({ status: "no_show", version: 2 });
    } finally {
      vi.useRealTimers();
    }
    const { rows } = await db.withTenant(scope.businessId, () => db.query(
      `SELECT action, version, actor_id, previous->>'status' AS previous, current_state->>'status' AS current
         FROM crm_appointment_events WHERE version = 2 ORDER BY action`,
    ));
    expect(rows).toEqual([
      { action: "complete", version: 2, actor_id: scope.actorId, previous: "confirmed", current: "completed" },
      { action: "no_show", version: 2, actor_id: scope.actorId, previous: "confirmed", current: "no_show" },
    ]);
  });
});
