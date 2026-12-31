"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Field, V18Modal, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { AppointmentErrorCard, AppointmentLoading, AppointmentHeader, SelectedMark, SlotPicker, appointmentPost, button, choiceButton, control, selectControl, errorText, primary, useAppointments, wrapButton, type DaySlots, type Receipt } from "@/app/appointment-ui";
import { actions, statuses, type Action, type Service, type Resource, type Status, type Slot } from "@/lib/crm-appointments";
import { formatPersianNumber } from "@/lib/digits";
import { formatJalali, isoDateInTimeZone } from "@/lib/jalali";
import { crmCustomerHref } from "../crm-routes";
import { useCustomerSearch } from "../customer-search";
import { AppointmentSettings, type SettingsItem } from "./appointment-settings";

const api = "/api/crm/appointments";
type Event = {action:Action;at:string;reason:string;actor:string|null;previous:Receipt|null;current:Receipt};
type Row = { id:string;service_id:string;customer_id:string;customer:string;resource:string;version:number;
  service_label:string;status:Status;source:"public"|"staff";starts_at:string;ends_at:string;price_rial:number|null;events:Event[] };
type StaffDay = {branch:string;locationId:string;zone:string;day:string;today:string;canConfigure:boolean;truncated:boolean;
  services:Service[];resources:Resource[];agenda:Row[];followups:Pick<Row,"id"|"service_label"|"status"|"starts_at">[]};
const asDate = (date:string,zone:string) => formatJalali(date,{timeZone:zone,withTime:true});
const badge = (status:Status) => <V18Pill tone={status === "confirmed" || status === "completed" ? "positive" : status === "cancelled" ? "danger" : "neutral"}>{statuses[status]}</V18Pill>;

