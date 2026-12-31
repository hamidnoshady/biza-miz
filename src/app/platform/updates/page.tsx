"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCwIcon, SearchIcon, ServerCogIcon } from "lucide-react";
import { toPersianDigits } from "@/lib/digits";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18Kpi,
  V18Modal,
  V18Panel,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { api, useCan } from "../ui";
import { PlatformStepUpPanel, useStepUp } from "../_components/platform-step-up";
import { PolicyEditor } from "./policy-editor";
import { isRecentAuthRequired, updatesErrorMessage } from "./errors";

type Compliance =
  | "up_to_date" | "update_available" | "ahead_of_target" | "version_mismatch"
  | "unknown" | "stale" | "offline" | "error" | "unsupported" | "incompatible";
type Channel = "stable" | "beta" | "internal";
type Tone = "neutral" | "positive" | "warn" | "danger" | "info";

interface Release {
  id: string;
  schemaVersion?: 1 | 2;
  appId?: string | null;
  signatureAlgorithm?: "ed25519" | "rsa-sha256" | null;
  signingKeyId?: string | null;
  releaseSequence?: number | null;
  platform?: string | null;
  architecture?: string | null;
  expiresAt?: string | null;
  version: string;
  buildCommit: string;
  buildId: string;
  channel: Channel;
  status: "draft" | "published" | "paused" | "withdrawn";
  rolloutState: "internal" | "pilot" | "percentage" | "full" | "paused";
  rolloutPercentage: number;
  releasedAt: string;
  minimumSupportedVersion: string | null;
  mandatory: boolean;
  manifestSignature: string;
  installer: { url: string; sha256: string; size: number; signatureRequired: boolean; expectedPublisher: string | null; expectedPublisherThumbprint: string | null };
  database: { migrationVersion: number | null; minimumSchemaVersion: number | null; maximumSchemaVersion: number | null; backupRequired: boolean };
  releaseNotes: string[];
  recovery: { knownGoodVersion: string | null; notes: string | null };
}

interface Device {
  siteDeviceId: string;
  publicId: string;
  businessId: string;
  businessName: string;
  locationId: string;
  locationName: string;
  deviceName: string;
  deviceStatus: string;
  revoked: boolean;
  installedVersion: string | null;
  buildCommit: string | null;
  buildId: string | null;
  schemaVersion: number | null;
  electronVersion: string | null;
  platform: string | null;
  channel: Channel;
  targetRelease: Release | null;
  compliance: Compliance;
  connectivity: "online" | "delayed" | "stale" | "offline";
  lastSeenAt: string | null;
  lastReportAt: string | null;
  clientCheckedAt: string | null;
  lastSuccessfulPushAt: string | null;
  lastSuccessfulPullAt: string | null;
  updateState: string | null;
  updateTargetVersion: string | null;
  error: { code: string; message: string | null } | null;
  updateCommands: Array<{
    id: string; sequence: number; command: "recheck" | "download_now"; status: "queued" | "delivered" | "acknowledged" | "executed" | "verified" | "failed" | "expired";
    reason: string; requestedAt: string; expiresAt: string;
  }>;
  updateEvents: Array<{
    state: string;
    installedVersion: string | null;
    targetVersion: string | null;
    errorCode: string | null;
    clientOccurredAt: string | null;
    reportedAt: string;
  }>;
  policy: {
    effectiveVersion: number;
    deliveredVersion: number | null;
    acknowledgedVersion: number | null;
    acknowledgedAt: string | null;
    delivery: "acknowledged" | "delivered" | "requested" | "default";
    automaticInstall: "off" | "safe_window";
    hold: boolean;
    pinnedReleaseId: string | null;
  };
}

const POLICY_DELIVERY_LABEL = {
  default: "پیش‌فرض (سیاستی ثبت نشده)", requested: "درخواست‌شده؛ هنوز تحویل نشده", delivered: "تحویل داده شد؛ تأیید دستگاه نرسیده", acknowledged: "اعمال و تأیید شد",
} as const;

interface FleetResponse {
  devices: Device[];
  releases: Release[];
  summary: { installations: number; upToDate: number; updateAvailable: number; offline: number; problems: number };
  error?: string;
}

