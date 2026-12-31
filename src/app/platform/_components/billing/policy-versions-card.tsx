"use client";

/**
 * #1379 — commercial policy versions and explicit tenant enrolment
 * (migration 0309 + 0337). Versions are append-only: note/snapshot are fixed
 * at creation, and only draft → active → retired transitions are allowed with
 * a stale-state conflict reload. Enrolment writes are optimistic on both the
 * business's current policy version and its enrolled-at revision token and
 * never touch legacy tenants until the operator submits the form. Business
 * search and server paging cover every tenant beyond the first page. Both
 * drafts ride the shared unsaved guard and list refreshes never reset them.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2Icon, Loader2Icon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { guardedNavigate } from "@/components/navigation/unsaved-changes-guard";
import { useUnsavedForm } from "./unsaved-changes-provider";
import {
  api,
  Button,
  Card,
  ErrorBox,
  Field,
  InfoBox,
  inputClass,
  selectClass,
  SkeletonRows,
  useCan,
} from "../../ui";

type PolicyStatus = "draft" | "active" | "retired";

interface PolicyVersion {
  version: number;
  status: PolicyStatus;
  effectiveFrom: string | null;
  note: string;
  snapshot: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string | null;
}

interface Enrollment {
  policyVersion: number;
  enrolledAt: string | null;
  note: string;
  independentApps: boolean;
}

interface BusinessRow {
  id: string;
  name: string;
  planKey: string;
  enrollment: Enrollment | null;
}

interface PolicyVersionsPayload {
  versions: PolicyVersion[];
  businesses: BusinessRow[];
  businessTotal?: number;
  businessLimit?: number;
  businessOffset?: number;
  error?: string;
}

const BUSINESS_PAGE_SIZE = 25;

const STATUS_LABELS: Record<PolicyStatus, string> = {
  draft: "پیش‌نویس",
  active: "فعال",
  retired: "بازنشسته",
};

const STATUS_CLASSES: Record<PolicyStatus, string> = {
  draft: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  active: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  retired: "border-border bg-muted text-muted-foreground",
};

const EMPTY_CREATE = { version: "", status: "draft" as "draft" | "active", note: "", snapshot: "{}" };

function versionErrorText(code: string, status: number): string {
  switch (code) {
    case "policy_version_conflict":
      return "این نسخهٔ سیاست هم‌زمان ثبت یا تغییر کرده است؛ فهرست تازه بارگذاری شد. دوباره بررسی کنید.";
    case "policy_version_not_found":
      return "نسخهٔ سیاست پیدا نشد.";
    case "invalid_policy_version":
      return "شمارهٔ نسخهٔ سیاست باید عدد صحیح بین ۱ تا ۱٬۰۰۰٬۰۰۰ باشد.";
    case "invalid_policy_status":
      return "وضعیت نسخهٔ سیاست معتبر نیست.";
    case "invalid_policy_snapshot":
      return "اسنپ‌شات سیاست باید یک شیء JSON کمتر از ۳۲ کیلوبایت باشد.";
    case "invalid_note":
      return "یادداشت حداکثر ۱٬۰۰۰ نویسه است.";
    case "invalid_expected_status":
      return "وضعیت مبنای نسخهٔ سیاست نامعتبر است؛ فهرست را دوباره بارگذاری کنید.";
    default:
      if (status === 403) return "دسترسی مدیریت صورت‌حساب و ورود دوبارهٔ تازه لازم است.";
      if (status === 401) return "ورود دوباره لازم است.";
      return "عملیات نسخهٔ سیاست انجام نشد.";
  }
}

function enrollmentErrorText(code: string, status: number): string {
  switch (code) {
    case "policy_enrollment_conflict":
      return "ثبت‌نام این کسب‌وکار هم‌زمان تغییر کرده است؛ وضعیت تازه بارگذاری شد. دوباره بررسی و ثبت کنید.";
    case "business_not_found":
      return "کسب‌وکار پیدا نشد.";
    case "policy_version_not_found":
      return "نسخهٔ سیاست انتخاب‌شده وجود ندارد.";
    case "policy_version_not_active":
      return "ثبت‌نام فقط روی نسخهٔ سیاست فعال ممکن است.";
    case "invalid_policy_version":
      return "نسخهٔ سیاست انتخاب‌شده معتبر نیست.";
    case "invalid_expected_version":
      return "نسخهٔ مبنای ثبت‌نام نامعتبر است؛ فهرست را دوباره بارگذاری کنید.";
    case "invalid_note":
      return "یادداشت ثبت‌نام حداکثر ۵۰۰ نویسه است.";
    case "invalid_independent_apps":
      return "وضعیت برنامه‌های مستقل نامعتبر است.";
    default:
      if (status === 403) return "دسترسی مدیریت صورت‌حساب و ورود دوبارهٔ تازه لازم است.";
      if (status === 401) return "ورود دوباره لازم است.";
      return "ثبت‌نام سیاست انجام نشد.";
  }
}

function parseVersionNumber(value: string): number | null {
  const normalized = toLatinDigits(value.trim());
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 1_000_000 ? parsed : null;
}

export function PolicyVersionsCard() {
  const can = useCan();
  const canManage = can("billing.manage");
  const [versions, setVersions] = useState<PolicyVersion[] | null>(null);
  const [businesses, setBusinesses] = useState<BusinessRow[]>([]);
  const [businessTotal, setBusinessTotal] = useState(0);
  const [businessPageLimit, setBusinessPageLimit] = useState(BUSINESS_PAGE_SIZE);
  const [businessQueryInput, setBusinessQueryInput] = useState("");
  const [businessQuery, setBusinessQuery] = useState("");
  const [businessOffset, setBusinessOffset] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedBusiness, setSelectedBusiness] = useState<BusinessRow | null>(null);

  const [createVersion, setCreateVersion] = useState(EMPTY_CREATE.version);
  const [createStatus, setCreateStatus] = useState<"draft" | "active">(EMPTY_CREATE.status);
  const [createNote, setCreateNote] = useState(EMPTY_CREATE.note);
  const [createSnapshot, setCreateSnapshot] = useState(EMPTY_CREATE.snapshot);
  const [createBaseline, setCreateBaseline] = useState(() => JSON.stringify(EMPTY_CREATE));
  const createState = JSON.stringify({
    version: createVersion,
    status: createStatus,
    note: createNote,
    snapshot: createSnapshot,
  });
  useUnsavedForm(canManage && createState !== createBaseline);

  const [enrollVersion, setEnrollVersion] = useState("");
  const [enrollNote, setEnrollNote] = useState("");
  const [enrollIndependent, setEnrollIndependent] = useState(false);
  const [enrollBaseline, setEnrollBaseline] = useState(
    () => JSON.stringify({ policyVersion: "", note: "", independentApps: false }),
  );
  const [enrollExpected, setEnrollExpected] = useState<{
    policyVersion: number;
    enrolledAt: string | null;
  }>({ policyVersion: 0, enrolledAt: null });
  const enrollState = JSON.stringify({
    policyVersion: enrollVersion,
    note: enrollNote,
    independentApps: enrollIndependent,
  });
  useUnsavedForm(canManage && selectedBusiness !== null && enrollState !== enrollBaseline);

  const refresh = useCallback(() => setReloadNonce((nonce) => nonce + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoadError("");
    const params = new URLSearchParams();
    params.set("limit", String(BUSINESS_PAGE_SIZE));
    params.set("offset", String(businessOffset));
    if (businessQuery) params.set("q", businessQuery);
    void (async () => {
      const result = await api<PolicyVersionsPayload>(
        `/api/platform/billing/policy-versions?${params.toString()}`,
      );
      if (cancelled) return;
      if (result.ok) {
        const rows = result.data.businesses ?? [];
        setVersions(result.data.versions ?? []);
        setBusinesses(rows);
        setBusinessTotal(result.data.businessTotal ?? rows.length);
        setBusinessPageLimit(result.data.businessLimit ?? BUSINESS_PAGE_SIZE);
        setSelectedBusiness((current) =>
          current ? (rows.find((business) => business.id === current.id) ?? current) : current,
        );
      } else {
        setVersions((current) => current ?? []);
        setLoadError("بارگذاری سیاست‌های تجاری ممکن نشد.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [businessOffset, businessQuery, reloadNonce]);

  const resetCreate = useCallback(() => {
    setCreateVersion(EMPTY_CREATE.version);
    setCreateStatus(EMPTY_CREATE.status);
    setCreateNote(EMPTY_CREATE.note);
    setCreateSnapshot(EMPTY_CREATE.snapshot);
    setCreateBaseline(JSON.stringify(EMPTY_CREATE));
  }, []);

  const activeVersions = useMemo(
    () => (versions ?? []).filter((version) => version.status === "active"),
    [versions],
  );
  const suggestedVersion = useMemo(() => {
    const max = (versions ?? []).reduce((highest, version) => Math.max(highest, version.version), 0);
    return max + 1;
  }, [versions]);

  const businessOptions = useMemo(() => {
    if (!selectedBusiness || businesses.some((business) => business.id === selectedBusiness.id)) {
      return businesses;
    }
    return [selectedBusiness, ...businesses];
  }, [businesses, selectedBusiness]);

  const seedEnrollment = useCallback(
    (business: BusinessRow) => {
      const current = business.enrollment;
      const currentIsActive =
        current !== null &&
        activeVersions.some((version) => version.version === current.policyVersion);
      const next = {
        policyVersion: currentIsActive
          ? String(current?.policyVersion ?? "")
          : String(activeVersions[0]?.version ?? ""),
        note: current?.note ?? "",
        independentApps: current?.independentApps ?? false,
      };
      setSelectedBusiness(business);
      setEnrollVersion(next.policyVersion);
      setEnrollNote(next.note);
      setEnrollIndependent(next.independentApps);
      setEnrollBaseline(JSON.stringify(next));
      setEnrollExpected({
        policyVersion: current?.policyVersion ?? 0,
        enrolledAt: current?.enrolledAt ?? null,
      });
    },
    [activeVersions],
  );

  function chooseBusiness(nextId: string) {
    if (nextId === (selectedBusiness?.id ?? "")) return;
    const target = businesses.find((business) => business.id === nextId) ?? null;
    if (!target) return;
    guardedNavigate(`/platform/billing?tab=policies`, () => {
      seedEnrollment(target);
    });
  }

  function submitBusinessSearch(ev: FormEvent) {
    ev.preventDefault();
    const nextQuery = businessQueryInput.trim();
    if (nextQuery === businessQuery && businessOffset === 0) {
      refresh();
      return;
    }
    setBusinessQuery(nextQuery);
    setBusinessOffset(0);
  }

  function clearBusinessSearch() {
    setBusinessQueryInput("");
    if (businessQuery === "" && businessOffset === 0) {
      refresh();
      return;
    }
    setBusinessQuery("");
    setBusinessOffset(0);
  }

  async function createPolicyVersion(ev: FormEvent) {
    ev.preventDefault();
    setError("");
    setInfo("");
    const version = parseVersionNumber(createVersion);
    if (version === null) {
      setError(versionErrorText("invalid_policy_version", 400));
      return;
    }
    let snapshot: Record<string, unknown>;
    try {
      const raw = createSnapshot.trim() === "" ? "{}" : createSnapshot;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setError(versionErrorText("invalid_policy_snapshot", 400));
        return;
      }
      snapshot = parsed as Record<string, unknown>;
    } catch {
      setError(versionErrorText("invalid_policy_snapshot", 400));
      return;
    }

    setBusy("create");
    const result = await api<{ policyVersion?: PolicyVersion; error?: string }>(
      "/api/platform/billing/policy-versions",
      {
        method: "POST",
        body: JSON.stringify({
          action: "create",
          version,
          status: createStatus,
          note: createNote.trim(),
          snapshot,
        }),
      },
    );
    setBusy(null);
    if (result.ok) {
      setInfo(`نسخهٔ سیاست ${toPersianDigits(version)} ثبت شد.`);
      resetCreate();
      refresh();
      return;
    }
    setError(versionErrorText(result.data.error ?? "", result.status));
    if (result.data.error === "policy_version_conflict") refresh();
  }

  async function transitionPolicyVersion(version: number, action: "activate" | "retire") {
    setError("");
    setInfo("");
    setBusy(`${action}:${version}`);
    const result = await api<{ policyVersion?: PolicyVersion; error?: string }>(
      "/api/platform/billing/policy-versions",
      {
        method: "POST",
        body: JSON.stringify({
          action,
          version,
          expectedStatus: action === "activate" ? "draft" : "active",
        }),
      },
    );
    setBusy(null);
    if (result.ok) {
      setInfo(
        action === "activate"
          ? `نسخهٔ سیاست ${toPersianDigits(version)} فعال شد.`
          : `نسخهٔ سیاست ${toPersianDigits(version)} بازنشسته شد.`,
      );
      refresh();
      return;
    }
    setError(versionErrorText(result.data.error ?? "", result.status));
    refresh();
  }

  async function saveEnrollment(ev: FormEvent) {
    ev.preventDefault();
    if (!selectedBusiness) return;
    setError("");
    setInfo("");
    const version = parseVersionNumber(enrollVersion);
    if (version === null) {
      setError(enrollmentErrorText("invalid_policy_version", 400));
      return;
    }
    setBusy("enroll");
    const result = await api<{
      policy?: Enrollment;
      current?: Enrollment;
      error?: string;
    }>(
      `/api/platform/billing/businesses/${encodeURIComponent(selectedBusiness.id)}/commercial-policy`,
      {
        method: "PUT",
        body: JSON.stringify({
          policyVersion: version,
          expectedPolicyVersion: enrollExpected.policyVersion,
          expectedEnrolledAt: enrollExpected.enrolledAt,
          note: enrollNote.trim(),
          independentApps: enrollIndependent,
        }),
      },
    );
    setBusy(null);
    if (result.ok && result.data.policy) {
      const saved = result.data.policy;
      const savedEnrollment: Enrollment = {
        policyVersion: saved.policyVersion,
        enrolledAt: saved.enrolledAt,
        note: saved.note,
        independentApps: saved.independentApps,
      };
      const next = {
        policyVersion: String(saved.policyVersion),
        note: saved.note,
        independentApps: saved.independentApps,
      };
      setSelectedBusiness((current) =>
        current ? { ...current, enrollment: savedEnrollment } : current,
      );
      setEnrollVersion(next.policyVersion);
      setEnrollNote(next.note);
      setEnrollIndependent(next.independentApps);
      setEnrollBaseline(JSON.stringify(next));
      setEnrollExpected({
        policyVersion: saved.policyVersion,
        enrolledAt: saved.enrolledAt,
      });
      setInfo(
        `ثبت‌نام «${selectedBusiness.name}» در نسخهٔ سیاست ${toPersianDigits(version)} ذخیره شد.`,
      );
      refresh();
      return;
    }
    setError(enrollmentErrorText(result.data.error ?? "", result.status));
    if (result.data.error === "policy_enrollment_conflict" && result.data.current) {
      const current = result.data.current;
      setSelectedBusiness((business) =>
        business ? { ...business, enrollment: current } : business,
      );
      setEnrollExpected({
        policyVersion: current.policyVersion,
        enrolledAt: current.enrolledAt,
      });
    }
    refresh();
  }

  return (
    <div className="space-y-4">
      <Card title="سیاست‌های تجاری و ثبت‌نام کسب‌وکارها">
        <InfoBox>
          نسخهٔ ۰ سیاست به‌معنای قیمت‌گذاری legacy و بدون ردیف ثبت‌نام است. نسخه‌های سیاست فقط
          افزودنی‌اند: یادداشت و اسنپ‌شات پس از ایجاد تغییر نمی‌کند و فقط گذار پیش‌نویس ← فعال ←
          بازنشسته با بررسی وضعیت هم‌زمان و ثبت در تاریخچهٔ تغییرات انجام می‌شود. ثبت‌نام کسب‌وکار
          نیز فقط روی نسخهٔ فعال و با تأیید صریح انجام می‌شود و سابقهٔ قیمت‌گذاری را بازنویسی نمی‌کند.
        </InfoBox>

        {canManage && (
          <form onSubmit={createPolicyVersion} className="mb-5 rounded-xl border border-border bg-card p-4">
            <p className="mb-3 text-sm font-semibold text-foreground">ایجاد نسخهٔ سیاست جدید</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="شمارهٔ نسخه" hint={`پیشنهاد بعدی: ${toPersianDigits(suggestedVersion)}`}>
                <PersianNumberInput
                  className={inputClass}
                  inputMode="numeric"
                  value={createVersion}
                  onChange={(event) => setCreateVersion(event.target.value)}
                  disabled={busy !== null}
                  placeholder={String(suggestedVersion)}
                />
              </Field>
              <Field label="وضعیت اولیه">
                <select
                  className={selectClass}
                  value={createStatus}
                  onChange={(event) => setCreateStatus(event.target.value as "draft" | "active")}
                  disabled={busy !== null}
                >
                  <option value="draft">پیش‌نویس</option>
                  <option value="active">فعال</option>
                </select>
              </Field>
              <Field label="یادداشت سیاست" hint="حداکثر ۱٬۰۰۰ نویسه">
                <input
                  className={inputClass}
                  value={createNote}
                  onChange={(event) => setCreateNote(event.target.value)}
                  disabled={busy !== null}
                  placeholder="مثلاً سیاست زمستان ۱۴۰۵"
                />
              </Field>
              <Field label="اسنپ‌شات JSON" hint="شیء ساده؛ پس از ایجاد تغییرپذیر نیست">
                <input
                  dir="ltr"
                  className={inputClass}
                  value={createSnapshot}
                  onChange={(event) => setCreateSnapshot(event.target.value)}
                  disabled={busy !== null}
                  placeholder="{}"
                />
              </Field>
            </div>
            <Button type="submit" disabled={busy !== null} className="mt-3">
              {busy === "create" ? (
                <Loader2Icon className="size-4 animate-spin" />
              ) : (
                <PlusIcon className="size-4" />
              )}
              ثبت نسخهٔ سیاست
            </Button>
          </form>
        )}
      </Card>

      <Card title="فهرست نسخه‌های سیاست">
        {loadError && <ErrorBox>{loadError}</ErrorBox>}
        {error && <ErrorBox>{error}</ErrorBox>}
        {info && <InfoBox>{info}</InfoBox>}
        {!versions ? (
          <SkeletonRows rows={3} />
        ) : versions.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            هنوز نسخهٔ سیاست تجاری ذخیره نشده است؛ همهٔ کسب‌وکارها روی سیاست legacy (نسخهٔ ۰)
            هستند.
          </p>
        ) : (
          <div className="space-y-2">
            {versions.map((version) => (
              <div
                key={version.version}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                    نسخهٔ {toPersianDigits(version.version)}
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASSES[version.status]}`}
                    >
                      {STATUS_LABELS[version.status]}
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {version.effectiveFrom
                      ? `اعمال از ${formatJalali(version.effectiveFrom, { withMonthName: true, withTime: true })}`
                      : "بدون تاریخ اعمال"}
                    {version.createdAt
                      ? ` · ایجاد ${formatJalali(version.createdAt, { withMonthName: true, withTime: true })}`
                      : ""}
                    {version.note ? ` · ${version.note}` : ""}
                  </p>
                  {version.snapshot && Object.keys(version.snapshot).length > 0 && (
                    <p dir="ltr" className="wrap-anywhere mt-1 font-mono text-xs text-muted-foreground">
                      {JSON.stringify(version.snapshot)}
                    </p>
                  )}
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    {version.status === "draft" && (
                      <Button
                        onClick={() => void transitionPolicyVersion(version.version, "activate")}
                        disabled={busy !== null}
                      >
                        {busy === `activate:${version.version}` ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : (
                          <CheckCircle2Icon className="size-4" />
                        )}
                        فعال‌سازی
                      </Button>
                    )}
                    {version.status === "active" && (
                      <Button
                        variant="danger"
                        onClick={() => void transitionPolicyVersion(version.version, "retire")}
                        disabled={busy !== null}
                      >
                        {busy === `retire:${version.version}` ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : null}
                        بازنشسته‌سازی
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="ثبت‌نام کسب‌وکار در نسخهٔ سیاست">
        <form onSubmit={submitBusinessSearch} className="mb-3 flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <Field label="جستجوی کسب‌وکار" hint="نام، پلن یا شناسهٔ کامل؛ حداکثر ۱۰۰ نویسه">
              <input
                className={inputClass}
                value={businessQueryInput}
                onChange={(event) => setBusinessQueryInput(event.target.value)}
                disabled={busy !== null}
                placeholder="مثلاً نام کسب‌وکار یا شناسه"
              />
            </Field>
          </div>
          <Button type="submit" variant="ghost" disabled={busy !== null}>
            جستجو
          </Button>
          {businessQuery && (
            <Button
              type="button"
              variant="ghost"
              onClick={clearBusinessSearch}
              disabled={busy !== null}
            >
              پاک‌کردن جستجو
            </Button>
          )}
        </form>

        <p className="mb-2 text-xs text-muted-foreground">
          {businessTotal === 0
            ? "کسب‌وکاری با این جستجو پیدا نشد."
            : `نمایش ${toPersianDigits(businessOffset + 1)} تا ${toPersianDigits(
                Math.min(businessOffset + businesses.length, businessTotal),
              )} از ${toPersianDigits(businessTotal)} کسب‌وکار${
                businessQuery ? ` برای «${businessQuery}»` : ""
              }.`}
        </p>

        <Field label="کسب‌وکار">
          <select
            className={selectClass}
            value={selectedBusiness?.id ?? ""}
            onChange={(event) => chooseBusiness(event.target.value)}
            disabled={busy !== null || businessOptions.length === 0}
          >
            <option value="">— انتخاب کسب‌وکار —</option>
            {businessOptions.map((business) => (
              <option key={business.id} value={business.id}>
                {business.name} ({business.planKey}) —{" "}
                {business.enrollment
                  ? `نسخهٔ ${business.enrollment.policyVersion}`
                  : "legacy / بدون ثبت‌نام"}
              </option>
            ))}
          </select>
        </Field>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={busy !== null || businessOffset === 0}
            onClick={() => setBusinessOffset(Math.max(0, businessOffset - businessPageLimit))}
          >
            صفحهٔ قبل
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy !== null || businessOffset + businessPageLimit >= businessTotal}
            onClick={() => setBusinessOffset(businessOffset + businessPageLimit)}
          >
            صفحهٔ بعد
          </Button>
          <span className="text-xs text-muted-foreground">
            اندازهٔ صفحه: {toPersianDigits(businessPageLimit)} کسب‌وکار
          </span>
        </div>

        {selectedBusiness && (
          <div className="mt-4 space-y-3">
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
              <p className="flex items-center gap-2 font-medium text-foreground">
                <ShieldCheckIcon className="size-4" />
                وضعیت فعلی:{" "}
                {selectedBusiness.enrollment
                  ? `ثبت‌نام در نسخهٔ ${toPersianDigits(selectedBusiness.enrollment.policyVersion)}`
                  : "legacy (نسخهٔ ۰، بدون ثبت‌نام)"}
              </p>
              {selectedBusiness.enrollment && (
                <p className="mt-1 text-xs">
                  {selectedBusiness.enrollment.enrolledAt
                    ? `زمان ثبت‌نام: ${formatJalali(selectedBusiness.enrollment.enrolledAt, { withMonthName: true, withTime: true })}`
                    : ""}
                  {" · "}
                  برنامه‌های مستقل: {selectedBusiness.enrollment.independentApps ? "فعال" : "غیرفعال"}
                  {selectedBusiness.enrollment.note ? ` · ${selectedBusiness.enrollment.note}` : ""}
                </p>
              )}
            </div>

            {canManage ? (
              <form onSubmit={saveEnrollment} className="rounded-xl border border-border bg-card p-4">
                {activeVersions.length === 0 && (
                  <InfoBox>
                    هیچ نسخهٔ سیاست فعالی وجود ندارد؛ ابتدا یک نسخه را ایجاد و فعال کنید.
                  </InfoBox>
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="نسخهٔ سیاست فعال">
                    <select
                      className={selectClass}
                      value={enrollVersion}
                      onChange={(event) => setEnrollVersion(event.target.value)}
                      disabled={busy !== null || activeVersions.length === 0}
                    >
                      <option value="">— انتخاب نسخهٔ فعال —</option>
                      {activeVersions.map((version) => (
                        <option key={version.version} value={String(version.version)}>
                          نسخهٔ {version.version}
                          {version.note ? ` — ${version.note}` : ""}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="یادداشت ثبت‌نام" hint="حداکثر ۵۰۰ نویسه">
                    <input
                      className={inputClass}
                      value={enrollNote}
                      onChange={(event) => setEnrollNote(event.target.value)}
                      disabled={busy !== null}
                      placeholder="دلیل یا مرجع تصمیم"
                    />
                  </Field>
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={enrollIndependent}
                        onChange={(event) => setEnrollIndependent(event.target.checked)}
                        disabled={busy !== null}
                      />
                      برنامه‌های مستقل فعال باشد
                    </label>
                  </div>
                </div>
                <Button
                  type="submit"
                  className="mt-3"
                  disabled={busy !== null || activeVersions.length === 0 || !enrollVersion}
                >
                  {busy === "enroll" ? <Loader2Icon className="size-4 animate-spin" /> : null}
                  ذخیرهٔ ثبت‌نام سیاست
                </Button>
                <p className="mt-2 text-xs text-muted-foreground">
                  تغییر ثبت‌نام فقط از لحظهٔ ذخیره برای کسب‌وکار انتخاب‌شده اعمال می‌شود و فاکتورهای
                  قبلی را تغییر نمی‌دهد.
                </p>
              </form>
            ) : (
              <InfoBox>برای تغییر ثبت‌نام، دسترسی مدیریت صورت‌حساب لازم است.</InfoBox>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