export function StaffAppointments({customer, legacyHeading = false}:{customer?:string;legacyHeading?:boolean}) {
  const [day,setDay] = useState("");
  const [revision,refresh] = useState(0);
  const [selection,select] = useState("");
  const [creating,setCreating] = useState(false);
  const [settings,setSettings] = useState<SettingsItem|null>(null);
  const [linkAction,setLinkAction] = useState<{kind:"publish"|"revoke"; service:Service} | null>(null);
  const [link,setLink] = useState("");
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const query = new URLSearchParams({...(day ? {day} : {}),...(customer ? {customer} : {})});
  const {value,currentValue,error:loadError,loading} = useAppointments<StaffDay>(`${api}?${query}`,revision,undefined,`agenda:${customer ?? ""}`);
  const selected = currentValue?.agenda.find(r=>r.id===selection);
  const dismiss = () => {setLinkAction(null);select("");setCreating(false);setSettings(null);setError("");};
  async function saveConfig(body:object) {
    if (!currentValue || saving) return;
    setSaving(true);setError("");setNotice("");setLink("");
    try {
      const result = await appointmentPost<{token?:string}>(`${api}/settings`,{...body,locationId:currentValue.locationId});
      if (result.token) setLink(`${location.origin}/book/${result.token}`);
      setNotice("تنظیمات ذخیره شد."); setLinkAction(null); setSettings(null); refresh(v=>v+1);
    } catch (e) {setError((e as Error).message);}
    finally {setSaving(false);}
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(link); setNotice("لینک عمومی کپی شد."); }
    catch {setNotice("لینک را از کادر زیر کپی کنید.");}
  }
  const mutationDone = () => {dismiss();refresh(v=>v+1);setNotice("نوبت به‌روز شد.");};
  return <div dir="rtl" className="v18-surface-root v18-page-content min-w-0 space-y-4">
    <AppointmentHeader heading={legacyHeading ? "h2" : "h1"} title={customer ? "نوبت‌های مشتری" : "نوبت خدمات"} description={value ? `برنامهٔ شعبهٔ ${value.branch}` : "برنامهٔ شعبه، خدمات و درخواست‌های رزرو"}
      actions={value ? <div className="flex flex-wrap gap-2">
        {customer ? <Link className={button} href={crmCustomerHref(customer)}>پروندهٔ مشتری</Link> : null}
        <button className={primary} type="button" disabled={!currentValue || !value.services.some(s=>s.active)} onClick={()=>{dismiss();setCreating(true);}}>ثبت نوبت</button>
      </div> : null}/>
    {notice ? <p role="status" className="mb-4 rounded-lg bg-muted p-3">{notice}</p> : null}
    {link ? <V18Panel title="لینک عمومی خدمت" description="لینک قبلی دیگر معتبر نیست. این نشانی را اکنون کپی کنید.">
      <V18Field label="نشانی عمومی" htmlFor="appointment-link">
        <input id="appointment-link" className={control} dir="ltr" value={link} readOnly/>
      </V18Field>
      <button className={`${button} mt-3`} onClick={copyLink} type="button">کپی لینک</button>
    </V18Panel> : null}
    {loadError ? <AppointmentErrorCard code={loadError} retry={()=>refresh(v=>v+1)}/> : null}
    {loading ? <AppointmentLoading/> : null}
    {value ? <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
      <V18Panel title={customer ? "سوابق رزرو این شعبه" : "برنامهٔ روز"} actions={customer ? null :
        <JalaliDatePicker value={day || value.day} ariaLabel="روز برنامه" touchSize clearable={false} className={control} timeZone={value.zone}
          onChange={d=>{dismiss();setDay(d);}}/>}>
        {currentValue && !currentValue.agenda.length ? <p className="text-sm text-muted-foreground">{customer ? "نوبتی برای این مشتری در این شعبه ثبت نشده است." : "در این روز نوبتی ثبت نشده است."}</p> : null}
        {currentValue?.truncated ? <p role="status">فقط ۵۰۰ نوبت نخست نمایش داده می‌شود.</p> : null}
        <ul className="divide-y divide-border">{currentValue?.agenda.map(row=><li key={row.id}>
          <button className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded px-2 py-3 text-start hover:bg-muted focus-visible:outline-ring" type="button"
            onClick={()=>{dismiss();select(row.id);}}>
            <div><b className="block text-sm">{row.customer} · {row.service_label}</b><span className="text-sm text-muted-foreground">{asDate(row.starts_at,value.zone)} · {row.resource}</span></div>
            {badge(row.status)}
          </button>
        </li>)}</ul>
      </V18Panel>
      {!customer ? <V18Panel title="درخواست‌ها و نوبت‌های پیش رو" description="درخواست‌های در انتظار تأیید در اولویت‌اند.">
        {!value.followups.length ? <p className="text-sm text-muted-foreground">درخواست یا نوبت فعالی نیست.</p> : null}
        <ul className="divide-y divide-border">{value.followups.map(row=><li key={row.id}><button className="flex min-h-11 w-full items-center justify-between gap-2 rounded px-2 py-2 text-start hover:bg-muted focus-visible:outline-ring" type="button"
          onClick={()=>{dismiss();setDay(isoDateInTimeZone(row.starts_at,value.zone) ?? value.day);select(row.id);}}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{row.service_label}<small className="block text-muted-foreground">{asDate(row.starts_at,value.zone)}</small></span>{badge(row.status)}
        </button></li>)}</ul>
      </V18Panel> : null}
      {currentValue?.canConfigure && !customer ? <V18Panel className="xl:col-span-2" title="خدمات و ارائه‌دهندگان" description="ابتدا ارائه‌دهنده و ساعات کاری را تعریف کنید، سپس خدمت و لینک رزرو را بسازید."
        actions={<div className="flex flex-wrap gap-2"><button className={button} type="button" onClick={()=>{dismiss();setSettings({kind:"resource"});}}>ارائه‌دهندهٔ جدید</button>
          <button className={button} type="button" onClick={()=>{dismiss();setSettings({kind:"service"});}}>خدمت جدید</button></div>}>
        {error && !settings && !linkAction ? <p role="alert" className="text-destructive">{errorText(error)}</p> : null}
        <div className="grid gap-4 md:grid-cols-2">
          <section><h3 className="font-medium">خدمات</h3>
            {value.services.map(s=><div key={s.id} className="flex flex-wrap gap-2 border-b border-border py-2">
              <button className={wrapButton} type="button" onClick={()=>{dismiss();setSettings({kind:"service",value:s});}}>{s.label} {s.active ? "" : "(غیرفعال)"}</button>
              <button className={button} type="button" disabled={!s.active || saving} onClick={()=>{
                dismiss();
                if (s.published) setLinkAction({kind:"publish",service:s});
                else void saveConfig({kind:"publish",id:s.id,revision:s.revision});
              }}>{s.published ? "تعویض لینک" : "ساخت لینک"}</button>
              {s.published ? <button className={button} type="button" disabled={saving} onClick={()=>{dismiss();setLinkAction({kind:"revoke",service:s});}}>ابطال لینک</button> : null}
            </div>)}
          </section>
          <section><h3 className="font-medium">ارائه‌دهندگان</h3>
            <div className="mt-2 flex flex-wrap gap-2">{value.resources.map(r=><button key={r.id} className={wrapButton} type="button" onClick={()=>{dismiss();setSettings({kind:"resource",value:r});}}>{r.label} {r.active ? "" : "(غیرفعال)"}</button>)}</div>
          </section>
        </div>
      </V18Panel> : null}
    </div> : null}
    {currentValue?.canConfigure && linkAction ? <V18Modal open size="sm"
      title={linkAction.kind === "publish" ? "تعویض لینک رزرو" : "ابطال لینک رزرو"}
      description={linkAction.service.label}
      onClose={()=>{if (!saving) dismiss();}}
      footer={<>
        <button type="button" className={button} disabled={saving} onClick={dismiss}>بازگشت</button>
        <button type="button" className={`${button} is-danger`} disabled={saving} onClick={()=>void saveConfig({
          kind:linkAction.kind, id:linkAction.service.id, revision:linkAction.service.revision,
        })}>{saving ? "در حال ثبت…" : linkAction.kind === "publish" ? "تأیید تعویض لینک" : "تأیید ابطال لینک"}</button>
      </>}>
      <p>لینک قبلی دیگر کار نخواهد کرد و مشتریان با آن نمی‌توانند نوبت‌های قبلی را تغییر دهند یا لغو کنند.</p>
      {error ? <p role="alert" className="text-destructive">{errorText(error)}</p> : null}
    </V18Modal> : null}
    {currentValue && settings ? <V18SlideOver open title="تنظیمات نوبت" description={settings.kind === "service" ? "خدمت قابل رزرو" : "ارائه‌دهنده و ظرفیت"} onClose={dismiss}>
      {error ? <p role="alert" className="text-destructive">{errorText(error)}</p> : null}
      <AppointmentSettings key={`${settings.kind}:${settings.value?.id ?? "new"}`} item={settings} zone={currentValue.zone} resources={currentValue.resources} save={saveConfig} saving={saving}/>
    </V18SlideOver> : null}
    {currentValue && (selected || creating) ? <BookingDrawer key={selected?.id ?? "new"} value={currentValue} selected={selected} customer={customer} close={dismiss} done={mutationDone}/> : null}
  </div>;
}

