import { describe, expect, it } from "vitest";
import { availableSlots, hasCapacity, inBranch, nextStatus, settings, type Busy, type Resource, type Service } from "./crm-appointments";
import { formatJalali } from "./jalali";

const day = "2026-12-27";
const zone = "Asia/Tehran";
const today = new Date("2026-12-27T04:00:00Z");
const id = "21ff276a-6326-43ce-9085-6d68bb97a57a";
const hours = {weekdays:[0],opens:540,closes:615,closed_dates:[],revision:1,active:true,label:"مشاوره"};
const resource: Resource = {...hours,id,capacity:1};
const service: Service = {...hours,id:"service",duration:30,buffer_before:15,buffer_after:15,price_rial:900_000,
  require_resource:false,lead_minutes:0,cutoff_minutes:30,allow_move:true,allow_cancel:true,reminder_minutes:30,
  resource_ids:[id],published:true};
const at = (hhmm:string) => new Date(`${day}T${hhmm}:00.000Z`);
const busy = (from:string,to:string): Busy => ({resource_id:id,busy_from:at(from),busy_until:at(to)});

describe("authoritative appointment slots",()=>{
  it("uses branch-local working hours, buffer minutes and Jalali display",()=>{
    const slots = availableSlots(service,[resource],day,zone,[],today);
    expect(slots.map(s=>[s.label,s.startsAt,s.endsAt])).toEqual([
      ["09:15",`${day}T05:45:00.000Z`,`${day}T06:15:00.000Z`],
      ["09:30",`${day}T06:00:00.000Z`,`${day}T06:30:00.000Z`],
    ]);
    expect(formatJalali(slots[0].startsAt,{timeZone:zone,withTime:true})).toBe("۱۴۰۵/۱۰/۰۶ ۰۹:۱۵");
  });
  it("honors service and resource closures, weekdays and branch-local lead time",()=>{
    expect(availableSlots({...service,closed_dates:[day]},[resource],day,zone,[],today)).toEqual([]);
    expect(availableSlots(service,[{...resource,closed_dates:[day]}],day,zone,[],today)).toEqual([]);
    expect(availableSlots(service,[{...resource,weekdays:[1]}],day,zone,[],today)).toEqual([]);
    expect(availableSlots({...service,lead_minutes:115},[resource],day,zone,[],today).map(s=>s.label)).toEqual(["09:30"]);
  });
  it("counts buffers and does not count adjacent bookings as concurrent",()=>{
    expect(availableSlots(service,[resource],day,zone,[busy("05:25","05:40")],today).map(s=>s.label)).toEqual(["09:30"]);
    expect(hasCapacity([busy("05:00","05:30"),busy("05:30","06:00")],+at("05:15"),+at("05:45"),2)).toBe(true);
    expect(hasCapacity([busy("05:00","05:32"),busy("05:30","06:00")],+at("05:15"),+at("05:45"),2)).toBe(false);
  });
  it("rejects nonexistent local times in a DST gap instead of publishing phantom slots",()=>{
    const d = "2026-03-08";
    const slots = availableSlots({...service, opens:90, closes:240, buffer_before:0, buffer_after:0},
      [{...resource,opens:90,closes:240}],d,"America/New_York",[],new Date("2026-03-08T04:00:00Z"));
    expect(slots.some(s=>s.label.startsWith("02"))).toBe(false);
    expect(slots.some(s=>s.label === "03:00")).toBe(true);
  });
  it("validates price as integer Rial and keeps settings branch-assigned",()=>{
    const config = {...service,kind:"service"};
    expect(settings(config)).toMatchObject({price_rial:900_000,resource_ids:[id]});
    expect(()=>settings({...config,price_rial:100.5})).toThrow("invalid_booking");
    expect(()=>settings({...config,resource_ids:[]})).toThrow("invalid_booking");
    expect(()=>inBranch(id,[id],"foreign")).toThrow("branch_denied");
  });
});

describe("appointment lifecycle policy",()=>{
  const start = +at("06:00");
  const before = +at("05:00");
  it("confirms requests, requires a fresh review of public moves, and permits terminal outcomes",()=>{
    expect(nextStatus("requested","confirm",start,before,service,false)).toBe("confirmed");
    expect(nextStatus("confirmed","reschedule",start,before,service,true)).toBe("requested");
    expect(nextStatus("confirmed","cancel",start,before,service,true)).toBe("cancelled");
    expect(nextStatus("confirmed","complete",start,start,service,false)).toBe("completed");
    expect(nextStatus("confirmed","no_show",start,start,service,false)).toBe("no_show");
  });
  it("rejects unsafe transitions and enforces external permissions and cutoff",()=>{
    expect(()=>nextStatus("cancelled","confirm",start,before,service,false)).toThrow("transition_denied");
    expect(()=>nextStatus("confirmed","complete",start,before,service,false)).toThrow("transition_denied");
    expect(()=>nextStatus("requested","confirm",start,before,service,true)).toThrow("forbidden");
    expect(()=>nextStatus("confirmed","cancel",start,before,{...service,allow_cancel:false},true)).toThrow("forbidden");
    expect(()=>nextStatus("confirmed","reschedule",start,+at("05:30"),service,true)).toThrow("cutoff");
  });
});
