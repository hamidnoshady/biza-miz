"use client";

import { useState, type FormEvent } from "react";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Field } from "@/app/dashboard/v18/v18-ui";
import { button, control, primary, selectControl } from "@/app/appointment-ui";
import type { Resource, Service } from "@/lib/crm-appointments";
import { formatJalali } from "@/lib/jalali";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { normalizeNumericText, toPersianDigits } from "@/lib/digits";

export type SettingsItem = { kind:"service"; value?:Service } | { kind:"resource"; value?:Resource };
const days = ["یکشنبه","دوشنبه","سه‌شنبه","چهارشنبه","پنجشنبه","جمعه","شنبه"];
function TimeField({name,label,value}: {name:"opens"|"closes";label:string;value:number}) {
  const time = Math.min(value, 1439);
  return <V18Field label={label} htmlFor={`${name}-hour`} className="min-w-0">
    <div dir="ltr" className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
      <select id={`${name}-hour`} name={`${name}-hour`} aria-label={`ساعت ${label}`} dir="rtl"
        className={selectControl} required defaultValue={Math.floor(time / 60)}>
        {timeOptions(24)}
      </select>
      <span aria-hidden="true">:</span>
      <select name={`${name}-minute`} aria-label={`دقیقه ${label}`} dir="rtl"
        className={selectControl} required defaultValue={time % 60}>
        {timeOptions(60)}
      </select>
    </div>
  </V18Field>;
}
function timeOptions(count:number) {
  return Array.from({length:count}, (_,i) => <option key={i} value={i}>{toPersianDigits(String(i).padStart(2,"0"))}</option>);
}
export function AppointmentSettings({item,resources,zone,saving,save}: {
  item:SettingsItem; resources:Resource[]; zone:string; saving:boolean; save:(body:object)=>void;
}) {
  const entry = item.value;
  const service = item.kind === "service" ? item.value : undefined;
  const resource = item.kind === "resource" ? item.value : undefined;
  const [holidays,setHolidays] = useState(entry?.closed_dates ?? []);
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    function numeric(key:string) { return Number(normalizeNumericText(String(form.get(key) ?? ""))); }
    function minutes(key:string) { return numeric(`${key}-hour`) * 60 + numeric(`${key}-minute`); }
    const base = {id:entry?.id,revision:entry?.revision,label:form.get("label"),kind:item.kind,
      opens:minutes("opens"),closes:form.has("midnight") ? 1440 : minutes("closes"),
      weekdays:form.getAll("weekdays").map(Number),closed_dates:holidays,active:form.has("active")};
    save(item.kind === "resource" ? {...base,capacity:numeric("capacity")} : {
      ...base, duration:numeric("duration"),buffer_before:numeric("buffer_before"),buffer_after:numeric("buffer_after"),
      lead_minutes:numeric("lead_minutes"),cutoff_minutes:numeric("cutoff_minutes"),reminder_minutes:numeric("reminder_minutes"),
      price_rial:form.get("price_rial") === "" ? null : numeric("price_rial"), require_resource:form.has("require_resource"),
      allow_move:form.has("allow_move"),allow_cancel:form.has("allow_cancel"),resource_ids:form.getAll("resource_ids"),
    });
  }
  return <form className="space-y-4" onSubmit={submit}>
    <V18Field label="عنوان نمایشی" htmlFor="appointment-label">
      <input id="appointment-label" name="label" defaultValue={entry?.label} maxLength={70} required className={control}/>
    </V18Field>
    <div className="grid gap-3 sm:grid-cols-2">
      <TimeField name="opens" label="آغاز کار" value={entry?.opens ?? 540}/>
      <TimeField name="closes" label="پایان کار" value={entry?.closes ?? 1020}/>
    </div>
    <Flag name="midnight" label="تا پایان همین روز" value={entry?.closes === 1440}/>
    <fieldset className="rounded-lg border border-border p-3"><legend>روزهای کاری</legend>
      <div className="grid grid-cols-2 gap-2">{days.map((label,day)=><Flag key={day} name="weekdays" label={label} itemValue={String(day)} value={entry ? entry.weekdays.includes(day) : day !== 5}/>)}</div>
    </fieldset>
    <fieldset className="rounded-lg border border-border p-3"><legend>تعطیلی‌های موردی</legend>
      <V18Field label="افزودن روز تعطیل" htmlFor="appointment-holiday">
        <JalaliDatePicker id="appointment-holiday" value="" ariaLabel="افزودن روز تعطیل" placeholder="افزودن روز تعطیل" onChange={d=>{if(d) setHolidays(v=>v.includes(d) || v.length>=120 ? v : [...v,d].sort());}} clearable={false} touchSize timeZone={zone} className={control}/>
      </V18Field>
      {holidays.map(d=><div key={d} className="mt-2 flex items-center justify-between gap-2"><span>{formatJalali(`${d}T12:00:00Z`,{timeZone:zone})}</span>
        <button type="button" className={button} aria-label={`حذف تعطیلی ${toPersianDigits(d)}`} onClick={()=>setHolidays(v=>v.filter(x=>x!==d))}>حذف</button></div>)}
    </fieldset>
    {item.kind === "resource" ? <NumberField name="capacity" label="ظرفیت هم‌زمان" value={resource?.capacity ?? 1} min={1} max={50}/> : <>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField name="duration" label="مدت خدمت (دقیقه)" value={service?.duration ?? 30} min={5} max={720}/>
        <NumberField name="price_rial" label="قیمت نمایشی (ریال)" value={service?.price_rial ?? undefined} max={Number.MAX_SAFE_INTEGER} optional/>
        <NumberField name="buffer_before" label="فاصلهٔ قبل (دقیقه)" value={service?.buffer_before ?? 0} max={180}/>
        <NumberField name="buffer_after" label="فاصلهٔ بعد (دقیقه)" value={service?.buffer_after ?? 0} max={180}/>
        <NumberField name="lead_minutes" label="مهلت ثبت از قبل (دقیقه)" value={service?.lead_minutes ?? 60} max={43200}/>
        <NumberField name="cutoff_minutes" label="مهلت تغییر یا لغو (دقیقه)" value={service?.cutoff_minutes ?? 120} max={43200}/>
        <NumberField name="reminder_minutes" label="یادآوری پیش از نوبت (دقیقه)" hint="صفر یعنی خاموش. ارسال پیامک فقط با تنظیم بودن سرویس پیامک و رضایت ثبت‌شدهٔ مشتری انجام می‌شود." value={service?.reminder_minutes ?? 0} max={10080}/>
      </div>
      <fieldset className="rounded-lg border border-border p-3"><legend>ارائه‌دهندگان خدمت</legend>
        {resources.length ? resources.map(r=><Flag key={r.id} name="resource_ids" label={r.label} itemValue={r.id} value={service?.resource_ids.includes(r.id) ?? false}/>) : <p>ابتدا یک ارائه‌دهنده بسازید.</p>}
      </fieldset>
      <Flag name="require_resource" label="مشتری ارائه‌دهنده را انتخاب کند" value={service?.require_resource ?? false}/>
      <Flag name="allow_move" label="مشتری بتواند زمان را تغییر دهد" value={service?.allow_move ?? false}/>
      <Flag name="allow_cancel" label="مشتری بتواند نوبت را لغو کند" value={service?.allow_cancel ?? false}/>
    </>}
    <Flag name="active" label="فعال (غیرفعال کردن، ثبت نوبت تازه را متوقف می‌کند)" value={entry?.active ?? true}/>
    <button className={primary} type="submit" disabled={saving || (item.kind === "service" && !resources.length)}>{saving ? "در حال ذخیره…" : "ذخیره تنظیمات"}</button>
  </form>;
}
function Flag({name,label,value,itemValue}: {name:string;label:string;value:boolean;itemValue?:string}) {
  return <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={name} defaultChecked={value} value={itemValue}/>{label}</label>;
}
function NumberField({name,label,hint,value,min=0,max,optional=false}:{name:string;label:string;hint?:string;value?:number;min?:number;max:number;optional?:boolean}) {
  const id = `appointment-${name}`;
  return <V18Field label={label} htmlFor={id} hint={hint}>
    <PersianNumberInput id={id} className={control} dir="ltr" name={name} defaultValue={value} min={min} max={max} required={!optional}/>
  </V18Field>;
}
