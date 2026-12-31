"use client";

/**
 * Superadmin Template Studio (issue #1590 / ESH-233, migration 0353).
 *
 * Persisted governance over the canonical typed playbook catalogue:
 * draft working copies + immutable revisions, semantic version bump, publish
 * gate + synthetic targeting preview (no writes/sends/charges), rollback to an
 * earlier published revision, structural diff and audit history. Execution
 * bindings remain immutable; arbitrary code/SQL is never accepted. Every write
 * is validated server-side and lifecycle changes require recent auth.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArchiveIcon,
  CheckCircle2Icon,
  FileDiffIcon,
  HistoryIcon,
  PlayCircleIcon,
  RefreshCwIcon,
  SaveIcon,
  ShieldCheckIcon,
  UploadCloudIcon,
  XCircleIcon,
} from "lucide-react";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18Kpi,
  V18Panel,
  V18Pill,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { api, useCan } from "../ui";
import { PlatformStepUpPanel, useStepUp } from "../_components/platform-step-up";
import { PLAYBOOK_CATALOG } from "@/lib/playbooks/catalog";
import { diffVersions, nextVersion, type VersionDiffEntry } from "@/lib/playbooks/studio";
import type {
  StudioPreview,
  StudioTemplateRecord,
  StudioTemplateRevision,
} from "@/lib/playbooks/studio-persistence";
import type {
  AvailabilityState,
  PlaybookTemplate,
  PublicationState,
} from "@/lib/playbooks/types";
import { toPersianDigits } from "@/lib/digits";
import { isRecentAuthRequired, studioErrorMessage } from "./errors";

type Bump = "patch" | "minor" | "major";

type FormState = {
  titleFa: string;
  summaryFa: string;
  outcomeFa: string;
  availability: AvailabilityState;
  publicationState: PublicationState;
  setupMinutes: string;
  stepsFa: string[];
  safetyNoteFa: string;
};

const STATUS_LABEL: Record<StudioTemplateRecord["status"], string> = {
  draft: "پیش‌نویس",
  published: "منتشرشده",
  archived: "بایگانی",
};

const AVAILABILITY_LABEL: Record<AvailabilityState, string> = {
  available: "آماده",
  requires_setup: "نیازمند راه‌اندازی",
  unavailable: "ناموجود",
  coming_later: "بعداً",
};

const PUBLICATION_LABEL: Record<PublicationState, string> = {
  draft: "پیش‌نویس",
  review: "در بازبینی",
  published: "منتشرشده",
  archived: "بایگانی",
};

function formFrom(template: PlaybookTemplate): FormState {
  return {
    titleFa: template.localized.titleFa,
    summaryFa: template.localized.summaryFa,
    outcomeFa: template.localized.outcomeFa,
    availability: template.availability,
    publicationState: template.publicationState,
    setupMinutes: template.setupMinutes === null ? "" : String(template.setupMinutes),
    stepsFa: [...template.stepsFa],
    safetyNoteFa: template.safetyNoteFa ?? "",
  };
}

function buildTemplate(base: PlaybookTemplate, form: FormState, version: string): PlaybookTemplate {
  const minutes = form.setupMinutes.trim();
  const parsedMinutes = minutes === "" ? null : Number(minutes);
  const steps = form.stepsFa.map((step) => step.trim()).filter(Boolean);
  const safety = form.safetyNoteFa.trim();
  return {
    ...base,
    version,
    availability: form.availability,
    publicationState: form.publicationState,
    localized: {
      ...base.localized,
      titleFa: form.titleFa.trim(),
      summaryFa: form.summaryFa.trim(),
      outcomeFa: form.outcomeFa.trim(),
    },
    stepsFa: steps,
    setupMinutes: parsedMinutes === null || Number.isFinite(parsedMinutes) ? parsedMinutes : base.setupMinutes,
    ...(safety ? { safetyNoteFa: safety } : { safetyNoteFa: undefined }),
  };
}

function safeNextVersion(version: string, bump: Bump): string {
  try {
    return nextVersion(version, bump);
  } catch {
    return version;
  }
}

function fmtDate(value: string | null): string {
  if (!value) return "—";
  try {
    return toPersianDigits(
      new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)),
    );
  } catch {
    return "—";
  }
}

function compactDiffValue(value: unknown): string {
  if (value === undefined) return "—";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function statusTone(record: StudioTemplateRecord | null) {
  if (!record) return "neutral" as const;
  if (record.status === "published" && record.publishedVersion === record.version) return "positive" as const;
  if (record.status === "published") return "warn" as const;
  if (record.status === "archived") return "danger" as const;
  return "neutral" as const;
}

function recordStatusLabel(record: StudioTemplateRecord | null): string {
  if (!record) return "بدون پیش‌نویس استودیو";
  if (record.status === "archived") return "بایگانی‌شده";
  if (record.status !== "published") return "پیش‌نویس ذخیره‌شده";
  return record.publishedVersion === record.version
    ? "منتشرشده"
    : `منتشرشده (نسخهٔ ${toPersianDigits(String(record.publishedVersion ?? "—"))}) + تغییر منتشرنشده`;
}

function StudioSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <V18Skeleton key={index} style={{ height: 92, width: "100%" }} />
        ))}
      </div>
      <V18Panel title="کاتالوگ قالب‌ها">
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, index) => (
            <V18Skeleton key={index} style={{ height: 36, width: "100%" }} />
          ))}
        </div>
      </V18Panel>
    </div>
  );
}

export default function TemplateStudioPage() {
  const can = useCan();
  const canEdit = can("template_studio.edit");
  const canPublish = can("template_studio.publish");
  const stepUp = useStepUp();

  const [authored, setAuthored] = useState<StudioTemplateRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedKey, setSelectedKey] = useState<string>(PLAYBOOK_CATALOG[0]?.key ?? "");
  const [record, setRecord] = useState<StudioTemplateRecord | null>(null);
  const [revisions, setRevisions] = useState<StudioTemplateRevision[]>([]);
  const [form, setForm] = useState<FormState>(() => formFrom(PLAYBOOK_CATALOG[0]!));
  const [bump, setBump] = useState<Bump>("patch");
  const [preview, setPreview] = useState<StudioPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [errorDetail, setErrorDetail] = useState("");
  const [notice, setNotice] = useState("");

  const canonical = useMemo(
    () => PLAYBOOK_CATALOG.find((t) => t.key === selectedKey) ?? PLAYBOOK_CATALOG[0]!,
    [selectedKey],
  );
  const baseTemplate = record?.template ?? canonical;
  const nextTemplateVersion = record
    ? safeNextVersion(record.template.version, bump)
    : canonical.version;
  const builtTemplate = useMemo(
    () => buildTemplate(baseTemplate, form, nextTemplateVersion),
    [baseTemplate, form, nextTemplateVersion],
  );
  const liveRevision = useMemo(
    () => revisions.find((revision) => revision.live) ?? null,
    [revisions],
  );
  const diffs = useMemo<VersionDiffEntry[]>(
    () => (liveRevision ? diffVersions(liveRevision.template, builtTemplate) : []),
    [liveRevision, builtTemplate],
  );

  const loadAuthored = useCallback(async () => {
    const response = await api<{ templates?: StudioTemplateRecord[]; error?: string }>(
      "/api/platform/template-studio",
    );
    if (response.ok) {
      setAuthored(response.data.templates ?? []);
      setLoadError("");
    } else {
      setLoadError(
        studioErrorMessage(response.data.error, "دریافت فهرست قالب‌های استودیو ممکن نشد."),
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAuthored();
  }, [loadAuthored]);

  const runPreview = useCallback(async (template: PlaybookTemplate) => {
    setPreviewError("");
    const response = await api<StudioPreview & { error?: string; detail?: string }>(
      "/api/platform/template-studio/preview",
      { method: "POST", body: JSON.stringify({ template }) },
    );
    if (response.ok) {
      setPreview(response.data);
    } else {
      setPreview(null);
      setPreviewError(
        studioErrorMessage(response.data.error, "پیش‌نمایش قالب ممکن نشد؛ تعریف را بررسی کنید."),
      );
    }
  }, []);

  const selectTemplate = useCallback(
    (key: string) => {
      setSelectedKey(key);
      setError("");
      setErrorDetail("");
      setNotice("");
      setPreview(null);
      setPreviewError("");
      const seed = PLAYBOOK_CATALOG.find((t) => t.key === key) ?? PLAYBOOK_CATALOG[0]!;
      const known = (authored ?? []).find((item) => item.templateKey === key);
      setRecord(known ?? null);
      setRevisions([]);
      setForm(formFrom(known?.template ?? seed));
    },
    [authored],
  );

  // Load detail + revision history for the selected canonical key, then run the
  // server-side synthetic preview (writes nothing).
  useEffect(() => {
    if (authored === null) return;
    let cancelled = false;
    const key = selectedKey;
    const seed = PLAYBOOK_CATALOG.find((t) => t.key === key) ?? PLAYBOOK_CATALOG[0]!;
    const written = authored.find((item) => item.templateKey === key);
    if (!written) {
      setRecord(null);
      setRevisions([]);
      setForm(formFrom(seed));
      void runPreview(seed);
      return () => {
        cancelled = true;
      };
    }
    void (async () => {
      const response = await api<{
        template?: StudioTemplateRecord;
        revisions?: StudioTemplateRevision[];
        error?: string;
      }>(`/api/platform/template-studio/${encodeURIComponent(key)}`);
      if (cancelled) return;
      if (response.ok && response.data.template) {
        setRecord(response.data.template);
        setRevisions(response.data.revisions ?? []);
        setForm(formFrom(response.data.template.template));
        void runPreview(response.data.template.template);
      } else {
        setRecord(written);
        setRevisions([]);
        setForm(formFrom(written.template));
        void runPreview(written.template);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedKey, authored, runPreview]);

  function updateForm(patch: Partial<FormState>) {
    setForm((current) => ({ ...current, ...patch }));
    setNotice("");
  }

  function updateStep(index: number, value: string) {
    setForm((current) => ({
      ...current,
      stepsFa: current.stepsFa.map((step, i) => (i === index ? value : step)),
    }));
  }

  async function saveDraft() {
    if (busy || !canEdit) return;
    setBusy("save");
    setError("");
    setErrorDetail("");
    setNotice("");
    const response = await api<{ id?: string; version?: number; error?: string; detail?: string }>(
      "/api/platform/template-studio",
      {
        method: "POST",
        body: JSON.stringify({
          template: builtTemplate,
          ...(record ? { expectedVersion: record.version } : {}),
        }),
      },
    );
    setBusy("");
    if (!response.ok) {
      setError(studioErrorMessage(response.data.error, "ذخیرهٔ قالب ممکن نشد."));
      setErrorDetail(response.data.detail ?? "");
      return;
    }
    setNotice(
      `پیش‌نویس ذخیره شد (رونوشت ${toPersianDigits(String(response.data.version ?? ""))}).`,
    );
    await loadAuthored();
  }

  async function sendAction(
    body: Record<string, unknown>,
    successMessage: string,
    retried = false,
  ) {
    if (busy || !record || !canPublish) return;
    setBusy(String(body.action));
    setError("");
    setErrorDetail("");
    setNotice("");
    const key = record.templateKey;
    const response = await api<{ template?: StudioTemplateRecord; error?: string; detail?: string }>(
      `/api/platform/template-studio/${encodeURIComponent(key)}`,
      { method: "POST", body: JSON.stringify(body) },
    );
    setBusy("");
    if (!response.ok) {
      if (!retried && isRecentAuthRequired(response.status, response.data)) {
        stepUp.request(() => sendAction(body, successMessage, true));
        return;
      }
      setError(studioErrorMessage(response.data.error, "عملیات چرخهٔ انتشار ممکن نشد."));
      setErrorDetail(response.data.detail ?? "");
      return;
    }
    setNotice(successMessage);
    await loadAuthored();
  }

  if (loading && authored === null) {
    return (
      <div className="mx-auto w-full max-w-7xl space-y-4">
        <div>
          <h1 className="text-xl font-bold">استودیوی قالب‌های آماده</h1>
          <p className="platform-muted mt-1 text-sm">مدیریت نسخه‌دار، انتشار و بازگردانی قالب‌های CRM و Growth</p>
        </div>
        <StudioSkeleton />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-auto w-full max-w-7xl space-y-4">
        <V18Alert tone="danger" title="دریافت فهرست قالب‌های استودیو ممکن نشد">
          {loadError}
        </V18Alert>
        <V18Button variant="soft" icon={RefreshCwIcon} onClick={() => void loadAuthored()}>
          تلاش دوباره
        </V18Button>
      </div>
    );
  }

  const authoredList = authored ?? [];
  const publishedCount = authoredList.filter(
    (item) => item.status === "published" && item.publishedVersion !== null,
  ).length;
  const pendingCount = authoredList.filter(
    (item) =>
      item.status === "published" &&
      item.publishedVersion !== null &&
      item.publishedVersion !== item.version,
  ).length;
  const currentPublished = record?.status === "published" && record.publishedVersion === record.version;
  const publishBlocked = preview !== null && !preview.publishable;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">استودیوی قالب‌های آماده</h1>
          <p className="platform-muted mt-1 max-w-3xl text-sm leading-6">
            ویرایش نسخه‌دار قالب‌های CRM و Growth روی کاتالوگ مرجع: ذخیرهٔ پیش‌نویس،
            شبیه‌سازی سناریوهای مصنوعی بدون ارسال یا نوشتن داده، انتشار نسخهٔ نامتغیر،
            مقایسه و بازگردانی به نسخهٔ منتشرشدهٔ قبلی. اتصال اجرای هر قالب نسبت به
            تعریف مرجع قفل است.
          </p>
        </div>
        <V18Button variant="ghost" icon={RefreshCwIcon} onClick={() => void loadAuthored()} busy={loading}>
          تازه‌سازی
        </V18Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <V18Kpi label="قالب‌های مرجع" value={toPersianDigits(String(PLAYBOOK_CATALOG.length))} tone="info" />
        <V18Kpi label="دارای رکورد استودیو" value={toPersianDigits(String(authoredList.length))} />
        <V18Kpi label="منتشرشده" value={toPersianDigits(String(publishedCount))} tone={publishedCount > 0 ? "positive" : "neutral"} />
        <V18Kpi label="تغییر منتشرنشده" value={toPersianDigits(String(pendingCount))} tone={pendingCount > 0 ? "warn" : "neutral"} />
      </div>

      {!canEdit ? (
        <V18Alert tone="info" title="فقط مشاهده">
          برای ذخیره یا ویرایش پیش‌نویس به دسترسی <bdi dir="ltr">template_studio.edit</bdi> نیاز دارید.
          {canPublish ? "" : " انتشار و بازگردانی نسخهٔ زنده نیز در اختیار مدیر ارشد است."}
        </V18Alert>
      ) : null}

      {error ? (
        <V18Alert tone="danger" title={error}>
          {errorDetail ? <span className="platform-muted block text-xs" dir="ltr">{errorDetail}</span> : null}
        </V18Alert>
      ) : null}
      {notice ? <V18Alert tone="positive" title={notice} /> : null}

      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <V18Panel title="کاتالوگ مرجع" description={`${toPersianDigits(String(PLAYBOOK_CATALOG.length))} قالب CRM و Growth`}>
          <ul className="space-y-1" aria-label="فهرست قالب‌ها">
            {PLAYBOOK_CATALOG.map((template) => {
              const written = authoredList.find((item) => item.templateKey === template.key) ?? null;
              const active = template.key === selectedKey;
              return (
                <li key={template.key}>
                  <button
                    type="button"
                    onClick={() => selectTemplate(template.key)}
                    aria-pressed={active}
                    className={`block w-full rounded-lg px-2.5 py-2 text-start text-sm transition-colors ${
                      active ? "bg-amber-100 text-amber-950 dark:bg-amber-500/20 dark:text-amber-200" : "hover:bg-muted"
                    }`}
                  >
                    <span className="block font-medium">{template.localized.titleFa}</span>
                    <span className="platform-muted block text-xs" dir="ltr">
                      {template.key} · v{template.version} · {template.owningApp}
                    </span>
                    {written ? (
                      <span className="platform-muted mt-1 block text-[11px]">
                        {recordStatusLabel(written)}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </V18Panel>

        <div className="min-w-0 space-y-4">
          <V18Panel
            title={canonical.localized.titleFa}
            titleLevel="h2"
            description={canonical.localized.summaryFa}
            actions={
              <V18Pill tone={statusTone(record)}>
                {recordStatusLabel(record)}
              </V18Pill>
            }
          >
            <dl className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="platform-box">
                <dt className="platform-muted">کلید مرجع / اپ مالک</dt>
                <dd className="mt-1 font-medium" dir="ltr">{canonical.key} · {canonical.owningApp}</dd>
              </div>
              <div className="platform-box">
                <dt className="platform-muted">اتصال اجرا (قفل)</dt>
                <dd className="mt-1 font-medium" dir="ltr">
                  {canonical.executionBinding.executor} · {canonical.executionBinding.action}
                </dd>
              </div>
              <div className="platform-box">
                <dt className="platform-muted">نسخهٔ معنایی مبنا</dt>
                <dd className="mt-1 font-medium" dir="ltr">{baseTemplate.version}</dd>
              </div>
              <div className="platform-box">
                <dt className="platform-muted">آخرین به‌روزرسانی</dt>
                <dd className="mt-1 font-medium">{fmtDate(record?.updatedAt ?? null)}</dd>
              </div>
            </dl>

            <div className="mt-4 grid gap-3">
              <V18Field label="عنوان فارسی" htmlFor="studio-title">
                <input
                  id="studio-title"
                  className="v18-input"
                  value={form.titleFa}
                  disabled={!canEdit || busy !== ""}
                  onChange={(event) => updateForm({ titleFa: event.target.value })}
                />
              </V18Field>
              <V18Field label="خلاصهٔ یک‌خطی" htmlFor="studio-summary">
                <input
                  id="studio-summary"
                  className="v18-input"
                  value={form.summaryFa}
                  disabled={!canEdit || busy !== ""}
                  onChange={(event) => updateForm({ summaryFa: event.target.value })}
                />
              </V18Field>
              <V18Field label="نتیجهٔ کسب‌وکار" htmlFor="studio-outcome">
                <input
                  id="studio-outcome"
                  className="v18-input"
                  value={form.outcomeFa}
                  disabled={!canEdit || busy !== ""}
                  onChange={(event) => updateForm({ outcomeFa: event.target.value })}
                />
              </V18Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <V18Field label="دسترس‌پذیری پایه" htmlFor="studio-availability">
                  <select
                    id="studio-availability"
                    className="v18-select"
                    value={form.availability}
                    disabled={!canEdit || busy !== ""}
                    onChange={(event) =>
                      updateForm({ availability: event.target.value as AvailabilityState })
                    }
                  >
                    {(Object.keys(AVAILABILITY_LABEL) as AvailabilityState[]).map((value) => (
                      <option key={value} value={value}>{AVAILABILITY_LABEL[value]}</option>
                    ))}
                  </select>
                </V18Field>
                <V18Field label="وضعیت انتشار تعریف" htmlFor="studio-publication">
                  <select
                    id="studio-publication"
                    className="v18-select"
                    value={form.publicationState}
                    disabled={!canEdit || busy !== ""}
                    onChange={(event) =>
                      updateForm({ publicationState: event.target.value as PublicationState })
                    }
                  >
                    {(Object.keys(PUBLICATION_LABEL) as PublicationState[]).map((value) => (
                      <option key={value} value={value}>{PUBLICATION_LABEL[value]}</option>
                    ))}
                  </select>
                </V18Field>
                <V18Field label="زمان راه‌اندازی (دقیقه، خالی = نامشخص)" htmlFor="studio-minutes">
                  <input
                    id="studio-minutes"
                    className="v18-input"
                    dir="ltr"
                    inputMode="numeric"
                    value={form.setupMinutes}
                    disabled={!canEdit || busy !== ""}
                    onChange={(event) => updateForm({ setupMinutes: event.target.value })}
                  />
                </V18Field>
                <V18Field label="نوع افزایش نسخه هنگام ذخیره" htmlFor="studio-bump">
                  <select
                    id="studio-bump"
                    className="v18-select"
                    value={bump}
                    disabled={!canEdit || busy !== "" || record === null}
                    onChange={(event) => setBump(event.target.value as Bump)}
                  >
                    <option value="patch">وصله (x.y.z+1)</option>
                    <option value="minor">فرعی (x.y+1.0)</option>
                    <option value="major">اصلی (x+1.0.0)</option>
                  </select>
                </V18Field>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">گام‌های اجرا (۲ تا ۳ گام)</span>
                  {canEdit && form.stepsFa.length < 3 ? (
                    <V18Button
                      variant="ghost"
                      size="sm"
                      className="platform-touch"
                      disabled={busy !== ""}
                      onClick={() => updateForm({ stepsFa: [...form.stepsFa, ""] })}
                    >
                      افزودن گام
                    </V18Button>
                  ) : null}
                </div>
                {form.stepsFa.map((step, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      aria-label={`گام ${toPersianDigits(String(index + 1))}`}
                      className="v18-input"
                      value={step}
                      disabled={!canEdit || busy !== ""}
                      onChange={(event) => updateStep(index, event.target.value)}
                    />
                    {canEdit && form.stepsFa.length > 2 ? (
                      <V18Button
                        variant="ghost"
                        size="sm"
                        className="platform-touch"
                        aria-label={`حذف گام ${toPersianDigits(String(index + 1))}`}
                        disabled={busy !== ""}
                        onClick={() =>
                          updateForm({ stepsFa: form.stepsFa.filter((_, i) => i !== index) })
                        }
                      >
                        حذف
                      </V18Button>
                    ) : null}
                  </div>
                ))}
              </div>

              <V18Field label="یادداشت ایمنی (اختیاری)" htmlFor="studio-safety">
                <input
                  id="studio-safety"
                  className="v18-input"
                  value={form.safetyNoteFa}
                  disabled={!canEdit || busy !== ""}
                  onChange={(event) => updateForm({ safetyNoteFa: event.target.value })}
                />
              </V18Field>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <V18Button
                variant="primary"
                icon={SaveIcon}
                className="platform-touch"
                busy={busy === "save"}
                disabled={!canEdit || busy !== ""}
                onClick={() => void saveDraft()}
              >
                ذخیرهٔ نسخهٔ {toPersianDigits(nextTemplateVersion)}
              </V18Button>
              <V18Button
                variant="soft"
                icon={PlayCircleIcon}
                className="platform-touch"
                disabled={busy !== ""}
                onClick={() => void runPreview(builtTemplate)}
              >
                بررسی و شبیه‌سازی
              </V18Button>
              {record ? (
                <V18Button
                  variant="ghost"
                  icon={UploadCloudIcon}
                  className="platform-touch"
                  busy={busy === "publish"}
                  disabled={!canPublish || busy !== "" || currentPublished || publishBlocked}
                  onClick={() =>
                    void sendAction(
                      { action: "publish", version: record.version },
                      `نسخهٔ ${toPersianDigits(builtTemplate.version)} منتشر شد.`,
                    )
                  }
                >
                  انتشار نسخه
                </V18Button>
              ) : null}
              {record && record.status !== "archived" ? (
                <V18Button
                  variant="danger"
                  icon={ArchiveIcon}
                  className="platform-touch"
                  busy={busy === "archive"}
                  disabled={!canPublish || busy !== ""}
                  onClick={() => void sendAction({ action: "archive" }, "قالب بایگانی شد.")}
                >
                  بایگانی
                </V18Button>
              ) : null}
            </div>
            {!record ? (
              <p className="platform-muted mt-2 text-xs">
                این قالب هنوز رکورد استودیو ندارد؛ ذخیره، نخستین پیش‌نویس نسخه‌دار را می‌سازد.
              </p>
            ) : null}
            {publishBlocked ? (
              <p className="platform-muted mt-2 text-xs">
                تا رفع خطاهای اعتبارسنجی/شبیه‌سازی، انتشار نسخه غیرفعال است.
              </p>
            ) : null}
          </V18Panel>

          <V18Panel
            title="پیش‌نمایش هدف‌گیری مصنوعی"
            description="بدون نوشتن داده، ارسال پیام یا تغییر کسب‌وکارها"
            actions={
              preview ? (
                <V18Pill tone={preview.publishable ? "positive" : "danger"} icon={preview.publishable ? CheckCircle2Icon : XCircleIcon}>
                  {preview.publishable ? "قابل انتشار" : "نیازمند اصلاح"}
                </V18Pill>
              ) : null
            }
          >
            {previewError ? <V18Alert tone="danger" title={previewError} /> : null}
            {preview?.problems.length ? (
              <V18Alert tone="danger" title="خطاهای انتشار">
                <ul className="list-disc space-y-1 pe-5 text-xs">
                  {preview.problems.map((problem, index) => (
                    <li key={`${problem.key}-${index}`}>{problem.messageFa}</li>
                  ))}
                </ul>
              </V18Alert>
            ) : null}
            {preview && preview.rows.length > 0 ? (
              <>
                <p className="platform-muted mb-2 text-xs">
                  {toPersianDigits(String(preview.rows.length))} سناریو ·{" "}
                  {toPersianDigits(String(preview.rows.filter((row) => row.launchable).length))} قابل اجرا
                </p>
                <div className="overflow-x-auto">
                  <table className="platform-table w-full min-w-[36rem] text-start text-xs">
                    <thead>
                      <tr>
                        <th className="text-start">سناریو</th>
                        <th className="text-start">وضعیت</th>
                        <th className="text-start">قابل مشاهده</th>
                        <th className="text-start">قابل اجرا</th>
                        <th className="text-start">دلایل</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row) => (
                        <tr key={row.scenarioId}>
                          <td>{row.labelFa}</td>
                          <td>{row.state}</td>
                          <td>{row.visible ? "بله" : "خیر"}</td>
                          <td>{row.launchable ? "بله" : "خیر"}</td>
                          <td className="platform-muted" dir="ltr">{row.reasonsFa.join(", ") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="platform-muted text-xs">هنوز پیش‌نمایشی اجرا نشده است.</p>
            )}
          </V18Panel>

          <V18Panel
            title="مقایسه با نسخهٔ زنده"
            description={
              liveRevision
                ? `مقایسهٔ پیش‌نویس فعلی با رونوشت زندهٔ ${toPersianDigits(String(liveRevision.version))}`
                : "هنوز نسخهٔ منتشرشده‌ای برای این قالب در استودیو وجود ندارد."
            }
            actions={<V18Pill tone={diffs.length > 0 ? "warn" : "neutral"} icon={FileDiffIcon}>{toPersianDigits(String(diffs.length))} تفاوت</V18Pill>}
          >
            {liveRevision && diffs.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="platform-table w-full min-w-[32rem] text-start text-xs">
                  <thead>
                    <tr>
                      <th className="text-start">مسیر</th>
                      <th className="text-start">نسخهٔ زنده</th>
                      <th className="text-start">پیش‌نویس فعلی</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffs.map((entry, index) => (
                      <tr key={`${entry.path}-${index}`}>
                        <td dir="ltr" className="font-mono">{entry.path || "—"}</td>
                        <td dir="auto" className="max-w-[16rem] truncate">{compactDiffValue(entry.before)}</td>
                        <td dir="auto" className="max-w-[16rem] truncate">{compactDiffValue(entry.after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="platform-muted text-xs">
                {liveRevision ? "پیش‌نویس فعلی با نسخهٔ زنده یکسان است." : "پس از نخستین انتشار، مقایسه اینجا نمایش داده می‌شود."}
              </p>
            )}
          </V18Panel>

          <V18Panel
            title="تاریخچهٔ نسخه‌ها"
            description="رونوشت‌ها تغییرناپذیرند؛ بازگردانی یک رونوشت قبلی را به‌صورت نسخهٔ تازه منتشر می‌کند."
            actions={<V18Pill tone="neutral" icon={HistoryIcon}>{toPersianDigits(String(revisions.length))} رونوشت</V18Pill>}
          >
            {revisions.length === 0 ? (
              <p className="platform-muted text-xs">هنوز رونوشتی ذخیره نشده است.</p>
            ) : (
              <ol className="space-y-2">
                {revisions.map((revision) => {
                  const restorable = !revision.live && revision.publishedAt !== null;
                  return (
                    <li key={revision.version} className="platform-box">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold">
                            رونوشت {toPersianDigits(String(revision.version))}
                            <span className="platform-muted ms-2 text-xs" dir="ltr">v{revision.template.version}</span>
                          </p>
                          <p className="platform-muted mt-1 text-xs">
                            ثبت: {fmtDate(revision.createdAt)}
                            {revision.publishedAt ? ` · انتشار: ${fmtDate(revision.publishedAt)}` : ""}
                            {revision.createdBy ? ` · ${revision.createdBy}` : ""}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {revision.live ? <V18Pill tone="positive" icon={ShieldCheckIcon}>زنده</V18Pill> : null}
                          {revision.publishedAt && !revision.live ? (
                            <V18Pill tone="info">قبلاً منتشرشده</V18Pill>
                          ) : null}
                          {restorable ? (
                            <V18Button
                              variant="ghost"
                              size="sm"
                              className="platform-touch"
                              busy={busy === "rollback"}
                              disabled={!canPublish || busy !== ""}
                              onClick={() => {
                                if (!record) return;
                                void sendAction(
                                  {
                                    action: "rollback",
                                    toVersion: revision.version,
                                    version: record.version,
                                  },
                                  `رونوشت ${toPersianDigits(String(revision.version))} به‌عنوان نسخهٔ زنده بازگردانی شد.`,
                                );
                              }}
                            >
                              بازگردانی
                            </V18Button>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </V18Panel>

          <V18Panel title="سنجه‌ها و الزامات">
            <ul className="space-y-1 text-xs">
              {canonical.measurement.map((metric) => (
                <li key={metric.key} className="platform-box">
                  <span className="font-medium">{metric.labelFa}</span>
                  <span className="platform-muted"> — {metric.definitionFa}</span>
                  {metric.revenueClass ? <span className="platform-muted" dir="ltr"> ({metric.revenueClass})</span> : null}
                </li>
              ))}
            </ul>
          </V18Panel>
        </div>
      </div>
    </div>
  );
}
