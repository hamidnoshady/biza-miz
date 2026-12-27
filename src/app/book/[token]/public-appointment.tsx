"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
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
type Mode = "reschedule"|"cancel";

export function PublicAppointment({token}:{token:string}) {
  const key = useSyncExternalStore(subscribe,currentReceipt,()=>"");
  const path = `/api/book/${token}`;
  // Drafts and idempotent retries belong to this link, not just to the displayed day.
  return <PublicAppointmentFlow key={`${path}:${key}`} token={token} path={path} receiptKey={key}/>;
}

function PublicAppointmentFlow({token,path,receiptKey:key}:{token:string;path:string;receiptKey:string}) {
  const [day,setDay] = useState("");
  const [slot,setSlot] = useState<Slot|null>(null);
  const [revision,refresh] = useState(0);
  const [mode,setMode] = useState<Mode|null>(null);
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const [notice,setNotice] = useState("");
  const [name,setName] = useState("");
  const [phone,setPhone] = useState("");
  const attempt = useRef<{fingerprint:string;requestId:string;receipt:string}|null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const rescheduleRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const valid = /^[a-f0-9]{64}$/.test(token);
  const {value,currentValue,loading,error:loadError} = useAppointments<DaySlots>(
    valid ? `${path}?${new URLSearchParams(day ? {day} : {})}` : null,revision,key || undefined,valid ? `${path}:${key}` : undefined);
  const booking = value?.booking;
  const showForm = !!value && (!booking || mode !== null);
  const showPicker = showForm && mode !== "cancel";
  const formTitle = mode === "cancel" ? "لغو نوبت" : mode ? "انتخاب زمان جدید" : "درخواست نوبت";
  const selectedSlot = slot && currentValue?.slots.some(s=>s.startsAt === slot.startsAt && s.resourceId === slot.resourceId) ? slot : null;
  const action = currentValue && (currentValue.booking ? mode : mode === null ? "book" : null);

  useLayoutEffect(()=>{if (mode) formRef.current?.focus();},[mode]);

  function enterMode(next: Mode) {
    setError(""); setSlot(null); setMode(next);
    if (next === "cancel") setDay("");
    if (mode === next) formRef.current?.focus();
  }

  function leaveMode() {
    const trigger = mode === "reschedule" ? rescheduleRef : cancelRef;
    trigger.current?.focus();
    setError(""); setSlot(null); setMode(null);
  }

  function changeDay(next: string) {
    if (next === (day || value?.day)) return;
    setDay(next); setSlot(null); refresh(n=>n+1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || saving || currentReceipt() !== key || (action !== "cancel" && !selectedSlot)) return;
    const currentBooking = currentValue?.booking;
    const body = {action,startsAt:selectedSlot?.startsAt,resourceId:selectedSlot?.resourceId,
      name:currentBooking ? undefined : name,phone:currentBooking ? undefined : phone,version:currentBooking?.version};
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = {fingerprint,requestId:crypto.randomUUID(),receipt:key || newSecret()};
    const {requestId,receipt} = attempt.current;
    setSaving(true); setError(""); setNotice("");
    try {
      const booked = await appointmentPost<Receipt>(path,{...body,requestId,receipt});
      if (!mainRef.current || currentReceipt() !== key) return;
      if (!key) {
        window.history.replaceState(window.history.state,"",`#${receipt}`);
        window.dispatchEvent(new Event("hashchange"));
        return;
      }
      setNotice(statuses[booked.status]);
      setMode(null); setSlot(null); setDay(""); setName(""); setPhone(""); refresh(n=>n+1);
      attempt.current = null;
    } catch (reason) {
      if (!mainRef.current || currentReceipt() !== key) return;
      const code = (reason as Error).message;
      setError(code);
      if (code === "slot_unavailable" || code === "stale") { setSlot(null); refresh(n=>n+1); }
    } finally { if (mainRef.current && currentReceipt() === key) setSaving(false); }
  }
  async function copyReceipt() {
    try { await navigator.clipboard.writeText(location.href); setNotice("لینک خصوصی کپی شد."); }
    catch { setNotice("لینک را از نوار نشانی مرورگر کپی کنید."); }
  }
  const duration = value ? `${toPersianDigits(value.service.duration)} دقیقه` : "";
  const price = value?.service.price == null ? "" : ` · ${formatPersianNumber(value.service.price)} ریال`;
  const canChange = booking && (booking.status === "requested" || booking.status === "confirmed") &&
    Date.parse(booking.startsAt) > Date.now() + (value?.service.cutoff ?? 0)*60000;
  return <main ref={mainRef} dir="rtl" className="v18-surface-root mx-auto min-h-screen max-w-xl space-y-4 p-4">
      <AppointmentHeader title={value?.service.label ?? "نوبت خدمات"} description={value ? `${value.branch} · ${duration}${price}` : "انتخاب زمان و پیگیری نوبت"}/>
      {!valid ? <AppointmentErrorCard code="unavailable"/> : null}
      {loading && !showPicker ? <AppointmentLoading/> : null}
      {loadError ? <AppointmentErrorCard code={loadError} retry={()=>refresh(n=>n+1)}/> : null}
      <span className="sr-only" role="status">{!mode && !notice && currentValue?.booking ? statuses[currentValue.booking.status] : ""}</span>
      {notice ? <p className="mb-3 rounded-lg bg-muted p-3" role="status">{notice}</p> : null}
      {error ? <p className="mb-3 text-destructive" role="alert">{errorText(error)}</p> : null}
      {booking && value ? <V18Panel title={statuses[booking.status]} description={formatJalali(booking.startsAt,{timeZone:value.zone,withMonthName:true,withTime:true})}>
        <p className="mb-3 text-sm text-muted-foreground">این لینک خصوصی است. برای پیگیری نوبت آن را نگه دارید.</p>
        {booking.status === "requested" ? <p className="mb-3 text-sm">نوبت هنوز تأیید نشده است.</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={copyReceipt}>کپی لینک خصوصی</button>
          {canChange && value.service.move ? <button ref={rescheduleRef} className={button} type="button" onClick={()=>enterMode("reschedule")}>تغییر زمان</button> : null}
          {canChange && value.service.cancel ? <button ref={cancelRef} className={button} type="button" onClick={()=>enterMode("cancel")}>لغو نوبت</button> : null}
        </div>
      </V18Panel> : null}
      {showForm ? <V18Panel className="mt-4" title={formTitle}>
        <form ref={formRef} tabIndex={-1} aria-label={formTitle} className="space-y-4" onSubmit={submit}>
          {showPicker ? <SlotPicker day={day} data={value} onDay={changeDay} slot={selectedSlot}
            onSlot={setSlot} loading={loading} unavailable={!!loadError}/> : <p>با تأیید، زمان برای دیگر مشتریان آزاد می‌شود.</p>}
          {!booking ? <>
            <V18Field label="نام و نام خانوادگی" htmlFor="appointment-name"><input id="appointment-name" className={control} name="name" autoComplete="name" maxLength={70} value={name} onChange={e=>setName(e.target.value)} required/></V18Field>
            <V18Field label="شمارهٔ همراه" htmlFor="appointment-phone"><input id="appointment-phone" className={control} name="phone" dir="ltr" type="tel" autoComplete="tel" maxLength={32} value={phone} onChange={e=>setPhone(e.target.value)} required/></V18Field>
            <p className="text-sm text-muted-foreground">اطلاعات تماس برای ثبت و پیگیری نوبت استفاده می‌شود. ثبت نوبت به معنی رضایت دریافت پیامک نیست.</p>
          </> : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={!action || saving || (action !== "cancel" && !selectedSlot)}>{saving ? "در حال ثبت…" : mode === "cancel" ? "تأیید لغو" : mode ? "درخواست تغییر" : "ثبت درخواست"}</button>
            {mode ? <button type="button" className={button} onClick={leaveMode}>بازگشت</button> : null}
          </div>
        </form>
      </V18Panel> : null}
  </main>;
}