function BookingDrawer({value,selected,customer,close,done}: {value:StaffDay;selected?:Row;customer?:string;close:()=>void;done:()=>void}) {
  const [action,setAction] = useState<Action|null>(selected ? null : "book");
  const [serviceId,setService] = useState(selected?.service_id ?? "");
  const [day,setDay] = useState(value.day < value.today ? value.today : value.day);
  const [slot,setSlot] = useState<Slot|null>(null);
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const [reload,setReload] = useState(0);
  const [search,setSearch] = useState("");
  const [contact,chooseContact] = useState<{id:string;name:string}|null>(null);
  const {matches,searching} = useCustomerSearch(search);
  const attempt = useRef<{key:string;id:string}|null>(null);
  const selecting = action === "reschedule" || action === "book";
  const params = new URLSearchParams({serviceId,day,locationId:value.locationId,...(selected ? {id:selected.id} : {})});
  const slots = useAppointments<DaySlots>(selecting && serviceId ? `${api}?${params}` : null,reload,undefined,
    `slots:${value.locationId}:${serviceId}:${selected?.id ?? ""}`);
  const future = !!selected && Date.parse(selected.starts_at) > Date.now();
  const available: Action[] = selected?.status === "requested" && future ? ["confirm","reschedule","cancel"] :
    selected?.status === "confirmed" ? future ? ["reschedule","cancel"] : ["complete","no_show"] : [];
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || saving || (selecting && (!slot || !slots.currentValue))) return;
    const form = new FormData(event.currentTarget);
    const body = {locationId:value.locationId,action,serviceId,id:selected?.id,version:selected?.version,startsAt:slot?.startsAt,
      resourceId:slot?.resourceId,customerId:!selected ? customer ?? contact?.id : undefined,
      name:form.get("name") ?? undefined,phone:form.get("phone") ?? undefined,reason:form.get("reason") || undefined};
    const key = JSON.stringify(body);
    if (attempt.current?.key !== key) attempt.current = {key,id:crypto.randomUUID()};
    setSaving(true);setError("");
    try {await appointmentPost(api,{...body,requestId:attempt.current.id});done();}
    catch (e) {
      const code = (e as Error).message;
      if (code === "slot_unavailable") {setSlot(null);setReload(v=>v+1);}
      setError(code);
    } finally {setSaving(false);}
  }
  return <V18SlideOver open onClose={close} title={selected?.service_label ?? "ثبت نوبت"} description={selected ? asDate(selected.starts_at,value.zone) : `شعبهٔ ${value.branch}`}>
    <div className="space-y-4">
      {selected ? <>
        <div className="flex flex-wrap items-center gap-2">{badge(selected.status)} <Link className={button} href={crmCustomerHref(selected.customer_id)}>{selected.customer} · پروندهٔ مشتری</Link></div>
        <p className="text-sm">{selected.resource} · {selected.source === "public" ? "رزرو عمومی" : "ثبت همکار"}{selected.price_rial !== null ? ` · ${formatPersianNumber(selected.price_rial)} ریال` : ""}</p>
        <div role="group" aria-label="اقدام‌های نوبت" className="flex flex-wrap gap-2">{available.map(a=><button className={choiceButton} aria-pressed={action===a} type="button" key={a}
          onClick={()=>{setAction(a);setSlot(null);setError("");}}>{action === a ? <SelectedMark/> : null}{actions[a]}</button>)}</div>
      </> : null}
      {action ? <form className="space-y-3" onSubmit={submit}>
        {!selected ? <V18Field label="خدمت" htmlFor="appointment-service"><select id="appointment-service" className={selectControl} value={serviceId} required onChange={e=>{setService(e.target.value);setSlot(null);}}>
          <option value="">خدمت را انتخاب کنید</option>{value.services.filter(s=>s.active).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></V18Field> : null}
        {selecting && serviceId ? <SlotPicker day={day} data={slots.value} onDay={d=>{setDay(d);setSlot(null);}} slot={slot} onSlot={setSlot} loading={slots.loading} unavailable={!!slots.error}/> : null}
        {slots.error ? <AppointmentErrorCard code={slots.error} retry={()=>setReload(n=>n+1)}/> : null}
        {!selected && !customer ? <>
          <V18Field label="جست‌وجوی پروندهٔ مشتری" htmlFor="appointment-search"><input id="appointment-search" className={control} value={search} onChange={e=>{setSearch(e.target.value);chooseContact(null);}}/></V18Field>
          {searching ? <AppointmentLoading/> : null}
          {contact ? <p role="status">مشتری: {contact.name}</p> : <ul className="space-y-1">{matches.slice(0,8).map(m=><li key={m.id}>
            <button className={button} type="button" onClick={()=>chooseContact(m)}>{m.name}</button></li>)}</ul>}
          {!contact ? <>
            <V18Field label="نام مشتری جدید" htmlFor="appointment-name"><input id="appointment-name" className={control} name="name" maxLength={70} required/></V18Field>
            <V18Field label="شمارهٔ همراه" htmlFor="appointment-phone"><input id="appointment-phone" className={control} name="phone" dir="ltr" type="tel" maxLength={32} required/></V18Field>
          </> : null}
        </> : null}
        {selected ? <V18Field label="دلیل اقدام" htmlFor="appointment-reason"><input id="appointment-reason" className={control} name="reason" maxLength={250} required/></V18Field> : null}
        {error ? <p role="alert" className="text-destructive">{errorText(error)}</p> : null}
        <button className={primary} type="submit" disabled={saving || (selecting && (!slot || !slots.currentValue))}>{saving ? "در حال ثبت…" : actions[action]}</button>
      </form> : null}
      {selected ? <V18Panel title="تاریخچهٔ نوبت"><ol className="space-y-2">
        {selected.events.map(event=><li key={`${event.at}:${event.action}`} className="border-b border-border pb-2 text-sm">
          <strong>{actions[event.action]}</strong> · {asDate(event.at,value.zone)} · {event.actor ?? "درخواست عمومی"}
          <p className="text-muted-foreground">{event.reason}</p>
          <p>{event.previous ? `${statuses[event.previous.status]} (${asDate(event.previous.startsAt,value.zone)}) ← ` : ""}{statuses[event.current.status]} ({asDate(event.current.startsAt,value.zone)})</p>
        </li>)}
      </ol></V18Panel> : null}
    </div>
  </V18SlideOver>;
}