const STATUS: Record<Compliance, { label: string; tone: Tone }> = {
  up_to_date: { label: "به‌روز", tone: "positive" },
  update_available: { label: "به‌روزرسانی موجود", tone: "warn" },
  ahead_of_target: { label: "جلوتر از هدف", tone: "info" },
  version_mismatch: { label: "نسخه نامعتبر", tone: "danger" },
  unknown: { label: "نامشخص", tone: "neutral" },
  stale: { label: "گزارش قدیمی", tone: "warn" },
  offline: { label: "آفلاین", tone: "neutral" },
  error: { label: "خطا", tone: "danger" },
  unsupported: { label: "پشتیبانی‌نشده", tone: "danger" },
  incompatible: { label: "ناسازگار", tone: "danger" },
};
const CHANNEL_LABEL: Record<Channel, string> = { stable: "پایدار", beta: "آزمایشی", internal: "داخلی" };
const CONNECTIVITY_LABEL = { online: "آنلاین", delayed: "با تأخیر", stale: "قدیمی", offline: "آفلاین" };
const COMMAND_STATUS_LABEL: Record<string, string> = {
  queued: "در صف", delivered: "تحویل‌شده", acknowledged: "تأیید دریافت", executed: "اجراشده",
  verified: "اعتبارسنجی‌شده", failed: "ناموفق", expired: "منقضی",
};
const UPDATE_STATE_LABEL: Record<string, string> = {
  checking: "بررسی", no_update: "بدون به‌روزرسانی", update_available: "انتشار موجود",
  downloading: "در حال دانلود", paused: "دانلود متوقف", verifying: "در حال اعتبارسنجی",
  ready_to_install: "آماده نصب", backup_in_progress: "پشتیبان‌گیری", installing: "در حال نصب",
  restarting: "راه‌اندازی دوباره", success: "موفق", failed: "ناموفق", recovery_required: "نیازمند بازیابی",
};
const DETAIL_SKELETON_ROWS = 8;

function fmtDate(value: string | null): string {
  if (!value) return "—";
  try {
    return toPersianDigits(new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)));
  } catch { return "—"; }
}

