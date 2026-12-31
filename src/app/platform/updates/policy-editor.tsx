"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18Panel,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { api, fmtDate } from "../ui";
import { PlatformStepUpPanel, useStepUp } from "../_components/platform-step-up";
import { isRecentAuthRequired, updatesErrorMessage } from "./errors";

/** What the editor needs to know about the device whose policy is opened. */
export interface PolicyDevice {
  siteDeviceId: string;
  businessId: string;
  locationId: string;
  businessName: string;
  locationName: string;
  deviceName: string;
}
export interface PolicyRelease { id: string; version: string; channel: string; status: string; rolloutState: string }

type Scope = "platform" | "business" | "location" | "device";
type Tri = "inherit" | "true" | "false";
interface Layer { scope: Scope; patch: Record<string, unknown>; version: number; reason: string | null; updatedAt: string | null; locationId?: string | null; siteDeviceId?: string | null }
interface AuditEntry {
  id: string;
  at: string;
  adminId: string | null;
  adminName: string | null;
  entityId: string | null;
  reason: string | null;
  target: Record<string, unknown> | null;
  version: number | null;
  set: Record<string, unknown>;
  clear: string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}
interface Overview { platform: Layer; layers: Layer[]; history?: AuditEntry[]; error?: string }
interface Effective {
  policy: Record<string, unknown>;
  sources: Record<string, "default" | Scope>;
  policyVersion: number;
  channel: string;
  targetVersion: string | null;
  withheldReason: string | null;
  error?: string;
}

const SCOPE_LABEL: Record<Scope | "default", string> = {
  default: "پیش‌فرض سکو", platform: "پیش‌فرض سکو (قابل‌تنظیم)", business: "کسب‌وکار", location: "شعبه", device: "دستگاه",
};
const KEY_LABEL: Record<string, string> = {
  automaticChecks: "بررسی خودکار", backgroundDownload: "دانلود پس‌زمینه", automaticInstall: "نصب خودکار",
  channel: "کانال", targetReleaseId: "انتشار هدف (کاناری)", hold: "توقف اضطراری", maintenance: "پنجرهٔ نگه‌داری",
  deferUntil: "به‌تعویق تا", deadlineAt: "مهلت نهایی", allowCriticalOverride: "رد کردن پنجره پس از مهلت",
  meteredNetworkDownload: "دانلود روی شبکهٔ محدود", minimumBatteryPercent: "حداقل شارژ باتری",
};
const WITHHELD: Record<string, string> = {
  hold: "توقف اضطراری فعال است؛ هدفی ارسال نمی‌شود.",
  pinned_release_unavailable: "انتشار انتخاب‌شده منتشر نشده یا در این کانال نیست؛ جایگزینی انجام نمی‌شود.",
  no_eligible_release: "انتشار مجازی برای این دستگاه وجود ندارد.",
};
const DAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
const EFFECTIVE_SKELETON_ROWS = 6;

function triFrom(value: unknown): Tri { return value === true ? "true" : value === false ? "false" : "inherit"; }
function fmt(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (value === true) return "بله";
  if (value === false) return "خیر";
  if (value === "safe_window") return "در پنجرهٔ ایمن";
  if (value === "off") return "خاموش";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return toPersianDigits(new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium" }).format(new Date(value)));
  }
  if (typeof value === "object") {
    const window = value as { daysOfWeek: number[]; start: string; end: string; timezone: string };
    return `${toPersianDigits(`${window.start}–${window.end}`)} (${window.timezone}) · ${window.daysOfWeek.length === 7 ? "همهٔ روزها" : window.daysOfWeek.map((day) => DAYS[day]).join("، ")}`;
  }
  return toPersianDigits(String(value));
}
/** A Jalali-picked date is an ISO calendar date; policy instants are read at Tehran midnight. */
function isoToDay(value: unknown): string { return typeof value === "string" ? new Date(Date.parse(value) + 3.5 * 3_600_000).toISOString().slice(0, 10) : ""; }
function dayToIso(day: string): string { return new Date(Date.parse(`${day}T00:00:00Z`) - 3.5 * 3_600_000).toISOString(); }
function changedKeys(entry: AuditEntry): string[] {
  const keys = new Set<string>([...Object.keys(entry.set), ...entry.clear]);
  return [...keys];
}
function scopeLabel(entry: AuditEntry): string {
  const scope = typeof entry.target?.scope === "string" ? entry.target.scope : null;
  if (scope && scope in SCOPE_LABEL) return SCOPE_LABEL[scope as Scope];
  return "سیاست";
}

