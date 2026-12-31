import { isoDateInTimeZone, isValidIsoDate } from "./jalali";
import { formatTimeInTimeZone, todayIsoInTimeZone, zonedDateTimeToIso } from "./reservations";
import { isUuid } from "./uuid";

export const statuses = {
  requested: "درخواست شده", confirmed: "تأیید شده", cancelled: "لغو شده", completed: "انجام شده", no_show: "مراجعه نکرد",
} as const;
export type Status = keyof typeof statuses;
export const actions = {
  book: "ثبت نوبت", confirm: "تأیید", reschedule: "تغییر زمان", cancel: "لغو", complete: "تکمیل", no_show: "عدم مراجعه",
} as const;
export type Action = keyof typeof actions;
export type Hours = { weekdays: number[]; opens: number; closes: number; closed_dates: string[] };
export interface Resource extends Hours, Record<string, unknown> { id: string; label: string; capacity: number; active: boolean; revision: number }
export interface Service extends Hours, Record<string, unknown> {
  id: string; label: string; duration: number; buffer_before: number; buffer_after: number;
  price_rial: number | null; require_resource: boolean; lead_minutes: number; cutoff_minutes: number;
  allow_move: boolean; allow_cancel: boolean; reminder_minutes: number; active: boolean; revision: number;
  resource_ids: string[]; published: boolean;
}
export interface Busy extends Record<string, unknown> { resource_id: string; busy_from: Date; busy_until: Date }
export type Slot = { startsAt: string; endsAt: string; resourceId: string; label: string };
export type Policy = Pick<Service,"allow_cancel"|"allow_move"|"cutoff_minutes">;
export class AppointmentError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export function ensure(value: unknown, code = "invalid_booking", status = 400): asserts value {
  if (!value) throw new AppointmentError(code, status);
}
export function identifier(value: unknown) {
  ensure(isUuid(value));
  return value.toLowerCase();
}
export function text(value: unknown, max = 70) {
  ensure(typeof value === "string" && value.trim() && value.length <= max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value));
  return value.trim();
}
export type Payload = Record<string, unknown>;
function int(value: unknown, min: number, max: number) {
  ensure(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max);
  return value;
}
function flag(value: unknown) {
  ensure(typeof value === "boolean");
  return value;
}
export function settings(input: Payload) {
  const { weekdays, closed_dates: holidays } = input;
  ensure(Array.isArray(weekdays) && weekdays.length >= 1 && weekdays.length <= 7);
  ensure(Array.isArray(holidays) && holidays.length <= 120 && holidays.every(isValidIsoDate));
  const common = {
    label: text(input.label), active: flag(input.active),
    opens: int(input.opens, 0, 1439), closes: int(input.closes, 1, 1440),
    weekdays: [...new Set(weekdays.map(d => int(d, 0, 6)))], closed_dates: [...new Set<string>(holidays)],
  };
  ensure(common.opens < common.closes);
  if (input.kind === "resource") return { ...common, capacity: int(input.capacity, 1, 50) };
  ensure(input.kind === "service" && Array.isArray(input.resource_ids) && input.resource_ids.length > 0 && input.resource_ids.length <= 40);
  const service = {
    ...common, duration: int(input.duration, 5, 720), buffer_before: int(input.buffer_before, 0, 180),
    buffer_after: int(input.buffer_after, 0, 180), price_rial: input.price_rial === null ? null : int(input.price_rial, 0, Number.MAX_SAFE_INTEGER),
    lead_minutes: int(input.lead_minutes, 0, 43200), cutoff_minutes: int(input.cutoff_minutes, 0, 43200),
    reminder_minutes: int(input.reminder_minutes, 0, 10080), allow_move: flag(input.allow_move),
    allow_cancel: flag(input.allow_cancel), require_resource: flag(input.require_resource),
    resource_ids: [...new Set(input.resource_ids.map(identifier))],
  };
  ensure(service.duration + service.buffer_after + service.buffer_before <= common.closes - common.opens);
  return service;
}

