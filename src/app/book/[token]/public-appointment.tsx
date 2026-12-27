"use client";

import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { V18Field, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { AppointmentErrorCard, AppointmentLoading, AppointmentHeader, SlotPicker, appointmentPost, button, control, errorText, primary, useAppointments, type DaySlots, type Receipt } from "@/app/appointment-ui";
import { statuses, type Slot } from "@/lib/crm-appointments";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";

function subscribe(callback: () => void) {
  window.addEventListener("hashchange",callback);
  return () => window.removeEventListener("hashchange",callback);
}
function currentReceipt() {
  const fragment = location.hash.slice(1);
  return /^[a-f0-9]{64}$/.test(fragment) ? fragment : "";
}
function newSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
}
export function PublicAppointment({token}:{token:string}) {
  const key = useSyncExternalStore(subscribe,currentReceipt,()=>"");
  const [day,setDay] = useState("");
  const [slot,setSlot] = useState<Slot|null>(null);
  const [revision,refresh] = useState(0);
  const [mode,setMode] = useState<"reschedule"|"cancel"|null>(null);
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const [notice,setNotice] = useState("");
  const [name,setName] = useState("");
  const [phone,setPhone] = useState("");
  const attempt = useRef<{fingerprint:string;requestId:string;receipt:string}|null>(null);
  const valid = /^[a-f0-9]{64}$/.test(token);
  const path = `/api/book/${token}`;
  const {value,loading,error:loadError} = useAppointments<DaySlots>(valid ? `${path}?${new URLSearchParams(day ? {day} : {})}` : null,revision,key || undefined);
  const booking = value?.booking;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!value || saving) return;
    const action = booking ? mode : "book";
    if (!action || (action !== "cancel" && !slot)) return;
    const body = {action,startsAt:slot?.startsAt,resourceId:slot?.resourceId,
      name:booking ? undefined : name,phone:booking ? undefined : phone,version:booking?.version};
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = {fingerprint,requestId:crypto.randomUUID(),receipt:key || newSecret()};
    const {requestId,receipt} = attempt.current;
    setSaving(true); setError(""); setNotice("");
    try {
      const booked = await appointmentPost<Receipt>(path,{...body,requestId,receipt});
      if (!key) {
        window.history.replaceState(window.history.state,"",`#${receipt}`);
        window.dispatchEvent(new Event("hashchange"));
      }
      setNotice(statuses[booked.status]);
      setMode(null); setSlot(null); setDay(""); setName(""); setPhone(""); refresh(n=>n+1);
      attempt.current = null;
    } catch (reason) {
      const code = (reason as Error).message;
      setError(code);
      if (code === "slot_unavailable" || code === "stale") { setSlot(null); refresh(n=>n+1); }
    } finally { setSaving(false); }
  }
  async function copyReceipt() {
    try { await navigator.clipboard.writeText(location.href); setNotice("لینک خصوصی کپی شد."); }
    catch { setNotice("لینک را از نوار نشانی مرورگر کپی کنید."); }
  }
  const duration = value ? `${toPersianDigits(value.service.duration)} دقیقه` : "";
  const price = value?.service.price == null ? "" : ` · ${formatPersianNumber(value.service.price)} ریال`;
  const canChange = booking && (booking.status === "requested" || booking.status === "confirmed") &&
    Date.parse(booking.startsAt) > Date.now() + (value?.service.cutoff ?? 0)*60000;
  return <main dir="rtl" className="v18-surface-root mx-auto min-h-screen max-w-xl space-y-4 p-4">
      <AppointmentHeader title={value?.service.label ?? "نوبت خدمات"} description={value ? `${value.branch} · ${duration}${price}` : "انتخاب زمان و پیگیری نوبت"}/>
      {!valid ? <AppointmentErrorCard code="unavailable"/> : null}
      {loading ? <AppointmentLoading/> : null}
      {loadError ? <AppointmentErrorCard code={loadError} retry={()=>refresh(n=>n+1)}/> : null}
      {notice ? <p className="mb-3 rounded-lg bg-muted p-3" role="status">{notice}</p> : null}
      {error ? <p className="mb-3 text-destructive" role="alert">{errorText(error)}</p> : null}
      {booking && value ? <V18Panel title={statuses[booking.status]} description={formatJalali(booking.startsAt,{timeZone:value.zone,withMonthName:true,withTime:true})}>
        <p className="mb-3 text-sm text-muted-foreground">این لینک خصوصی است. برای پیگیری نوبت آن را نگه دارید.</p>
        {booking.status === "requested" ? <p className="mb-3 text-sm">نوبت هنوز تأیید نشده است.</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={copyReceipt}>کپی لینک خصوصی</button>
          {canChange && value.service.move ? <button className={button} type="button" onClick={()=>{setMode("reschedule");setSlot(null);}}>تغییر زمان</button> : null}
          {canChange && value.service.cancel ? <button className={button} type="button" onClick={()=>setMode("cancel")}>لغو نوبت</button> : null}
        </div>
      </V18Panel> : null}
      {value && (!booking || mode) ? <V18Panel className="mt-4" title={mode === "cancel" ? "لغو نوبت" : mode ? "انتخاب زمان جدید" : "درخواست نوبت"}>
        <form className="space-y-4" onSubmit={submit}>
          {mode !== "cancel" ? <SlotPicker day={day} data={value} onDay={d=>{setDay(d);setSlot(null);}} slot={slot} onSlot={setSlot} loading={loading}/> : <p>با تأیید، زمان برای دیگر مشتریان آزاد می‌شود.</p>}
          {!booking ? <>
            <V18Field label="نام و نام خانوادگی" htmlFor="appointment-name"><input id="appointment-name" className={control} name="name" autoComplete="name" maxLength={70} value={name} onChange={e=>setName(e.target.value)} required/></V18Field>
            <V18Field label="شمارهٔ همراه" htmlFor="appointment-phone"><input id="appointment-phone" className={control} name="phone" dir="ltr" type="tel" autoComplete="tel" maxLength={32} value={phone} onChange={e=>setPhone(e.target.value)} required/></V18Field>
            <p className="text-sm text-muted-foreground">اطلاعات تماس برای ثبت و پیگیری نوبت استفاده می‌شود. ثبت نوبت به معنی رضایت دریافت پیامک نیست.</p>
          </> : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={saving || (mode !== "cancel" && !slot)}>{saving ? "در حال ثبت…" : mode === "cancel" ? "تأیید لغو" : mode ? "درخواست تغییر" : "ثبت درخواست"}</button>
            {mode ? <button type="button" className={button} onClick={()=>setMode(null)}>بازگشت</button> : null}
          </div>
        </form>
      </V18Panel> : null}
  </main>;
}