export function PolicyEditor({ device, releases, canManage, open, onOpenChange, onSaved }: {
  device: PolicyDevice | null;
  releases: PolicyRelease[];
  canManage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [effective, setEffective] = useState<Effective | null>(null);
  const [scope, setScope] = useState<Scope>("business");
  const [form, setForm] = useState<Record<string, string>>({});
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const stepUp = useStepUp();

  const load = useCallback(async () => {
    if (!device) return;
    setLoading(true);
    const [layers, preview] = await Promise.all([
      api<Overview>(`/api/platform/updates/policy?businessId=${device.businessId}`),
      api<Effective>(`/api/platform/updates/policy/effective?siteDeviceId=${device.siteDeviceId}`),
    ]);
    setLoading(false);
    if (layers.ok) setOverview(layers.data);
    else setError(updatesErrorMessage(layers.data.error, "دریافت سیاست‌ها ممکن نشد."));
    if (preview.ok) setEffective(preview.data);
    else setError(updatesErrorMessage(preview.data.error, "پیش‌نمایش سیاست مؤثر ممکن نشد."));
  }, [device]);
  useEffect(() => {
    if (open) {
      setError("");
      setNotice("");
      void load();
    }
  }, [open, load]);

  const layer = useMemo<Layer | null>(() => {
    if (!overview || !device) return null;
    if (scope === "platform") return overview.platform;
    return overview.layers.find((item) => item.scope === scope
      && (scope === "business" || (scope === "location" ? item.locationId === device.locationId : item.siteDeviceId === device.siteDeviceId))) ?? null;
  }, [overview, device, scope]);

  // Re-seed the form whenever the edited layer changes.
  useEffect(() => {
    const patch = layer?.patch ?? {};
    const window = patch.maintenance as { daysOfWeek: number[]; start: string; end: string } | undefined;
    setDays(window?.daysOfWeek ?? [0, 1, 2, 3, 4, 5, 6]);
    setForm({
      automaticChecks: triFrom(patch.automaticChecks), backgroundDownload: triFrom(patch.backgroundDownload),
      hold: triFrom(patch.hold), allowCriticalOverride: triFrom(patch.allowCriticalOverride),
      automaticInstall: typeof patch.automaticInstall === "string" ? patch.automaticInstall : "inherit",
      channel: "channel" in patch ? String(patch.channel ?? "device") : "inherit",
      targetReleaseId: "targetReleaseId" in patch ? String(patch.targetReleaseId ?? "none") : "inherit",
      deferUntil: "deferUntil" in patch ? isoToDay(patch.deferUntil) : "", deadlineAt: "deadlineAt" in patch ? isoToDay(patch.deadlineAt) : "",
      maintenance: window ? "set" : "inherit", start: window?.start ?? "02:00", end: window?.end ?? "05:00",
    });
    setReason("");
  }, [layer]);

  const set = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));

  async function save() {
    if (!device) return;
    const setPatch: Record<string, unknown> = {};
    const clear: string[] = [];
    const apply = (key: string, value: unknown, inherit: boolean) => { if (inherit) clear.push(key); else setPatch[key] = value; };
    for (const key of ["automaticChecks", "backgroundDownload", "hold", "allowCriticalOverride"]) apply(key, form[key] === "true", form[key] === "inherit");
    apply("automaticInstall", form.automaticInstall, form.automaticInstall === "inherit");
    apply("channel", form.channel === "device" ? null : form.channel, form.channel === "inherit");
    apply("targetReleaseId", form.targetReleaseId === "none" ? null : form.targetReleaseId, form.targetReleaseId === "inherit");
    apply("deferUntil", form.deferUntil ? dayToIso(form.deferUntil) : null, !form.deferUntil);
    apply("deadlineAt", form.deadlineAt ? dayToIso(form.deadlineAt) : null, !form.deadlineAt);
    apply("maintenance", { timezone: "Asia/Tehran", daysOfWeek: days, start: form.start, end: form.end }, form.maintenance === "inherit");

    const risky = setPatch.automaticInstall === "safe_window" || setPatch.hold === true;
    const where = scope === "platform" ? "همهٔ کسب‌وکارها" : scope === "business" ? device.businessName : scope === "location" ? `${device.businessName} / ${device.locationName}` : `${device.deviceName}`;
    if (risky && !window.confirm(`این تغییر برای «${where}» اعمال می‌شود${setPatch.automaticInstall === "safe_window" ? " و نصب بدون دخالت کاربر را در پنجرهٔ ایمن مجاز می‌کند" : " و ارسال هر انتشار جدید را متوقف می‌کند"}. ادامه می‌دهید؟`)) return;
    setBusy(true); setError(""); setNotice("");
    const target = { scope, businessId: device.businessId, locationId: device.locationId, siteDeviceId: device.siteDeviceId };
    const response = await api<{ layer?: Layer; error?: string }>("/api/platform/updates/policy", {
      method: "PUT",
      body: JSON.stringify({ target, set: setPatch, clear, reason, expectedVersion: layer?.version ?? 0 }),
    });
    setBusy(false);
    if (!response.ok) {
      if (isRecentAuthRequired(response.status, response.data)) {
        stepUp.request(() => save());
        return;
      }
      setError(updatesErrorMessage(response.data.error, "ذخیرهٔ سیاست انجام نشد؛ دلیل و مقادیر را بررسی کنید."));
      if (response.status === 409) await load();
      return;
    }
    setNotice(`سیاست ${SCOPE_LABEL[scope]} ذخیره شد و در تاریخچهٔ حسابرسی ثبت گردید.`);
    await load();
    onSaved();
  }

  if (!device) return null;
  const inheritOption = <option value="inherit">ارث‌بری از سطح بالاتر</option>;
  const tri = (key: string) => (
    <select className="v18-select" disabled={!canManage} value={form[key] ?? "inherit"} onChange={(event) => set(key, event.target.value)}>
      {inheritOption}<option value="true">بله</option><option value="false">خیر</option>
    </select>
  );
  const history = overview?.history ?? [];

  return (
    <V18SlideOver
      open={open}
      onClose={() => onOpenChange(false)}
      eyebrow={`${device.businessName} · ${device.locationName}`}
      title={`سیاست به‌روزرسانی ${device.deviceName}`}
      description="ترتیب اولویت: سکو، کسب‌وکار، شعبه، دستگاه؛ مقدار صریح‌تر برنده است. تغییر حساس پس از تأیید مجدد هویت دوباره اجرا می‌شود."
      width="lg"
    >
      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      {error ? <V18Alert tone="danger" title={error} /> : null}
      {notice ? <V18Alert tone="positive" title={notice} /> : null}

      <V18Panel
        title="سیاست مؤثر برای این دستگاه"
        description={effective ? `نسخهٔ ${toPersianDigits(String(effective.policyVersion))}` : "در حال محاسبهٔ لایه‌های مؤثر…"}
      >
        {effective ? (
          <>
            <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
              {Object.keys(KEY_LABEL).map((key) => (
                <div key={key} className="flex items-center justify-between gap-3 border-b py-1.5">
                  <dt className="platform-muted">{KEY_LABEL[key]}</dt>
                  <dd className="text-end font-medium">
                    {key === "targetReleaseId" && effective.policy[key]
                      ? (releases.find((release) => release.id === effective.policy[key])?.version ?? "ناشناخته")
                      : fmt(effective.policy[key])}
                    <span className="ms-2 inline-block align-middle">
                      <V18Pill tone={effective.sources[key] === "default" ? "neutral" : "info"}>
                        {effective.sources[key] === "default" ? "پیش‌فرض" : SCOPE_LABEL[effective.sources[key]]}
                      </V18Pill>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="platform-muted mt-3 text-xs">
              هدف ارسالی: <b dir="ltr">{effective.targetVersion ?? "—"}</b>
              {effective.withheldReason ? ` — ${WITHHELD[effective.withheldReason] ?? effective.withheldReason}` : ""}
            </p>
          </>
        ) : loading ? (
          <div className="space-y-2" aria-hidden="true">
            {Array.from({ length: EFFECTIVE_SKELETON_ROWS }, (_, index) => (
              <V18Skeleton key={index} style={{ height: 30, width: "100%" }} />
            ))}
          </div>
        ) : (
          <p className="platform-muted text-xs">پیش‌نمایش سیاست مؤثر در دسترس نیست.</p>
        )}
      </V18Panel>

      {canManage ? (
        <V18Panel
          title="ویرایش سیاست"
          description="فقط کلیدهایی که صریحاً تنظیم کنید در این سطح ذخیره می‌شوند؛ بقیه از سطح بالاتر ارث می‌رسند."
        >
          <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="سطح سیاست">
            {(["platform", "business", "location", "device"] as Scope[]).map((item) => (
              <V18Button
                key={item}
                role="tab"
                aria-selected={scope === item}
                size="sm"
                variant={scope === item ? "primary" : "ghost"}
                className="platform-touch"
                onClick={() => { setScope(item); setError(""); setNotice(""); }}
              >
                {SCOPE_LABEL[item]}
              </V18Button>
            ))}
          </div>
          {scope === "platform" ? (
            <V18Alert tone="warn" title="این سطح برای همهٔ کسب‌وکارها اعمال می‌شود">
              تغییر پیش‌فرض سکو روی هر کسب‌وکاری که مقدار صریح ندارد اثر می‌گذارد.
            </V18Alert>
          ) : null}
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            <V18Field label="بررسی خودکار">{tri("automaticChecks")}</V18Field>
            <V18Field label="دانلود پس‌زمینه">{tri("backgroundDownload")}</V18Field>
            <V18Field label="نصب خودکار" hint="پیش‌فرض خاموش است. نصب فقط در پنجرهٔ ایمن و پس از همهٔ بررسی‌های داده انجام می‌شود.">
              <select className="v18-select" disabled={!canManage} value={form.automaticInstall ?? "inherit"} onChange={(event) => set("automaticInstall", event.target.value)}>
                {inheritOption}<option value="off">خاموش</option><option value="safe_window">در پنجرهٔ ایمن</option>
              </select>
            </V18Field>
            <V18Field label="کانال">
              <select className="v18-select" disabled={!canManage} value={form.channel ?? "inherit"} onChange={(event) => set("channel", event.target.value)}>
                {inheritOption}<option value="device">طبق گزارش خود دستگاه</option><option value="stable">پایدار</option><option value="beta">آزمایشی</option><option value="internal">داخلی</option>
              </select>
            </V18Field>
            <V18Field label="انتشار هدف (کاناری)" hint="فقط انتشارهای منتشرشده؛ جایگزینی خودکار انجام نمی‌شود.">
              <select className="v18-select" disabled={!canManage} value={form.targetReleaseId ?? "inherit"} onChange={(event) => set("targetReleaseId", event.target.value)}>
                {inheritOption}<option value="none">بدون انتخاب (طبق انتشار تدریجی)</option>
                {releases.filter((release) => release.status === "published").map((release) => (
                  <option key={release.id} value={release.id}>{release.version} · {release.channel} · {release.rolloutState}</option>
                ))}
              </select>
            </V18Field>
            <V18Field label="توقف اضطراری" hint="هیچ هدف و نصبی برای این سطح ارسال نمی‌شود.">{tri("hold")}</V18Field>
            <V18Field label="به‌تعویق تا">
              <JalaliDatePicker className="v18-input" value={form.deferUntil ?? ""} onChange={(iso) => set("deferUntil", iso)} ariaLabel="به‌تعویق تا" />
            </V18Field>
            <V18Field label="مهلت نهایی">
              <JalaliDatePicker className="v18-input" value={form.deadlineAt ?? ""} onChange={(iso) => set("deadlineAt", iso)} ariaLabel="مهلت نهایی" />
            </V18Field>
            <V18Field label="رد کردن پنجره پس از مهلت" hint="هرگز بررسی‌های ایمنی (شیفت، سفارش باز، پشتیبان) را دور نمی‌زند.">{tri("allowCriticalOverride")}</V18Field>
            <V18Field label="پنجرهٔ نگه‌داری (Asia/Tehran)">
              <select className="v18-select" disabled={!canManage} value={form.maintenance ?? "inherit"} onChange={(event) => set("maintenance", event.target.value)}>
                {inheritOption}<option value="set">تعریف پنجرهٔ مخصوص این سطح</option>
              </select>
            </V18Field>
          </div>
          {form.maintenance === "set" ? (
            <div className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <V18Field label="از ساعت">
                <input className="v18-input" dir="ltr" type="time" value={form.start ?? "02:00"} onChange={(event) => set("start", event.target.value)} />
              </V18Field>
              <V18Field label="تا ساعت">
                <input className="v18-input" dir="ltr" type="time" value={form.end ?? "05:00"} onChange={(event) => set("end", event.target.value)} />
              </V18Field>
              <fieldset className="sm:col-span-2">
                <legend className="mb-1 text-sm font-medium">روزها</legend>
                <div className="flex flex-wrap gap-2">
                  {DAYS.map((name, day) => (
                    <label key={name} className="inline-flex items-center gap-1 text-xs">
                      <input type="checkbox" checked={days.includes(day)} onChange={(event) => setDays((current) => event.target.checked ? [...current, day] : current.filter((item) => item !== day))} />{name}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          ) : null}
          <div className="mt-3 space-y-3">
            <V18Field label="دلیل تغییر (ثبت در سابقهٔ حسابرسی)" hint="حداقل ۳ و حداکثر ۵۰۰ نویسه." htmlFor="policy-change-reason">
              <input id="policy-change-reason" className="v18-input" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
            </V18Field>
            <div className="flex flex-wrap items-center gap-3">
              <V18Button
                variant="primary"
                className="platform-touch"
                busy={busy}
                busyLabel="در حال ذخیره…"
                disabled={busy || reason.trim().length < 3 || (form.maintenance === "set" && days.length === 0)}
                onClick={() => void save()}
              >
                ذخیرهٔ سیاست این سطح
              </V18Button>
              {layer?.updatedAt
                ? <span className="platform-muted text-xs">آخرین تغییر: {fmtDate(layer.updatedAt)}{layer.reason ? ` — ${layer.reason}` : ""}</span>
                : <span className="platform-muted text-xs">این سطح هنوز مقدار صریحی ندارد.</span>}
            </div>
          </div>
        </V18Panel>
      ) : (
        <V18Panel title="ویرایش سیاست">
          <V18Alert tone="info" title="فقط مدیر ارشد سکو می‌تواند سیاست به‌روزرسانی را تغییر دهد." />
        </V18Panel>
      )}

      <V18Panel
        title="تاریخچهٔ تغییرات سیاست"
        description="آخرین نوشته‌های این کسب‌وکار و پیش‌فرض سکو، همراه با دلیل، نسخه و کلیدهای تغییرکرده."
      >
        {history.length === 0 ? (
          <div className="platform-box">
            <p className="text-sm font-medium">هنوز تغییر سیاستی ثبت نشده است.</p>
            <p className="platform-muted mt-1 text-xs">هر ذخیرهٔ سیاست با نسخه، دلیل و مدیر در حسابرسی سکو ثبت می‌شود.</p>
          </div>
        ) : (
          <ol className="space-y-2">
            {history.map((entry) => (
              <li key={entry.id} className="platform-box">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{scopeLabel(entry)} · نسخهٔ {toPersianDigits(String(entry.version ?? "—"))}</span>
                  <V18Pill tone="neutral">{fmtDate(entry.at)}</V18Pill>
                </div>
                <p className="mt-1 text-xs">دلیل: {entry.reason ?? "—"} · مدیر: {entry.adminName ?? "—"}</p>
                <p className="platform-muted mt-1 text-xs">
                  کلیدهای تغییرکرده: {changedKeys(entry).length > 0 ? changedKeys(entry).map((key) => KEY_LABEL[key] ?? key).join("، ") : "—"}
                </p>
              </li>
            ))}
          </ol>
        )}
      </V18Panel>
    </V18SlideOver>
  );
}
