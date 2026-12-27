"use client";

import { useEffect, useState } from "react";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Alert, V18Button, V18Field } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import type { ReactNode } from "react";
import "@/app/dashboard/v18/tokens.css";
import styles from "./appointment-ui.module.css";
import { toPersianDigits } from "@/lib/digits";
import type { Slot, Status } from "@/lib/crm-appointments";

export const control = `v18-input min-h-11 w-full ${styles.target}`;
export const selectControl = `v18-select min-h-11 w-full ${styles.target}`;
export const button = `v18-btn min-h-11 ${styles.target}`;
export const primary = `${button} is-primary`;
export const wrapButton = `${button} ${styles.wrap}`;
export const choiceButton = `${button} ${styles.choice}`;
export function SelectedMark() {
  return <span aria-hidden="true">✓</span>;
}

const errors: Record<string,string> = {
  unavailable:"این لینک یا نوبت در دسترس نیست.", slot_unavailable:"این زمان دیگر خالی نیست. زمان دیگری را انتخاب کنید.",
  outside_horizon:"تاریخی از امروز تا ۹۰ روز آینده انتخاب کنید.", contact_review:"شماره با اطلاعات پرونده مطابقت ندارد. برای ثبت نوبت با مجموعه تماس بگیرید.",
  invalid_mobile:"شمارهٔ همراه معتبر وارد کنید.", cutoff:"مهلت تغییر یا لغو این نوبت گذشته است.", stale:"اطلاعات تغییر کرده است. صفحه را تازه کنید.",
  forbidden:"این عمل مجاز نیست.", branch_denied:"به این شعبه دسترسی ندارید.", offline:"ارتباط برقرار نشد. اینترنت را بررسی کنید و دوباره تلاش کنید.",
  rate_limit:"تعداد درخواست‌ها زیاد است. یک دقیقه دیگر تلاش کنید.", invalid_booking:"ورودی‌ها را بررسی کنید.",
  transition_denied:"این عمل برای وضعیت فعلی نوبت مجاز نیست.", idempotency_conflict:"این درخواست قبلاً ثبت شده. صفحه را تازه کنید و نوبت را بررسی کنید.",
};
export const errorText = (code: string) => errors[code] ?? "انجام درخواست ممکن نشد. دوباره تلاش کنید.";
export async function appointmentFetch<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(url,{cache:"no-store",...options}); }
  catch { throw new Error("offline"); }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(response.status === 429 ? "rate_limit" : body?.error ?? "temporary_failure");
  return body as T;
}
export function appointmentPost<T>(url: string, payload: object) {
  return appointmentFetch<T>(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
}
export function useAppointments<T>(url: string | null, revision: number, managementKey?: string, retentionKey?: string) {
  const key = `${url ?? ""}:${revision}:${managementKey ?? ""}`;
  const [result,setResult] = useState<{
    key: string; error?: string; last?: { key: string; scope?: string; value: T };
  } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void appointmentFetch<T>(url,{signal:controller.signal,headers:managementKey ? {"X-Appointment-Receipt":managementKey} : {}})
      .then(value => { if (!controller.signal.aborted) setResult({key,last:{key,scope:retentionKey,value}}); })
      .catch((error:Error) => {
        if (controller.signal.aborted) return;
        // If access is no longer valid, drop the previous response entirely.
        const revoked = ["unavailable", "forbidden", "unauthenticated", "branch_denied"].includes(error.message);
        setResult(previous => ({key,error:error.message,last:revoked ? undefined : previous?.last}));
      });
    return () => controller.abort();
  },[url,key,managementKey,retentionKey]);
  const currentValue = url && result?.key === key && !result.error && result.last?.key === key ? result.last.value : undefined;
  // Retained values are only for presentation. Writes must use the current response.
  const retained = url && retentionKey && result?.last?.scope === retentionKey ? result.last.value : undefined;
  return {value:currentValue ?? retained, currentValue,
    error:result?.key === key ? result.error : undefined, loading:!!url && result?.key !== key};
}
export type Receipt = { status:Status; startsAt:string; endsAt:string; version:number; label:string; price:number|null };
export type DaySlots = {
  branch:string; zone:string; today:string; day:string;
  service:{label:string;price:number|null;duration:number;cutoff:number;move:boolean;cancel:boolean;requireResource:boolean;lead:number};
  choices:{key:string;label:string}[];
  slots:Slot[]; booking:Receipt|null;
};