export function nextStatus(status: Status, action: Exclude<Action,"book">, starts: number, now: number,
  policy: Policy, external: boolean): Status {
  ensure(status === "requested" || status === "confirmed", "transition_denied", 409);
  if (external) ensure(action === "cancel" || action === "reschedule", "forbidden", 403);
  if (action === "complete" || action === "no_show") {
    ensure(status === "confirmed" && starts <= now, "transition_denied", 409);
    return action === "complete" ? "completed" : "no_show";
  }
  if (action === "confirm") {
    ensure(status === "requested" && starts > now, "transition_denied", 409);
    return "confirmed";
  }
  ensure(action === "cancel" || action === "reschedule");
  ensure(starts > now + policy.cutoff_minutes * 60000, "cutoff", 409);
  if (external) ensure(action === "cancel" ? policy.allow_cancel : policy.allow_move, "forbidden", 403);
  return action === "cancel" ? "cancelled" : external ? "requested" : status;
}

// A capacity of two can fit a long service across two adjacent short ones.
// Counting all intersecting rows instead of peak simultaneous demand is wrong.
export function hasCapacity(busy: Busy[], from: number, until: number, capacity: number) {
  const events: [number, number][] = [];
  for (const r of busy) {
    if (+r.busy_from >= until || +r.busy_until <= from) continue;
    events.push([+r.busy_from, 1], [+r.busy_until, -1]);
  }
  let count = 0;
  for (const [, delta] of events.sort(([a,x],[b,y]) => a-b || x-y)) {
    count += delta;
    if (count >= capacity) return false;
  }
  return true;
}
export function clock(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2,"0")}:${String(minute % 60).padStart(2,"0")}`;
}
export function allowedDay(day: unknown, zone: string, now: Date) {
  ensure(isValidIsoDate(day));
  const today = todayIsoInTimeZone(zone, now);
  ensure(day >= today && Date.parse(day) <= Date.parse(today) + 90 * 86400000, "outside_horizon");
  return day;
}
export function inBranch(branchId: string, allowed: readonly string[], requested?: unknown) {
  ensure(allowed.includes(branchId) && (requested === undefined || requested === branchId), "branch_denied", 403);
}

// Same generator for listing, first submission and moving. Enumerate once per
// branch day, not once per candidate/resource. Reject nonexistent wall times
// and intervals across an offset change (no ambiguous end or truncated buffer).
export function availableSlots(service: Service, resources: Resource[], day: string, zone: string, busy: Busy[], now: Date) {
  allowedDay(day, zone, now);
  const weekday = new Date(day).getUTCDay();
  const open = (s: Hours) => s.weekdays.includes(weekday) && !s.closed_dates.includes(day);
  if (!service.active || !open(service)) return [];
  const available = resources.filter(r => service.resource_ids.includes(r.id) && r.active && open(r));
  const slots: Slot[] = [];
  for (let minute = service.opens + service.buffer_before; minute + service.duration + service.buffer_after <= service.closes; minute += 15) {
    const startsAt = zonedDateTimeToIso(day, clock(minute), zone);
    const start = Date.parse(startsAt);
    if (start <= +now + service.lead_minutes * 60000) continue;
    const end = start + service.duration * 60000;
    const from = start - service.buffer_before * 60000;
    const until = end + service.buffer_after * 60000;
    const matches = (at: number, expected: number) => {
      const iso = new Date(at).toISOString();
      return isoDateInTimeZone(new Date(at), zone) === day && formatTimeInTimeZone(iso, zone) === clock(expected);
    };
    if (!matches(from, minute-service.buffer_before) || !matches(start, minute) ||
        !matches(until-60000, minute + service.duration + service.buffer_after - 1)) continue;
    for (const r of available) {
      if (minute-service.buffer_before < r.opens || minute+service.duration+service.buffer_after > r.closes) continue;
      if (!hasCapacity(busy.filter(b => b.resource_id === r.id), from, until, r.capacity)) continue;
      slots.push({ startsAt, endsAt: new Date(end).toISOString(), resourceId: r.id, label: clock(minute) });
    }
  }
  return slots;
}
