"use client";

/**
 * Issue #903 §3/§8 — the Superadmin's per-business policy, restore-approval
 * and custody console panels.
 *
 * These three controls already existed as routes (`…/backups/policy`,
 * `…/backups/approvals`, `…/backups/custody`) but had no surface, so an
 * operator could not use the override envelope, grant a restore consent or
 * rotate/unlock a business's custody key from the console at all. Each panel
 * talks only to those routes; none invents a second pipeline or touches another
 * business's rows.
 *
 * Every mutation is sensitive enough to answer `403 recent_auth_required` on a
 * stale session. The shared step-up panel replays the exact action after the
 * platform realm re-verifies the operator, rather than asking them to start
 * over and retype a policy.
 */
import { useCallback, useEffect, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { SectionCard, LoadingSkeleton, EmptyState } from "@/app/dashboard/page-chrome";
import { DataTable, DataTableHead, DataTableBody, DataTableRow, Th, Td } from "@/app/dashboard/data-table";
import {
  Button,
  ErrorBox,
  Field,
  InfoBox,
  api,
  errorMessage,
  fmtDate,
  inputClass,
  selectClass,
  useCan,
} from "../../../ui";

// ---------------------------------------------------------------------------
// Shared step-up form (platform realm)
// ---------------------------------------------------------------------------

type StepUpRetry = () => Promise<void>;

function useStepUp() {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<StepUpRetry | null>(null);

  const request = useCallback((retry: StepUpRetry) => {
    setPending(() => retry);
    setOpen(true);
  }, []);
  const cancel = useCallback(() => {
    setOpen(false);
    setPending(null);
  }, []);
  const verified = useCallback(async () => {
    const retry = pending;
    setOpen(false);
    setPending(null);
    if (retry) await retry();
  }, [pending]);

  return { open, request, cancel, verified };
}

function PlatformStepUpPanel({
  onVerified,
  onCancel,
}: {
  onVerified: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<"totp" | "sms_otp">("totp");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!password && !code.trim()) {
      setError("رمز عبور یا کد دومرحله‌ای را وارد کنید.");
      return;
    }
    setBusy(true);
    const body = password
      ? { password }
      : { code: code.trim(), method };
    const res = await api<{ error?: string }>("/api/platform/auth/step-up", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!res.ok) {
      setError(
        res.data.error === "account_locked"
          ? "حساب موقتاً قفل شده است؛ کمی بعد دوباره تلاش کنید."
          : res.data.error === "rate_limited"
            ? "تعداد تلاش‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید."
            : "تأیید مجدد هویت ناموفق بود؛ رمز عبور یا کد دومرحله‌ای را بررسی کنید.",
      );
      return;
    }
    setPassword("");
    setCode("");
    onVerified();
  }

  return (
    <form
      onSubmit={submit}
      className="mb-4 space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4"
    >
      <div>
        <p className="text-sm font-semibold">تأیید مجدد هویت</p>
        <p className="mt-1 text-xs text-muted-foreground">
          این عملیات حساس است. هویت خود را تأیید کنید تا همان درخواست دوباره اجرا شود.
        </p>
      </div>
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="رمز عبور فعلی">
          <input
            type="password"
            dir="ltr"
            autoComplete="current-password"
            value={password}
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="یا کد دومرحله‌ای">
          <input
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            disabled={busy || password.length > 0}
            onChange={(e) => setCode(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field label="روش کد دومرحله‌ای">
        <select
          className={selectClass}
          value={method}
          disabled={busy || password.length > 0}
          onChange={(e) => setMethod(e.target.value === "sms_otp" ? "sms_otp" : "totp")}
        >
          <option value="totp">برنامهٔ احرازکننده</option>
          <option value="sms_otp">کد پیامکی</option>
        </select>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || (!password && !code.trim())}>
          {busy ? "در حال تأیید…" : "تأیید و ادامه"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          انصراف
        </Button>
      </div>
    </form>
  );
}

function isRecentAuthRequired(status: number, data: { error?: string }): boolean {
  return status === 403 && data.error === "recent_auth_required";
}

function domainError(
  code: string | undefined,
  labels: Record<string, string>,
  fallback: string,
): string {
  if (code && labels[code]) return labels[code];
  if (code) {
    const shared = errorMessage(code);
    if (shared !== platformUnknown()) return shared;
  }
  return fallback;
}

function platformUnknown(): string {
  return "خطای غیرمنتظره. دوباره تلاش کنید.";
}

// ---------------------------------------------------------------------------
// Policy override
// ---------------------------------------------------------------------------

interface PolicyView {
  intervalHours: number;
  retentionDays: number;
  maxRetentionDays: number;
  keepCount: number;
  protectedCopies: number;
  override: boolean;
  source: string;
  managedCloud: boolean;
  requireRestoreApproval: boolean;
  planKey?: string | null;
}

interface PolicyResponse {
  policy: PolicyView;
  fleet: PolicyView;
  error?: string;
}

type NumericField = "intervalHours" | "retentionDays" | "keepCount" | "protectedCopies";

const POLICY_FIELDS: {
  key: NumericField;
  label: string;
  min: number;
  max: number;
  hint: (fleet: PolicyView) => string;
}[] = [
  {
    key: "intervalHours",
    label: "فاصلهٔ پشتیبان‌گیری (ساعت)",
    min: 1,
    max: 24,
    hint: (fleet) =>
      `پیش‌فرض ناوگان: هر ${toPersianDigits(String(fleet.intervalHours))} ساعت. مقادیر مجاز: ۱، ۲، ۳، ۴، ۶، ۸، ۱۲ یا ۲۴.`,
  },
  {
    key: "retentionDays",
    label: "نگهداری (روز)",
    min: 1,
    max: 3650,
    hint: (fleet) =>
      `پیش‌فرض ناوگان: ${toPersianDigits(String(fleet.retentionDays))} روز، سقف ${toPersianDigits(String(fleet.maxRetentionDays))} روز.`,
  },
  {
    key: "keepCount",
    label: "تعداد نسخهٔ ابری",
    min: 1,
    max: 500,
    hint: (fleet) => `پیش‌فرض ناوگان: ${toPersianDigits(String(fleet.keepCount))} نسخه.`,
  },
  {
    key: "protectedCopies",
    label: "نسخه‌های محافظت‌شدهٔ بازیابی",
    min: 0,
    max: 10,
    hint: (fleet) =>
      `پیش‌فرض ناوگان: ${toPersianDigits(String(fleet.protectedCopies))} نسخه که حذف نمی‌تواند از آن‌ها پایین‌تر برود.`,
  },
];

const POLICY_ERROR_LABELS: Record<string, string> = {
  bad_request: "درخواست نامعتبر است.",
  unknown_field: "فیلد ناشناخته در درخواست وجود دارد.",
  invalid_intervalHours: "فاصلهٔ پشتیبان‌گیری باید یکی از مقادیر مجاز باشد.",
  invalid_retentionDays: "مدت نگهداری باید عددی بین ۱ تا ۳۶۵۰ روز باشد.",
  invalid_keepCount: "تعداد نسخهٔ ابری باید عددی بین ۱ تا ۵۰۰ باشد.",
  invalid_protectedCopies: "تعداد نسخه‌های محافظت‌شده باید بین ۰ تا ۱۰ باشد.",
  invalid_maxArtifactBytes: "سقف حجم نسخه معتبر نیست.",
  invalid_requireRestoreApproval: "مقدار تأیید بازگردانی معتبر نیست.",
  invalid_note: "دلیل باید حداکثر ۵۰۰ نویسه باشد.",
  recent_auth_required: "برای انجام این تغییر امنیتی، ابتدا هویت خود را مجدداً تأیید کنید.",
};

function policySourceLabel(policy: PolicyView): string {
  if (policy.override) return "بازنویسی این کسب‌وکار";
  if (policy.planKey) return `طرح ${policy.planKey}`;
  return policy.source === "managed" ? "سیاست سراسری سکو" : "پیش‌فرض ایمن دستگاه";
}

export function PolicyOverrideCard({ id, onChanged }: { id: string; onChanged: () => void }) {
  const can = useCan();
  const canManage = can("tenant_backup.policy");
  const [data, setData] = useState<PolicyResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<Record<NumericField, string>>>({});
  const [requireApproval, setRequireApproval] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const stepUp = useStepUp();

  const load = useCallback(async () => {
    if (!canManage) return;
    const res = await api<PolicyResponse>(`/api/platform/businesses/${id}/backups/policy`);
    if (!res.ok || !res.data.policy || !res.data.fleet) {
      setLoadError(
        domainError(res.data.error, POLICY_ERROR_LABELS, "خواندن سیاست این کسب‌وکار ناموفق بود."),
      );
      return;
    }
    setData(res.data);
    setRequireApproval(res.data.policy.requireRestoreApproval);
    setLoadError(null);
  }, [canManage, id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(): Promise<void> {
    const body: Record<string, unknown> = { requireRestoreApproval: requireApproval };
    for (const field of POLICY_FIELDS) {
      const raw = (draft[field.key] ?? "").trim();
      if (raw === "") continue;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < field.min || parsed > field.max) {
        setError(`مقدار «${field.label}» معتبر نیست.`);
        return;
      }
      body[field.key] = parsed;
    }
    if (note.trim() !== "") body.note = note.trim();

    setBusy("save");
    setError(null);
    setNotice(null);
    const res = await api<PolicyResponse>(`/api/platform/businesses/${id}/backups/policy`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    setBusy(null);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => save());
        return;
      }
      setError(
        domainError(res.data.error, POLICY_ERROR_LABELS, "ذخیرهٔ بازنویسی سیاست ناموفق بود."),
      );
      return;
    }
    setDraft({});
    setNote("");
    setNotice("بازنویسی سیاست این کسب‌وکار ذخیره شد؛ اجرای بعدی از مقادیر مؤثر جدید استفاده می‌کند.");
    await load();
    onChanged();
  }

  async function clearOverride(): Promise<void> {
    setBusy("clear");
    setError(null);
    setNotice(null);
    const res = await api<PolicyResponse>(`/api/platform/businesses/${id}/backups/policy`, {
      method: "DELETE",
    });
    setBusy(null);
    setConfirmingClear(false);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => clearOverride());
        return;
      }
      setError(
        domainError(res.data.error, POLICY_ERROR_LABELS, "حذف بازنویسی سیاست ناموفق بود."),
      );
      return;
    }
    setDraft({});
    setNote("");
    setNotice("بازنویسی حذف شد و این کسب‌وکار به سیاست ناوگان/طرح خود برگشت.");
    await load();
    onChanged();
  }

  if (!canManage) {
    return (
      <SectionCard title="سیاست پشتیبان‌گیری این کسب‌وکار">
        <InfoBox>
          برای مشاهده یا ویرایش بازنویسی سیاست این کسب‌وکار، دسترسی «تعیین سیاست پشتیبان‌گیری یک
          کسب‌وکار» لازم است.
        </InfoBox>
      </SectionCard>
    );
  }

  return (
    <SectionCard
      title="سیاست پشتیبان‌گیری این کسب‌وکار"
      description="سیاست مؤثر از ناوگان، طرح و بازنویسی همین کسب‌وکار ساخته می‌شود. مقدار خالی یعنی ارث‌بری؛ برای حذف کامل بازنویسی از دکمهٔ بازگشت به سیاست ناوگان استفاده کنید."
    >
      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      {loadError ? <ErrorBox>{loadError}</ErrorBox> : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {notice ? <InfoBox>{notice}</InfoBox> : null}
      {!data ? (
        loadError ? null : <LoadingSkeleton rows={3} />
      ) : (
        <div className="space-y-4">
          <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">فاصلهٔ مؤثر:</dt>
              <dd>هر {toPersianDigits(String(data.policy.intervalHours))} ساعت</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">نگهداری مؤثر:</dt>
              <dd>{toPersianDigits(String(data.policy.retentionDays))} روز</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">نسخهٔ ابری مؤثر:</dt>
              <dd>{toPersianDigits(String(data.policy.keepCount))} نسخه</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">نسخه‌های محافظت‌شده:</dt>
              <dd>{toPersianDigits(String(data.policy.protectedCopies))} نسخه</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">منبع سیاست:</dt>
              <dd>{policySourceLabel(data.policy)}</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">تأیید بازگردانی:</dt>
              <dd>{data.policy.requireRestoreApproval ? "لازم است" : "لازم نیست"}</dd>
            </div>
          </dl>

          <div className="grid gap-3 sm:grid-cols-2">
            {POLICY_FIELDS.map((field) => (
              <Field key={field.key} label={field.label}>
                <input
                  className={inputClass}
                  inputMode="numeric"
                  dir="ltr"
                  placeholder="ارث‌بری از سیاست بالادست"
                  value={draft[field.key] ?? ""}
                  disabled={busy !== null}
                  onChange={(e) => setDraft({ ...draft, [field.key]: e.target.value })}
                />
                <span className="mt-1 block text-xs text-muted-foreground">
                  {field.hint(data.fleet)}
                </span>
              </Field>
            ))}
          </div>

          <Field label="دلیل بازنویسی (برای ممیزی)">
            <input
              className={inputClass}
              maxLength={500}
              value={note}
              disabled={busy !== null}
              onChange={(e) => setNote(e.target.value)}
              placeholder="مثلاً: قرارداد با نیاز ۹۰ روزه نگهداری"
            />
          </Field>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={requireApproval}
              disabled={busy !== null}
              onChange={(e) => setRequireApproval(e.target.checked)}
            />
            <span>
              بازگردانی این کسب‌وکار نیازمند تأیید صریح سوپرادمین باشد
              <span className="mt-0.5 block text-xs text-muted-foreground">
                وقتی فعال است، بازگردانی فقط با تأیید زمان‌دار و یک‌بارمصرفِ همین صفحه برای نسخهٔ
                مشخص انجام می‌شود.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={busy !== null}>
              {busy === "save" ? "در حال ذخیره…" : "ذخیرهٔ بازنویسی سیاست"}
            </Button>
            {data.policy.override ? (
              confirmingClear ? (
                <>
                  <Button
                    variant="danger"
                    onClick={() => void clearOverride()}
                    disabled={busy !== null}
                  >
                    {busy === "clear" ? "در حال حذف…" : "تأیید حذف بازنویسی"}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmingClear(false)}
                    disabled={busy !== null}
                  >
                    انصراف
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => setConfirmingClear(true)}
                  disabled={busy !== null}
                >
                  حذف بازنویسی و بازگشت به سیاست ناوگان
                </Button>
              )
            ) : null}
          </div>
        </div>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------
// Restore approvals
// ---------------------------------------------------------------------------

interface RestoreApprovalView {
  id: string;
  artifactRef: string;
  approvedBy: string | null;
  approvedAt: string;
  expiresAt: string;
  consumedAt: string | null;
  note: string;
}

const APPROVAL_ERROR_LABELS: Record<string, string> = {
  bad_request: "شناسهٔ نسخه را وارد کنید.",
  invalid_note: "یادداشت باید حداکثر ۵۰۰ نویسه باشد.",
  artifact_not_found: "نسخه‌ای با این شناسه متعلق به این کسب‌وکار پیدا نشد.",
  approval_not_revocable: "این تأیید مصرف شده یا دیگر قابل لغو نیست.",
  recent_auth_required: "برای انجام این تغییر امنیتی، ابتدا هویت خود را مجدداً تأیید کنید.",
};

function approvalStatus(approval: RestoreApprovalView, now: number): string {
  if (approval.consumedAt) return "مصرف‌شده";
  if (new Date(approval.expiresAt).getTime() <= now) return "منقضی";
  return "فعال";
}

export function RestoreApprovalsCard({
  id,
  artifactRefs,
}: {
  id: string;
  artifactRefs: string[];
}) {
  const can = useCan();
  const canManage = can("tenant_backup.restore");
  const [approvals, setApprovals] = useState<RestoreApprovalView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ref, setRef] = useState("");
  const [ttlMinutes, setTtlMinutes] = useState("1440");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"grant" | string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const stepUp = useStepUp();

  const load = useCallback(async () => {
    if (!canManage) return;
    const res = await api<{ approvals: RestoreApprovalView[]; error?: string }>(
      `/api/platform/businesses/${id}/backups/approvals`,
    );
    if (!res.ok) {
      setLoadError(
        domainError(res.data.error, APPROVAL_ERROR_LABELS, "خواندن تأییدهای بازگردانی ناموفق بود."),
      );
      return;
    }
    setApprovals(res.data.approvals ?? []);
    setLoadError(null);
  }, [canManage, id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function grant(): Promise<void> {
    const trimmedRef = ref.trim();
    if (!trimmedRef) {
      setError("شناسهٔ نسخه را وارد کنید.");
      return;
    }
    const ttl = Number(ttlMinutes);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 7 * 24 * 60) {
      setError("مدت اعتبار باید عددی بین ۱ تا ۱۰۰۸۰ دقیقه (یک هفته) باشد.");
      return;
    }
    setBusy("grant");
    setError(null);
    setNotice(null);
    const body: Record<string, unknown> = { ref: trimmedRef, ttlMinutes: ttl };
    if (note.trim()) body.note = note.trim();
    const res = await api<{ approval?: RestoreApprovalView; error?: string }>(
      `/api/platform/businesses/${id}/backups/approvals`,
      { method: "POST", body: JSON.stringify(body) },
    );
    setBusy(null);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => grant());
        return;
      }
      setError(
        domainError(res.data.error, APPROVAL_ERROR_LABELS, "صدور تأیید بازگردانی ناموفق بود."),
      );
      return;
    }
    setRef("");
    setNote("");
    setTtlMinutes("1440");
    setNotice("تأیید بازگردانی برای این نسخه صادر شد؛ یک‌بارمصرف و محدود به پنجرهٔ تعیین‌شده است.");
    await load();
  }

  async function revoke(approvalId: string): Promise<void> {
    setBusy(approvalId);
    setError(null);
    setNotice(null);
    const res = await api<{ error?: string }>(
      `/api/platform/businesses/${id}/backups/approvals?approvalId=${encodeURIComponent(approvalId)}`,
      { method: "DELETE" },
    );
    setBusy(null);
    setConfirmRevoke(null);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => revoke(approvalId));
        return;
      }
      setError(
        domainError(res.data.error, APPROVAL_ERROR_LABELS, "لغو تأیید بازگردانی ناموفق بود."),
      );
      return;
    }
    setNotice("تأیید بازگردانی لغو شد.");
    await load();
  }

  if (!canManage) {
    return (
      <SectionCard title="تأییدهای بازگردانی">
        <InfoBox>
          صدور یا لغو تأیید بازگردانی به دسترسی «بازگردانی داده یک کسب‌وکار» نیاز دارد.
        </InfoBox>
      </SectionCard>
    );
  }

  const now = Date.now();

  return (
    <SectionCard
      title="تأییدهای بازگردانی"
      description="هر تأیید فقط برای یک نسخهٔ مشخص، یک‌بارمصرف و تا پایان پنجرهٔ زمانی معتبر است. این کنترل تنها وقتی اعمال می‌شود که «نیاز به تأیید بازگردانی» برای کسب‌وکار روشن باشد."
    >
      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      {loadError ? <ErrorBox>{loadError}</ErrorBox> : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {notice ? <InfoBox>{notice}</InfoBox> : null}

      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Field label="شناسهٔ نسخه">
          <input
            className={inputClass}
            dir="ltr"
            list={`approval-refs-${id}`}
            value={ref}
            disabled={busy !== null}
            onChange={(e) => setRef(e.target.value)}
            placeholder="ref نسخهٔ آمادهٔ همین کسب‌وکار"
          />
          <datalist id={`approval-refs-${id}`}>
            {artifactRefs.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </Field>
        <Field label="مدت اعتبار (دقیقه)">
          <input
            className={inputClass}
            dir="ltr"
            inputMode="numeric"
            value={ttlMinutes}
            disabled={busy !== null}
            onChange={(e) => setTtlMinutes(e.target.value)}
          />
          <span className="mt-1 block text-xs text-muted-foreground">
            حداکثر {toPersianDigits(String(7 * 24 * 60))} دقیقه (یک هفته)
          </span>
        </Field>
        <Field label="یادداشت (اختیاری)">
          <input
            className={inputClass}
            maxLength={500}
            value={note}
            disabled={busy !== null}
            onChange={(e) => setNote(e.target.value)}
            placeholder="مثلاً: درخواست کتبی مالک"
          />
        </Field>
      </div>
      <div className="mb-4">
        <Button onClick={() => void grant()} disabled={busy !== null}>
          {busy === "grant" ? "در حال صدور…" : "صدور تأیید بازگردانی"}
        </Button>
      </div>

      {!approvals ? (
        loadError ? null : <LoadingSkeleton rows={2} />
      ) : approvals.length === 0 ? (
        <EmptyState title="تأیید بازگردانی‌ای ثبت نشده است">
          اگر این کسب‌وکار تأیید بازگردانی را روشن کرده باشد، پیش از هر بازگردانی باید از همین
          بخش تأیید زمان‌دار صادر شود.
        </EmptyState>
      ) : (
        <DataTable caption="تأییدهای بازگردانی کسب‌وکار" tableClassName="min-w-[760px]">
          <DataTableHead>
            <Th>نسخه</Th>
            <Th>وضعیت</Th>
            <Th>صادرکننده</Th>
            <Th>زمان صدور</Th>
            <Th>انقضا</Th>
            <Th>یادداشت</Th>
            <Th>عملیات</Th>
          </DataTableHead>
          <DataTableBody>
            {approvals.map((approval) => (
              <DataTableRow key={approval.id}>
                <Td>
                  <span dir="ltr" className="break-all text-xs">
                    {approval.artifactRef}
                  </span>
                </Td>
                <Td>{approvalStatus(approval, now)}</Td>
                <Td>{approval.approvedBy ?? "—"}</Td>
                <Td>{fmtDate(approval.approvedAt)}</Td>
                <Td>{fmtDate(approval.expiresAt)}</Td>
                <Td>{approval.note || "—"}</Td>
                <Td>
                  {approval.consumedAt ? (
                    <span className="text-xs text-muted-foreground">مصرف‌شده</span>
                  ) : confirmRevoke === approval.id ? (
                    <div className="flex flex-wrap gap-1">
                      <Button
                        variant="danger"
                        onClick={() => void revoke(approval.id)}
                        disabled={busy !== null}
                      >
                        {busy === approval.id ? "…" : "تأیید لغو"}
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => setConfirmRevoke(null)}
                        disabled={busy !== null}
                      >
                        انصراف
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      onClick={() => setConfirmRevoke(approval.id)}
                      disabled={busy !== null}
                    >
                      لغو تأیید
                    </Button>
                  )}
                </Td>
              </DataTableRow>
            ))}
          </DataTableBody>
        </DataTable>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------
// Custody operations
// ---------------------------------------------------------------------------

interface CustodySummaryView {
  scheme: "managed_envelope_v1" | "legacy_passphrase_v1" | "unconfigured";
  activeVersion: number | null;
  versions: {
    version: number;
    status: "active" | "retired" | "revoked";
    createdAt: string;
    retiredAt: string | null;
  }[];
  legacyArtifacts: boolean;
}

interface CustodyCoverageView {
  missingVersions: number[];
  unreadableRefs: string[];
  legacyRefs: string[];
  complete: boolean;
}

const CUSTODY_SCHEME = {
  managed_envelope_v1: "رمزنگاری مدیریت‌شده (کلید سکو)",
  legacy_passphrase_v1: "رمزنگاری قدیمی با گذرواژهٔ مالک",
  unconfigured: "کلید رمزنگاری سکو تنظیم نشده است",
};
const CUSTODY_STATUS = { active: "فعال", retired: "بازنشسته", revoked: "ابطال‌شده" };

const CUSTODY_ERROR_LABELS: Record<string, string> = {
  backup_encryption_unconfigured: "کلید رمزنگاری سکو تنظیم نشده است؛ چرخش یا ارتقا ممکن نیست.",
  artifact_not_found: "نسخه‌ای با این شناسه متعلق به این کسب‌وکار پیدا نشد.",
  artifact_already_managed: "این نسخه از قبل تحت رمزنگاری مدیریت‌شده است.",
  artifact_not_ready: "این نسخه در وضعیت آماده نیست و قابل ارتقا نیست.",
  artifact_not_local: "این نسخه روی مقصد ابری است و درجا قابل قفل‌گشایی نیست.",
  passphrase_invalid: "گذرواژهٔ مالک این نسخه را باز نمی‌کند.",
  passphrase_required: "گذرواژهٔ مالک را وارد کنید.",
  archive_unreadable: "محتوای نسخه با این کسب‌وکار یا نسخهٔ فعلی سازگار نیست.",
  unknown_action: "عملیات درخواستی شناخته نشد.",
  bad_request: "شناسهٔ نسخه را وارد کنید.",
  recent_auth_required: "برای انجام این تغییر امنیتی، ابتدا هویت خود را مجدداً تأیید کنید.",
};

export function CustodyCard({ id, onChanged }: { id: string; onChanged: () => void }) {
  const can = useCan();
  const canRotate = can("tenant_backup.policy");
  const canUnlock = can("tenant_backup.verify");
  const [data, setData] = useState<{
    custody: CustodySummaryView;
    coverage: CustodyCoverageView;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"rotate" | "unlock" | null>(null);
  const [confirmingRotate, setConfirmingRotate] = useState(false);
  const [unlockRef, setUnlockRef] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const stepUp = useStepUp();

  const load = useCallback(async () => {
    const res = await api<{
      custody: CustodySummaryView;
      coverage: CustodyCoverageView;
      error?: string;
    }>(`/api/platform/businesses/${id}/backups/custody`);
    if (!res.ok || !res.data.custody || !res.data.coverage) {
      setLoadError(
        domainError(res.data.error, CUSTODY_ERROR_LABELS, "خواندن وضعیت نگهداری کلید ناموفق بود."),
      );
      return;
    }
    setData({ custody: res.data.custody, coverage: res.data.coverage });
    setLoadError(null);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function rotate(): Promise<void> {
    setBusy("rotate");
    setError(null);
    setNotice(null);
    const res = await api<{ version?: number; error?: string }>(
      `/api/platform/businesses/${id}/backups/custody`,
      { method: "POST", body: JSON.stringify({ action: "rotate" }) },
    );
    setBusy(null);
    setConfirmingRotate(false);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => rotate());
        return;
      }
      setError(domainError(res.data.error, CUSTODY_ERROR_LABELS, "چرخش کلید ناموفق بود."));
      return;
    }
    setNotice(
      `نسل کلید ${toPersianDigits(String(res.data.version ?? ""))} ساخته شد و نسل قبلی بازنشسته شد؛ نسخه‌های قبلی همچنان با نسل خودشان باز می‌شوند.`,
    );
    await load();
    onChanged();
  }

  async function unlock(): Promise<void> {
    const ref = unlockRef.trim();
    if (!ref) {
      setError("شناسهٔ نسخهٔ قدیمی را وارد کنید.");
      return;
    }
    if (!passphrase) {
      setError("گذرواژهٔ مالک را وارد کنید.");
      return;
    }
    setBusy("unlock");
    setError(null);
    setNotice(null);
    const res = await api<{ ref?: string; keyVersion?: number; error?: string }>(
      `/api/platform/businesses/${id}/backups/custody`,
      {
        method: "POST",
        body: JSON.stringify({ action: "unlock", ref, passphrase }),
      },
    );
    setBusy(null);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        stepUp.request(() => unlock());
        return;
      }
      setPassphrase("");
      setError(
        domainError(res.data.error, CUSTODY_ERROR_LABELS, "ارتقای نسخه به رمزنگاری مدیریت‌شده ناموفق بود."),
      );
      return;
    }
    setPassphrase("");
    setUnlockRef("");
    setNotice(
      `نسخه با موفقیت به رمزنگاری مدیریت‌شده ارتقا یافت${res.data.keyVersion ? ` (نسل ${toPersianDigits(String(res.data.keyVersion))})` : ""}. گذرواژهٔ مالک ذخیره نشد.`,
    );
    await load();
    onChanged();
  }

  return (
    <SectionCard
      title="نگهداری و چرخش کلید"
      description="گزارش پوشش کلید برای نسخه‌های همین کسب‌وکار: کدام نسل‌ها در دسترس‌اند، چه نسخه‌هایی باز نمی‌شوند و کدام نسخه‌های قدیمی هنوز گذرواژهٔ مالک را لازم دارند. هیچ کلید یا نشانی ذخیره‌سازی در پاسخ بازگردانده نمی‌شود."
    >
      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      {loadError ? <ErrorBox>{loadError}</ErrorBox> : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {notice ? <InfoBox>{notice}</InfoBox> : null}
      {!data ? (
        loadError ? null : <LoadingSkeleton rows={3} />
      ) : (
        <div className="space-y-4">
          <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">طرح رمزنگاری:</dt>
              <dd>{CUSTODY_SCHEME[data.custody.scheme] ?? data.custody.scheme}</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">نسل فعال کلید:</dt>
              <dd>
                {data.custody.activeVersion === null
                  ? "بدون نسل فعال"
                  : toPersianDigits(String(data.custody.activeVersion))}
              </dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">پوشش کامل:</dt>
              <dd>{data.coverage.complete ? "بله" : "خیر"}</dd>
            </div>
            <div className="flex justify-between gap-2 sm:justify-start">
              <dt className="text-muted-foreground">نسخه‌های قدیمی با گذرواژهٔ مالک:</dt>
              <dd>{toPersianDigits(String(data.coverage.legacyRefs.length))} نسخه</dd>
            </div>
          </dl>

          {!data.coverage.complete ? (
            <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
              {data.coverage.missingVersions.length > 0 ? (
                <p>
                  نسل‌های مفقود در کلید سکو:{" "}
                  {data.coverage.missingVersions
                    .map((version) => toPersianDigits(String(version)))
                    .join("، ")}
                </p>
              ) : null}
              {data.coverage.unreadableRefs.length > 0 ? (
                <p>
                  نسخه‌های غیرقابل‌بازشدن با کلید فعلی:{" "}
                  <span dir="ltr" className="break-all">
                    {data.coverage.unreadableRefs.join(", ")}
                  </span>
                </p>
              ) : null}
              {data.coverage.legacyRefs.length > 0 ? (
                <p>
                  نسخه‌های نیازمند گذرواژهٔ مالک برای ارتقا:{" "}
                  <span dir="ltr" className="break-all">
                    {data.coverage.legacyRefs.join(", ")}
                  </span>
                </p>
              ) : null}
              {data.coverage.missingVersions.length === 0 &&
              data.coverage.unreadableRefs.length === 0 &&
              data.coverage.legacyRefs.length === 0 ? (
                <p>کلید رمزنگاری سکو در دسترس نیست.</p>
              ) : null}
            </div>
          ) : (
            <InfoBox>همهٔ نسخه‌های فعال این کسب‌وکار با کلید در دسترس سکو باز می‌شوند.</InfoBox>
          )}

          {data.custody.versions.length === 0 ? (
            <EmptyState title="هنوز نسل کلیدی ثبت نشده است">
              با نخستین نسخهٔ مدیریت‌شده یا با چرخش کلید، نسل جدید ساخته می‌شود.
            </EmptyState>
          ) : (
            <DataTable caption="نسل‌های کلید نگهداری" tableClassName="min-w-[560px]">
              <DataTableHead>
                <Th numeric>نسل</Th>
                <Th>وضعیت</Th>
                <Th>ساخت</Th>
                <Th>بازنشستگی</Th>
              </DataTableHead>
              <DataTableBody>
                {data.custody.versions.map((version) => (
                  <DataTableRow key={version.version}>
                    <Td numeric>{toPersianDigits(String(version.version))}</Td>
                    <Td>{CUSTODY_STATUS[version.status] ?? version.status}</Td>
                    <Td>{fmtDate(version.createdAt)}</Td>
                    <Td>{version.retiredAt ? fmtDate(version.retiredAt) : "—"}</Td>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          )}

          <div className="space-y-3 rounded-xl border border-border p-4">
            <p className="text-sm font-semibold">چرخش نسل کلید</p>
            <p className="text-xs text-muted-foreground">
              نسل جدید ساخته و نسل فعال قبلی بازنشسته می‌شود. هیچ نسخه‌ای بازرمزنگاری یا حذف
              نمی‌شود؛ هر نسخه با نسل خودش باز می‌ماند.
            </p>
            {canRotate ? (
              confirmingRotate ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    onClick={() => void rotate()}
                    disabled={busy !== null}
                  >
                    {busy === "rotate" ? "در حال چرخش…" : "تأیید چرخش کلید"}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmingRotate(false)}
                    disabled={busy !== null}
                  >
                    انصراف
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => setConfirmingRotate(true)}
                  disabled={busy !== null}
                >
                  چرخش نسل کلید
                </Button>
              )
            ) : (
              <p className="text-xs text-muted-foreground">
                چرخش کلید به دسترسی «تعیین سیاست پشتیبان‌گیری یک کسب‌وکار» نیاز دارد.
              </p>
            )}
          </div>

          {data.coverage.legacyRefs.length > 0 ? (
            <div className="space-y-3 rounded-xl border border-border p-4">
              <p className="text-sm font-semibold">ارتقای نسخهٔ قدیمی به رمزنگاری مدیریت‌شده</p>
              <p className="text-xs text-muted-foreground">
                گذرواژهٔ مالک فقط برای باز کردن همین نسخه استفاده می‌شود و نه ذخیره می‌شود و نه در
                ممیزی ثبت می‌شود. نسخهٔ اصلی حذف نمی‌شود.
              </p>
              {canUnlock ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="شناسهٔ نسخهٔ قدیمی">
                      <input
                        className={inputClass}
                        dir="ltr"
                        list={`custody-legacy-refs-${id}`}
                        value={unlockRef}
                        disabled={busy !== null}
                        onChange={(e) => setUnlockRef(e.target.value)}
                      />
                      <datalist id={`custody-legacy-refs-${id}`}>
                        {data.coverage.legacyRefs.map((item) => (
                          <option key={item} value={item} />
                        ))}
                      </datalist>
                    </Field>
                    <Field label="گذرواژهٔ مالک">
                      <input
                        className={inputClass}
                        type="password"
                        dir="ltr"
                        autoComplete="off"
                        value={passphrase}
                        disabled={busy !== null}
                        onChange={(e) => setPassphrase(e.target.value)}
                      />
                    </Field>
                  </div>
                  <Button onClick={() => void unlock()} disabled={busy !== null}>
                    {busy === "unlock" ? "در حال ارتقا…" : "باز کردن قفل و ارتقا"}
                  </Button>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  ارتقای نسخهٔ قدیمی به دسترسی «راستی‌آزمایی بسته‌های پشتیبان کسب‌وکار» نیاز دارد.
                </p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </SectionCard>
  );
}
