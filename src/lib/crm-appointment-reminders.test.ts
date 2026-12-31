import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sql = vi.fn();
const withTenant = vi.fn(async (_id: string, fn: () => Promise<unknown>, _options?: unknown) => fn());
const withoutTenantScope = vi.fn(async (_reason: string, fn: () => Promise<unknown>) => fn());
const getCustomer = vi.fn();
const isAppServiceOperational = vi.fn();
const readTemplateForBusiness = vi.fn();
const sendManagedLookup = vi.fn();

vi.mock("./db", () => ({
  query: (...args: unknown[]) => sql(...args),
  withTenant: (...args: Parameters<typeof withTenant>) => withTenant(...args),
  withoutTenantScope: (...args: Parameters<typeof withoutTenantScope>) => withoutTenantScope(...args),
}));
vi.mock("./parties-service", () => ({ getCustomer: (...args: unknown[]) => getCustomer(...args) }));
vi.mock("./service-activation/app-gate-service", () => ({
  isAppServiceOperational: (...args: unknown[]) => isAppServiceOperational(...args),
}));
vi.mock("./kavenegar/template-service", () => ({
  readTemplateForBusiness: (...args: unknown[]) => readTemplateForBusiness(...args),
}));
vi.mock("./kavenegar/lookup-send-service", () => ({
  sendManagedLookup: (...args: unknown[]) => sendManagedLookup(...args),
}));

import { runCrmAppointmentReminderTick } from "./crm-appointment-reminders";

const event = { id: "immutable-event", business_id: "tenant", location_id: "branch" };
const appointment = {
  customer_id: "customer", starts_at: new Date("2026-03-20T20:45:00Z"), started: false,
  timezone: "Asia/Tehran", store_name: "مرکز نمونه",
};
const customer = { isActive: true, smsConsent: true, phone: "۰۹۱۲۱۲۳۴۵۶۷", displayName: "سارا" };

let confirmation: boolean;
let reminder: boolean;
let enabled: boolean;
let failClaim: boolean;
let current: typeof appointment | null;
let claims: Set<string>;

const calls = (text: string) => sql.mock.calls.filter(([statement]) => statement.includes(text));