export function SlotPicker({day, data, onDay, slot, onSlot, loading, unavailable = false}: {
  day:string; data?:DaySlots; onDay:(day:string)=>void; slot:Slot|null; onSlot:(slot:Slot|null)=>void; loading:boolean; unavailable?:boolean;
}) {
  const [resource,setResource] = useState("");
  const actual = data?.choices.some(choice => choice.key === resource) ? resource : "";
  const choices = data?.service.requireResource
    ? data.slots.filter(s => s.resourceId === actual)
    : [...new Map(data?.slots.map(s => [s.startsAt,s])).values()];
  const showSlots = !loading && !unavailable && data;
  const slotStatus = loading ? "در حال دریافت زمان‌های آزاد…" : !showSlots ? "" : !data.slots.length ?
    "برای این روز زمان آزادی نیست. روز دیگری انتخاب کنید." : data.service.requireResource && !actual ?
    "برای دیدن ساعت‌ها ارائه‌دهنده را انتخاب کنید." : !choices.length ? "این ارائه‌دهنده در این روز وقت ندارد." :
    `${toPersianDigits(choices.length)} زمان آزاد پیدا شد.`;
  return <div className="space-y-3">
    <V18Field label="روز نوبت" htmlFor="appointment-day">
      <JalaliDatePicker id="appointment-day" value={day || data?.day || ""} clearable={false} onChange={onDay}
        touchSize className={control} timeZone={data?.zone}/></V18Field>
    {data?.service.requireResource ? <V18Field label="ارائه‌دهنده" htmlFor="appointment-resource">
      <select id="appointment-resource" className={selectControl} value={actual} disabled={!showSlots} onChange={event => {setResource(event.target.value);onSlot(null);}}>
        <option value="">انتخاب کنید</option>{data.choices.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select></V18Field> : null}
    <p role="status" className={slotStatus ? undefined : "sr-only"}>{slotStatus}</p>
    {showSlots && choices.length > 0 ? <div role="group" aria-label="ساعت‌های آزاد" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {choices.map(s => {
        const selected = slot?.startsAt === s.startsAt && slot.resourceId === s.resourceId;
        return <button key={`${s.startsAt}:${s.resourceId}`} type="button" className={choiceButton}
          aria-pressed={selected} onClick={() => onSlot(s)}>
          {selected ? <SelectedMark/> : null}<bdi>{toPersianDigits(s.label)}</bdi>
        </button>;
      })}
    </div> : null}
  </div>;
}
export function AppointmentErrorCard({code,retry}: {code:string;retry?:()=>void}) {
  return <V18Alert title="دریافت اطلاعات ناموفق بود" tone="danger" action={retry ?
    <V18Button className="min-h-11" onClick={retry}>تلاش دوباره</V18Button> : undefined}>{errorText(code)}</V18Alert>;
}

export function AppointmentHeader({title,description,actions,heading:Heading = "h1"}: {
  title:string;description:string;actions?:ReactNode;heading?:"h1"|"h2";
}) {
  return <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
    <div><Heading className="text-xl font-bold">{title}</Heading><p className="mt-1 text-sm text-muted-foreground">{description}</p></div>
    {actions}
  </header>;
}
export function AppointmentLoading() {
  return <div className="grid gap-3" role="status" aria-label="در حال بارگیری نوبت‌ها">
    <V18Skeleton style={{height:52}}/><V18Skeleton style={{height:52}}/><V18Skeleton style={{height:52}}/>
  </div>;
}