function bytes(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${toPersianDigits((value / 1024 / 1024).toFixed(1))} مگابایت`;
}

function StatusBadge({ status }: { status: Compliance }) {
  const meta = STATUS[status];
  return <V18Pill tone={meta.tone}>{meta.label}</V18Pill>;
}

function ReleaseSummary({ release, onAction, busy }: { release: Release; onAction: (release: Release, action: "pilot" | "percentage" | "full" | "pause" | "withdraw") => void; busy: boolean }) {
  return (
    <div className="platform-box">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="platform-muted text-xs">کانال {CHANNEL_LABEL[release.channel]}</p>
          <p className="mt-1 font-bold" dir="ltr">{release.version}</p>
        </div>
        <V18Pill tone={release.status === "published" ? "positive" : release.status === "withdrawn" ? "danger" : "neutral"}>
          {release.status === "published" ? `انتشار ${toPersianDigits(String(release.rolloutPercentage))}٪` : release.status === "draft" ? "پیش‌نویس" : release.status === "paused" ? "متوقف" : "پس‌گرفته"}
        </V18Pill>
      </div>
      <div className="platform-muted mt-3 space-y-1 text-xs">
        <p>ساخت: <code dir="ltr">{release.buildCommit.slice(0, 12)}</code></p>
        <p>انتشار: {fmtDate(release.releasedAt)}</p>
        <p>نصب‌کننده: {bytes(release.installer.size)}</p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {release.rolloutState !== "pilot" ? <V18Button variant="ghost" size="sm" className="platform-touch" disabled={busy} onClick={() => onAction(release, "pilot")}>آزمایشی ۵٪</V18Button> : null}
        {release.rolloutState !== "percentage" || release.rolloutPercentage !== 25 ? <V18Button variant="ghost" size="sm" className="platform-touch" disabled={busy} onClick={() => onAction(release, "percentage")}>انتشار ۲۵٪</V18Button> : null}
        {release.status !== "published" || release.rolloutState !== "full" ? <V18Button variant="ghost" size="sm" className="platform-touch" disabled={busy} onClick={() => onAction(release, "full")}>انتشار کامل</V18Button> : null}
        {release.status === "published" ? <V18Button variant="ghost" size="sm" className="platform-touch" disabled={busy} onClick={() => onAction(release, "pause")}>توقف</V18Button> : null}
        {release.status !== "withdrawn" ? <V18Button variant="danger" size="sm" className="platform-touch" disabled={busy} onClick={() => onAction(release, "withdraw")}>پس‌گرفتن</V18Button> : null}
      </div>
    </div>
  );
}

function DeviceDetails({ device, open, onOpenChange, onPolicy, canManage, onCommand }: { device: Device | null; open: boolean; onOpenChange: (open: boolean) => void; onPolicy: () => void; canManage: boolean; onCommand: (command: "recheck" | "download_now") => void }) {
  if (!device) return null;
  const rows: Array<[string, string | number | null]> = [
    ["کسب‌وکار", device.businessName], ["شعبه", device.locationName], ["دستگاه", device.deviceName],
    ["شناسه عمومی", device.publicId], ["نسخه نصب‌شده", device.installedVersion], ["نسخه هدف", device.targetRelease?.version ?? null],
    ["Commit", device.buildCommit], ["Build ID", device.buildId], ["نسخه شِما", device.schemaVersion],
    ["Electron", device.electronVersion], ["سیستم", device.platform], ["کانال", CHANNEL_LABEL[device.channel]],
    ["آخرین مشاهده", fmtDate(device.lastSeenAt)], ["آخرین گزارش", fmtDate(device.lastReportAt)],
    ["آخرین Push موفق", fmtDate(device.lastSuccessfulPushAt)], ["آخرین Pull موفق", fmtDate(device.lastSuccessfulPullAt)],
    ["سیاست به‌روزرسانی", POLICY_DELIVERY_LABEL[device.policy.delivery]],
    ["نصب خودکار", device.policy.automaticInstall === "safe_window" ? "در پنجرهٔ ایمن" : "خاموش"],
    ["توقف اضطراری", device.policy.hold ? "فعال" : "خیر"],
  ];
  return (
    <V18SlideOver
      open={open}
      onClose={() => onOpenChange(false)}
      eyebrow={`${device.businessName} · ${device.locationName}`}
      title={`جزئیات نصب ${device.deviceName}`}
      description="هویت دستگاه، زمان‌های دریافت‌شده در سرور و هدف انتشار مستقل از یکدیگر نمایش داده می‌شوند."
      width="md"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={device.compliance} />
        <span className="platform-muted text-xs">ارتباط: {CONNECTIVITY_LABEL[device.connectivity]}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <V18Button variant="soft" className="platform-touch" onClick={onPolicy}>سیاست به‌روزرسانی و مقایسهٔ سطوح</V18Button>
        {canManage ? (
          <>
            <V18Button variant="ghost" className="platform-touch" onClick={() => onCommand("recheck")}>درخواست بررسی دوباره</V18Button>
            <V18Button variant="ghost" className="platform-touch" onClick={() => onCommand("download_now")}>درخواست دانلود اکنون</V18Button>
          </>
        ) : null}
      </div>
      {canManage ? <p className="platform-muted text-xs">برای دستگاه آفلاین، درخواست فقط در صف می‌ماند؛ اجرا پس از تحویل و تأیید جداگانه ثبت می‌شود.</p> : null}
      {device.updateCommands.length ? (
        <V18Panel title="درخواست‌های دستگاه">
          <div className="space-y-2">
            {device.updateCommands.map((command) => (
              <div key={command.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{command.command === "recheck" ? "بررسی دوباره" : "دانلود اکنون"} · {command.reason}</span>
                <V18Pill tone="neutral">{COMMAND_STATUS_LABEL[command.status] ?? command.status} · {fmtDate(command.requestedAt)}</V18Pill>
              </div>
            ))}
          </div>
        </V18Panel>
      ) : null}
      <V18Panel title="هویت و وضعیت">
        <dl className="grid gap-x-6 sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-3 border-b py-2 text-xs">
              <dt className="platform-muted">{label}</dt>
              <dd className="max-w-[65%] truncate font-medium" dir={/[A-Za-z0-9]/.test(String(value ?? "")) ? "ltr" : undefined}>{value ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </V18Panel>
      {device.updateEvents.length ? (
        <V18Panel title="تاریخچه چرخه به‌روزرسانی">
          <ol className="space-y-2">
            {device.updateEvents.map((event, index) => (
              <li key={`${event.reportedAt}-${index}`} className="platform-box text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{UPDATE_STATE_LABEL[event.state] ?? event.state}</span>
                  <time className="platform-muted">{fmtDate(event.reportedAt)}</time>
                </div>
                <p className="platform-muted mt-1" dir="ltr">{event.installedVersion ?? "—"} → {event.targetVersion ?? "—"}{event.errorCode ? ` · ${event.errorCode}` : ""}</p>
              </li>
            ))}
          </ol>
        </V18Panel>
      ) : <p className="platform-muted text-xs">هنوز رویداد چرخهٔ به‌روزرسانی گزارش نشده است.</p>}
      {device.targetRelease?.releaseNotes.length ? (
        <V18Panel title="یادداشت انتشار">
          <ul className="list-disc space-y-1 pe-5 text-xs">
            {device.targetRelease.releaseNotes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        </V18Panel>
      ) : null}
      {device.error ? (
        <details className="platform-box text-xs">
          <summary className="cursor-pointer font-medium">جزئیات فنی خطا</summary>
          <p className="mt-2" dir="ltr">{device.error.code}: {device.error.message ?? "—"}</p>
        </details>
      ) : null}
    </V18SlideOver>
  );
}

function FleetSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => <V18Skeleton key={index} style={{ height: 92, width: "100%" }} />)}
      </div>
      <V18Panel title="ناوگان نصب‌های محلی">
        <div className="space-y-2">
          {Array.from({ length: DETAIL_SKELETON_ROWS }, (_, index) => <V18Skeleton key={index} style={{ height: 36, width: "100%" }} />)}
        </div>
      </V18Panel>
    </div>
  );
}

export default function UpdatesPage() {
  const can = useCan();
  const canManage = can("updates.manage");
  const [data, setData] = useState<FleetResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [channel, setChannel] = useState("");
  const [business, setBusiness] = useState("");
  const [selected, setSelected] = useState<Device | null>(null);
  const [policyFor, setPolicyFor] = useState<Device | null>(null);
  const [showReleaseForm, setShowReleaseForm] = useState(false);
  const [commandPrompt, setCommandPrompt] = useState<{ device: Device; command: "recheck" | "download_now" } | null>(null);
  const [commandReason, setCommandReason] = useState("");
  const [commandError, setCommandError] = useState("");
  const stepUp = useStepUp();

  const load = useCallback(async () => {
    setLoading(true);
    const response = await api<FleetResponse>("/api/platform/updates");
    if (response.ok) { setData(response.data); setError(""); }
    else setError(updatesErrorMessage(response.data.error, "دریافت وضعیت نصب‌های دسکتاپ ممکن نشد."));
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const businesses = useMemo(() => {
    const map = new Map<string, string>();
    for (const device of data?.devices ?? []) map.set(device.businessId, device.businessName);
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "fa"));
  }, [data]);

  const devices = useMemo(() => (data?.devices ?? []).filter((device) => {
    const q = search.trim().toLocaleLowerCase("fa");
    return (!q || `${device.businessName} ${device.locationName} ${device.deviceName} ${device.installedVersion ?? ""}`.toLocaleLowerCase("fa").includes(q))
      && (!business || device.businessId === business)
      && (!status || device.compliance === status)
      && (!channel || device.channel === channel);
  }), [data, search, business, status, channel]);

  const currentReleases = useMemo(() => {
    const result: Partial<Record<Channel, Release>> = {};
    for (const release of data?.releases ?? []) {
      if (!result[release.channel] && release.status !== "withdrawn") result[release.channel] = release;
    }
    return result;
  }, [data]);

  async function sendReleaseAction(release: Release, action: "pilot" | "percentage" | "full" | "pause" | "withdraw") {
    setBusy(true); setError(""); setNotice("");
    const response = await api<{ release?: Release; error?: string }>(`/api/platform/updates/releases/${release.id}`, {
      method: "PATCH",
      body: JSON.stringify(action === "pilot"
        ? { status: "published", rolloutState: "pilot", rolloutPercentage: 5 }
        : action === "percentage"
          ? { status: "published", rolloutState: "percentage", rolloutPercentage: 25 }
          : action === "full"
            ? { status: "published", rolloutState: "full", rolloutPercentage: 100 }
            : action === "pause"
              ? { status: "paused", rolloutState: "paused", rolloutPercentage: 0 }
              : { status: "withdrawn", rolloutState: "paused", rolloutPercentage: 0 }),
    });
    setBusy(false);
    if (!response.ok) {
      if (isRecentAuthRequired(response.status, response.data)) {
        stepUp.request(() => sendReleaseAction(release, action));
        return;
      }
      setError(updatesErrorMessage(response.data.error, "تغییر وضعیت انتشار انجام نشد."));
      return;
    }
    const label = action === "pilot" ? "انتشار آزمایشی ۵٪" : action === "percentage" ? "انتشار ۲۵٪" : action === "full" ? "انتشار کامل" : action === "pause" ? "توقف انتشار" : "پس‌گرفتن انتشار";
    setNotice(`${label} نسخه ${release.version} ثبت شد.`);
    await load();
  }

  async function releaseAction(release: Release, action: "pilot" | "percentage" | "full" | "pause" | "withdraw") {
    const label = action === "pilot" ? "انتشار آزمایشی ۵٪" : action === "percentage" ? "انتشار ۲۵٪" : action === "full" ? "انتشار کامل" : action === "pause" ? "توقف انتشار" : "پس‌گرفتن انتشار";
    if (!window.confirm(`${label} نسخه ${release.version} انجام شود؟`)) return;
    await sendReleaseAction(release, action);
  }

  async function sendCommand(device: Device, command: "recheck" | "download_now", reason: string) {
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setCommandError("دلیل درخواست باید حداقل ۳ نویسه باشد.");
      return;
    }
    setBusy(true); setCommandError(""); setError(""); setNotice("");
    const response = await api<{ command?: unknown; error?: string }>("/api/platform/updates/commands", {
      method: "POST",
      body: JSON.stringify({ businessId: device.businessId, siteDeviceId: device.siteDeviceId, command, reason: trimmed }),
    });
    setBusy(false);
    if (!response.ok) {
      if (isRecentAuthRequired(response.status, response.data)) {
        stepUp.request(() => sendCommand(device, command, trimmed));
        return;
      }
      setCommandError(updatesErrorMessage(response.data.error, "ثبت درخواست دستگاه انجام نشد."));
      return;
    }
    setCommandPrompt(null);
    setCommandReason("");
    setNotice("درخواست در صف ثبت شد. تحویل به معنی اجرا نیست و وضعیت در ارتباط بعدی دستگاه تغییر می‌کند.");
    await load();
  }

  async function sendRelease(body: Record<string, unknown>) {
    setBusy(true); setError(""); setNotice("");
    const response = await api<{ release?: Release; error?: string }>("/api/platform/updates", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!response.ok) {
      if (isRecentAuthRequired(response.status, response.data)) {
        stepUp.request(() => sendRelease(body));
        return;
      }
      setError(updatesErrorMessage(response.data.error, "ثبت انتشار انجام نشد؛ نسخه، هش، اندازه و نشانی HTTPS را بررسی کنید."));
      return;
    }
    setShowReleaseForm(false);
    setNotice("پیش‌نویس انتشار ثبت شد و در مرحلهٔ انتشار داخلی قرار گرفت.");
    await load();
  }

  async function createRelease(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = Object.fromEntries(form.entries());
    await sendRelease({
      ...body,
      status: "draft", rolloutState: "internal", rolloutPercentage: 0,
      installerSize: Number(body.installerSize),
      minimumSchemaVersion: body.minimumSchemaVersion ? Number(body.minimumSchemaVersion) : null,
      maximumSchemaVersion: body.maximumSchemaVersion ? Number(body.maximumSchemaVersion) : null,
      migrationVersion: body.migrationVersion ? Number(body.migrationVersion) : null,
      mandatory: false,
      releaseNotes: String(body.releaseNotes ?? "").split("\n").map((line) => line.trim()).filter(Boolean),
    });
  }

  const summary = data?.summary ?? { installations: 0, upToDate: 0, updateAvailable: 0, offline: 0, problems: 0 };

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-5">
        <div>
          <h1 className="text-xl font-bold">انتشار و به‌روزرسانی دسکتاپ</h1>
          <p className="platform-muted mt-1 text-sm">نمای دستگاه‌به‌دستگاه بر پایهٔ گزارش احراز‌شده، SemVer و هدف کانال انتشار.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <V18Button variant="primary" className="platform-touch" onClick={() => setShowReleaseForm((value) => !value)}>
              {showReleaseForm ? "بستن فرم" : "ثبت انتشار"}
            </V18Button>
          ) : null}
          <V18Button variant="ghost" className="platform-touch" busy={loading} busyLabel="در حال تازه‌سازی…" onClick={() => void load()}>
            <RefreshCwIcon className="size-4" aria-hidden="true" />تازه‌سازی
          </V18Button>
        </div>
      </div>

      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      {error ? <V18Alert tone="danger" title={error} /> : null}
      {notice ? <V18Alert tone="positive" title={notice} /> : null}
      <V18Alert tone="info" title="نصب سبز فقط با گزارش تازه و هدف شناخته‌شده نمایش داده می‌شود">
        SHA سرور مرکزی هیچ‌گاه نسخهٔ دسکتاپ محسوب نمی‌شود و درخواست تحویل‌شده به معنی نصب موفق نیست.
      </V18Alert>

      {showReleaseForm && canManage ? (
        <V18Panel title="ثبت پیش‌نویس انتشار امضاشده" description="ثبت انتشار فقط آن را در وضعیت داخلی/۰٪ قرار می‌دهد؛ ارتقای تدریجی باید جداگانه تأیید شود.">
          <form onSubmit={createRelease} className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            <V18Field label="نسخه SemVer"><input required name="version" className="v18-input" dir="ltr" placeholder="1.1.0" /></V18Field>
            <V18Field label="کانال"><select name="channel" className="v18-select"><option value="stable">پایدار</option><option value="beta">آزمایشی</option><option value="internal">داخلی</option></select></V18Field>
            <V18Field label="Commit"><input required name="buildCommit" className="v18-input" dir="ltr" /></V18Field>
            <V18Field label="Build ID"><input required name="buildId" className="v18-input" dir="ltr" /></V18Field>
            <V18Field label="نشانی HTTPS نصب‌کننده"><input required name="installerUrl" className="v18-input" dir="ltr" type="url" /></V18Field>
            <V18Field label="SHA-256"><input required name="installerSha256" className="v18-input" dir="ltr" minLength={64} maxLength={64} /></V18Field>
            <V18Field label="اندازه (بایت)"><input required name="installerSize" className="v18-input" dir="ltr" inputMode="numeric" /></V18Field>
            <V18Field label="حداقل نسخه پشتیبانی‌شده"><input name="minimumSupportedVersion" className="v18-input" dir="ltr" placeholder="1.0.3" /></V18Field>
            <V18Field label="ناشر مورد انتظار"><input required name="expectedPublisher" className="v18-input" /></V18Field>
            <V18Field label="اثر انگشت گواهی امضا (SHA-1)"><input required name="expectedPublisherThumbprint" className="v18-input" dir="ltr" minLength={40} maxLength={40} pattern="[0-9A-Fa-f]{40}" /></V18Field>
            <div className="sm:col-span-2">
              <V18Field label="امضای RSA-SHA256 مانیفست"><textarea required name="manifestSignature" dir="ltr" rows={3} className="v18-input" /></V18Field>
            </div>
            <V18Field label="نسخه مهاجرت"><input name="migrationVersion" className="v18-input" dir="ltr" inputMode="numeric" /></V18Field>
            <V18Field label="حداقل شِما"><input name="minimumSchemaVersion" className="v18-input" dir="ltr" inputMode="numeric" /></V18Field>
            <V18Field label="حداکثر شِما"><input name="maximumSchemaVersion" className="v18-input" dir="ltr" inputMode="numeric" /></V18Field>
            <div className="sm:col-span-2 lg:col-span-3">
              <V18Field label="یادداشت انتشار (هر مورد یک خط)"><textarea name="releaseNotes" className="v18-input min-h-24 py-2" /></V18Field>
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <V18Button type="submit" variant="primary" className="platform-touch" busy={busy} busyLabel="در حال ثبت…">ثبت پیش‌نویس</V18Button>
            </div>
          </form>
        </V18Panel>
      ) : null}

      {loading && !data ? <FleetSkeleton /> : (
        <>
          <section aria-label="خلاصه ناوگان" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <V18Kpi label="نصب‌ها" value={toPersianDigits(String(summary.installations))} icon={ServerCogIcon} />
            <V18Kpi label="به‌روز" value={toPersianDigits(String(summary.upToDate))} tone="positive" />
            <V18Kpi label="به‌روزرسانی موجود" value={toPersianDigits(String(summary.updateAvailable))} tone="warn" />
            <V18Kpi label="آفلاین" value={toPersianDigits(String(summary.offline))} />
            <V18Kpi label="مشکل" value={toPersianDigits(String(summary.problems))} tone="danger" />
          </section>

          <V18Panel title="انتشارهای هدف" description="فقط کانال‌های دارای هدف فعال نمایش داده می‌شوند؛ هر تغییر انتشار نیازمند دلیل و تأیید مجدد هویت است.">
            {Object.keys(currentReleases).length === 0 ? (
              <div className="platform-box">
                <p className="text-sm font-medium">هنوز انتشار فعالی ثبت نشده است</p>
                <p className="platform-muted mt-1 text-xs">تا آن زمان وضعیت نصب‌ها «نامشخص» می‌ماند و هرگز سبز نشان داده نمی‌شود.</p>
              </div>
            ) : (
              <div className="grid gap-3 md:grid-cols-3">
                {(["stable", "beta", "internal"] as Channel[]).map((key) => currentReleases[key]
                  ? <ReleaseSummary key={key} release={currentReleases[key]!} onAction={releaseAction} busy={busy} />
                  : <div key={key} className="platform-box platform-muted text-sm">کانال {CHANNEL_LABEL[key]} هدف فعال ندارد.</div>)}
              </div>
            )}
          </V18Panel>

          <V18Panel title="ناوگان نصب‌های محلی" description="فیلتر بر اساس کسب‌وکار، وضعیت، کانال و جست‌وجوی نام دستگاه.">
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <V18Field label="جست‌وجو">
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute start-3 top-3 size-4 platform-muted" aria-hidden="true" />
                  <input value={search} onChange={(event) => setSearch(event.target.value)} className="v18-input ps-9" placeholder="کسب‌وکار، شعبه یا دستگاه" />
                </div>
              </V18Field>
              <V18Field label="کسب‌وکار">
                <select aria-label="فیلتر کسب‌وکار" className="v18-select" value={business} onChange={(event) => setBusiness(event.target.value)}>
                  <option value="">همهٔ کسب‌وکارها</option>
                  {businesses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </V18Field>
              <V18Field label="وضعیت">
                <select aria-label="فیلتر وضعیت" className="v18-select" value={status} onChange={(event) => setStatus(event.target.value)}>
                  <option value="">همه وضعیت‌ها</option>
                  {Object.entries(STATUS).map(([key, meta]) => <option key={key} value={key}>{meta.label}</option>)}
                </select>
              </V18Field>
              <V18Field label="کانال">
                <select aria-label="فیلتر کانال" className="v18-select" value={channel} onChange={(event) => setChannel(event.target.value)}>
                  <option value="">همه کانال‌ها</option>
                  {Object.entries(CHANNEL_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </V18Field>
            </div>
            {devices.length === 0 ? (
              <div className="platform-box">
                <p className="text-sm font-medium">نصبی مطابق فیلترها پیدا نشد</p>
                <p className="platform-muted mt-1 text-xs">{data?.devices.length ? "فیلترها را پاک کنید." : "پس از جفت‌سازی، دستگاه در این فهرست ظاهر می‌شود؛ گزارش نسخه با اولین ارتباط ثبت می‌شود."}</p>
              </div>
            ) : (
              <>
                <div className="platform-box hidden overflow-x-auto md:block">
                  <table className="platform-table text-sm">
                    <thead>
                      <tr>
                        <th className="font-medium">کسب‌وکار / شعبه</th>
                        <th className="font-medium">دستگاه</th>
                        <th className="font-medium">نصب‌شده</th>
                        <th className="font-medium">هدف</th>
                        <th className="font-medium">وضعیت</th>
                        <th className="font-medium">آخرین گزارش</th>
                        <th className="font-medium">عملیات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {devices.map((device) => (
                        <tr key={device.siteDeviceId}>
                          <td><p className="font-medium">{device.businessName}</p><p className="platform-muted text-xs">{device.locationName}</p></td>
                          <td>{device.deviceName}</td>
                          <td dir="ltr">{device.installedVersion ?? "—"}</td>
                          <td dir="ltr">{device.targetRelease?.version ?? "—"}</td>
                          <td><StatusBadge status={device.compliance} /></td>
                          <td className="text-xs">{fmtDate(device.lastReportAt)}</td>
                          <td><V18Button variant="ghost" size="sm" className="platform-touch" onClick={() => setSelected(device)}>جزئیات</V18Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="space-y-3 md:hidden">
                  {devices.map((device) => (
                    <V18Button key={device.siteDeviceId} variant="ghost" onClick={() => setSelected(device)} className="platform-box block w-full text-right">
                      <span className="block">
                        <span className="flex items-start justify-between gap-2">
                          <span>
                            <span className="block font-medium">{device.businessName}</span>
                            <span className="platform-muted mt-1 block text-xs">{device.locationName} · {device.deviceName}</span>
                          </span>
                          <StatusBadge status={device.compliance} />
                        </span>
                        <span className="mt-3 grid grid-cols-2 gap-2 text-xs">
                          <span>نصب‌شده: <b dir="ltr">{device.installedVersion ?? "—"}</b></span>
                          <span>هدف: <b dir="ltr">{device.targetRelease?.version ?? "—"}</b></span>
                          <span className="platform-muted col-span-2">آخرین گزارش: {fmtDate(device.lastReportAt)}</span>
                        </span>
                      </span>
                    </V18Button>
                  ))}
                </div>
              </>
            )}
          </V18Panel>
        </>
      )}

      <DeviceDetails
        device={selected}
        open={Boolean(selected) && !policyFor}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        onPolicy={() => setPolicyFor(selected)}
        canManage={canManage}
        onCommand={(command) => {
          if (!selected) return;
          setCommandReason("");
          setCommandError("");
          setCommandPrompt({ device: selected, command });
        }}
      />
      <PolicyEditor
        device={policyFor}
        open={Boolean(policyFor)}
        canManage={canManage}
        releases={data?.releases ?? []}
        onOpenChange={(open) => { if (!open) setPolicyFor(null); }}
        onSaved={() => void load()}
      />
      <V18Modal
        open={Boolean(commandPrompt)}
        onClose={() => { if (busy) return; setCommandPrompt(null); setCommandError(""); }}
        title={commandPrompt?.command === "recheck" ? "درخواست بررسی دوباره" : "درخواست دانلود اکنون"}
        description={commandPrompt ? `${commandPrompt.device.businessName} · ${commandPrompt.device.locationName} · ${commandPrompt.device.deviceName}` : undefined}
        size="sm"
      >
        {commandPrompt ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void sendCommand(commandPrompt.device, commandPrompt.command, commandReason);
            }}
          >
            {commandError ? <V18Alert tone="danger" title={commandError} /> : null}
            <V18Alert tone="info" title="این درخواست در صف دستگاه می‌ماند">
              تحویل به معنی اجرا نیست؛ دستگاه آفلاین آن را در ارتباط بعدی دریافت می‌کند و نتیجه جداگانه ثبت می‌شود.
            </V18Alert>
            <V18Field label="دلیل درخواست (ثبت در حسابرسی)" hint="حداقل ۳ و حداکثر ۵۰۰ نویسه.">
              <input className="v18-input" value={commandReason} maxLength={500} onChange={(event) => setCommandReason(event.target.value)} />
            </V18Field>
            <div className="flex flex-wrap gap-2">
              <V18Button type="submit" variant="primary" className="platform-touch" busy={busy} busyLabel="در حال ثبت…" disabled={commandReason.trim().length < 3}>ثبت درخواست</V18Button>
              <V18Button type="button" variant="ghost" className="platform-touch" disabled={busy} onClick={() => { setCommandPrompt(null); setCommandError(""); }}>انصراف</V18Button>
            </div>
          </form>
        ) : null}
      </V18Modal>
    </div>
  );
}