describe("the central appointment notification tick, with the real managed dispatcher", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    withTenant.mockImplementation(async (_id, fn) => fn());
    withoutTenantScope.mockImplementation(async (_reason, fn) => fn());
    confirmation = true;
    reminder = false;
    enabled = true;
    failClaim = false;
    current = appointment;
    claims = new Set();
    getCustomer.mockResolvedValue(customer);
    isAppServiceOperational.mockResolvedValue(true);
    readTemplateForBusiness.mockResolvedValue({ id: "template", variables: ["date", "customer_name"] });
    sendManagedLookup.mockResolvedValue({
      status: "sent", templateId: "template", messageId: "message", segments: 1, chargedRial: 500,
    });
    sql.mockImplementation(async (statement: string, params: unknown[]) => {
      if (statement.includes("LIMIT $1")) {
        return { rows: (statement.includes("confirmation_due") ? confirmation : reminder) ? [event] : [] };
      }
      if (statement.includes("INSERT INTO kavenegar_lookup_trigger_sends")) {
        if (failClaim) throw new Error("database unavailable");
        const [, trigger, key] = params;
        const claim = `${trigger}:${key}`;
        if (claims.has(claim)) return { rows: [] };
        claims.add(claim);
        return { rows: [{ id: claim }] };
      }
      if (statement.includes("FROM kavenegar_lookup_triggers")) {
        return { rows: enabled ? [{ template_id: "template" }] : [] };
      }
      if (statement.includes("JOIN crm_appointments")) return { rows: current ? [current] : [] };
      if (statement.includes("UPDATE kavenegar_lookup_trigger_sends")) return { rows: [] };
      if (statement.includes("UPDATE crm_appointment_events")) {
        if (statement.includes("confirmation_due")) confirmation = false;
        else reminder = false;
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${statement}`);
    });
  });

  it("scans bounded due IDs, scopes each job, and sends one message per event and kind even after replay", async () => {
    reminder = true;
    await runCrmAppointmentReminderTick();
    expect(withoutTenantScope).toHaveBeenCalledTimes(2);
    expect(withTenant).toHaveBeenCalledWith("tenant", expect.any(Function), { locationId: "branch" });
    expect(calls("LIMIT $1").map(([statement, params]) => [statement, params])).toEqual([
      [expect.stringContaining("SELECT id, business_id, location_id"), [8]],
      [expect.stringContaining("WHERE reminder_due <= now()"), [8]],
    ]);
    expect(calls("JOIN crm_appointments")[0]).toEqual([
      expect.stringContaining("a.version = e.version AND a.status = 'confirmed'"),
      [event.id, event.business_id, event.location_id],
    ]);
    expect(getCustomer).toHaveBeenCalledWith("tenant", "customer");
    expect(sendManagedLookup).toHaveBeenCalledTimes(2);
    expect(sendManagedLookup).toHaveBeenCalledWith(expect.objectContaining({
      businessId: "tenant", templateId: "template", receptor: "+989121234567",
      variables: { date: "2026-03-21", customer_name: "سارا" },
    }));
    expect(calls("INSERT INTO kavenegar_lookup_trigger_sends").map(([, params]) => params)).toEqual([
      ["tenant", "appointment_confirmed", `appointment-event:${event.id}`],
      ["tenant", "appointment_reminder", `appointment-event:${event.id}`],
    ]);
    expect(calls("UPDATE kavenegar_lookup_trigger_sends").map(([, params]) => params[1])).toEqual(["sent", "sent"]);
    expect(confirmation).toBe(false);
    expect(reminder).toBe(false);
    confirmation = true;
    reminder = true;
    await runCrmAppointmentReminderTick();
    expect(sendManagedLookup).toHaveBeenCalledTimes(2);
    expect(confirmation).toBe(false);
    expect(reminder).toBe(false);
  });

  it("does not start an overlapping scan while a tick is in flight", async () => {
    const firstTick = runCrmAppointmentReminderTick();
    await runCrmAppointmentReminderTick();
    await firstTick;
    expect(calls("LIMIT $1")).toHaveLength(2);
    expect(sendManagedLookup).toHaveBeenCalledTimes(1);
  });

  it("records a stale or cancelled appointment as skipped", async () => {
    current = null;
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends")[0][1].slice(1, 3)).toEqual(["skipped", "appointment_changed"]);
    expect(getCustomer).not.toHaveBeenCalled();
    expect(sendManagedLookup).not.toHaveBeenCalled();
  });

  it("does not send a reminder after the appointment has started", async () => {
    confirmation = false;
    reminder = true;
    current = { ...appointment, started: true };
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends")[0][1].slice(1, 3)).toEqual(["skipped", "appointment_started"]);
    expect(sendManagedLookup).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...customer, smsConsent: false }, "no_consent"],
    [{ ...customer, phone: "02112345678" }, "missing_phone"],
    [{ ...customer, isActive: false }, "no_customer"],
  ])("skips a customer whose current record cannot be messaged (%j)", async (party, code) => {
    getCustomer.mockResolvedValue(party);
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends")[0][1].slice(1, 3)).toEqual(["skipped", code]);
    expect(sendManagedLookup).not.toHaveBeenCalled();
    expect(confirmation).toBe(false);
  });

  it("blocks a disabled trigger without reading any customer data", async () => {
    enabled = false;
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends")[0][1].slice(1, 3)).toEqual(["blocked", "trigger_disabled"]);
    expect(getCustomer).not.toHaveBeenCalled();
    expect(sendManagedLookup).not.toHaveBeenCalled();
  });

  it("blocks a disabled Growth service or a missing managed child account", async () => {
    isAppServiceOperational.mockResolvedValueOnce(false);
    sendManagedLookup.mockResolvedValueOnce({ status: "blocked", code: "sms_not_ready" });
    reminder = true;
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends").map(([, params]) => params.slice(1, 3))).toEqual([
      ["blocked", "growth_unavailable"], ["blocked", "sms_not_ready"],
    ]);
    expect(sendManagedLookup).toHaveBeenCalledTimes(1);
  });

  it("records a pre-send error as failed and an ambiguous send error as unknown", async () => {
    reminder = true;
    getCustomer.mockRejectedValueOnce(new Error("unavailable"));
    sendManagedLookup.mockRejectedValueOnce(new Error("uncertain"));
    await runCrmAppointmentReminderTick();
    expect(calls("UPDATE kavenegar_lookup_trigger_sends").map(([, params]) => params.slice(1, 3))).toEqual([
      ["failed", "dispatch_error"], ["unknown", "dispatch_error"],
    ]);
    expect(confirmation).toBe(false);
    expect(reminder).toBe(false);
  });

  it("keeps due work if the send claim could not be persisted", async () => {
    failClaim = true;
    await runCrmAppointmentReminderTick();
    expect(confirmation).toBe(true);
    expect(sendManagedLookup).not.toHaveBeenCalled();
  });

  it("is scheduled in server.ts only on the central runtime", () => {
    const server = readFileSync("server.ts", "utf8");
    expect(server).toContain("scheduleCentralTick(runCrmAppointmentReminderTick, APPOINTMENT_NOTICE_INTERVAL_MS, 45_000)");
    expect(server).not.toMatch(/schedule(?:Background|Site)Tick\(runCrmAppointmentReminderTick/);
  });
});
