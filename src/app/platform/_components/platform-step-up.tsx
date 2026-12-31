"use client";

/**
 * Shared platform step-up prompt for sensitive Superadmin mutations
 * (#903 backup controls, #981 desktop update fleet controls).
 *
 * Sensitive mutations answer `403 recent_auth_required` on a stale session.
 * The caller queues the exact mutation; after the platform realm re-verifies
 * the operator this panel replays that same closure. Password and TOTP verify
 * directly; SMS first requests a `step_up_sms` challenge (`action: "send_sms"`)
 * and then verifies the returned code, because the step-up route only issues
 * an SMS challenge on that explicit action.
 *
 * Styling uses the V18/V19/V20 platform primitives and tokens so this surface
 * matches the rest of the super-admin console.
 */
import { useCallback, useId, useState } from "react";
import { api } from "../ui";
import { V18Alert, V18Button, V18Field, V18Panel } from "@/app/dashboard/v18/v18-ui";

type StepUpRetry = () => Promise<void>;
type StepUpMethod = "totp" | "sms_otp";

export function useStepUp() {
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

function smsErrorText(code: string | undefined): string {
  if (code === "account_locked") return "حساب موقتاً قفل شده است؛ کمی بعد دوباره تلاش کنید.";
  if (code === "rate_limited") {
    return "درخواست کد پیامکی بیش از حد مجاز بود؛ کمی بعد دوباره تلاش کنید.";
  }
  if (code === "sms_not_enrolled") {
    return "برای این حساب شمارهٔ پیامکی تأییدشده‌ای ثبت نشده است.";
  }
  if (code === "sms_dispatch_failed") {
    return "ارسال پیامک ناموفق بود؛ کمی بعد دوباره تلاش کنید یا از روش دیگر استفاده کنید.";
  }
  return "ارسال کد پیامکی ناموفق بود؛ دوباره تلاش کنید.";
}

function verifyErrorText(code: string | undefined): string {
  if (code === "account_locked") return "حساب موقتاً قفل شده است؛ کمی بعد دوباره تلاش کنید.";
  if (code === "rate_limited") {
    return "تعداد تلاش‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید.";
  }
  if (code === "missing_credentials") return "رمز عبور یا کد دومرحله‌ای را وارد کنید.";
  return "تأیید مجدد هویت ناموفق بود؛ رمز عبور یا کد دومرحله‌ای را بررسی کنید.";
}

export function PlatformStepUpPanel({
  onVerified,
  onCancel,
}: {
  onVerified: () => void;
  onCancel: () => void;
}) {
  const idBase = useId();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<StepUpMethod>("totp");
  const [busy, setBusy] = useState<"verify" | "send_sms" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sms, setSms] = useState<{ maskedPhone: string | null } | null>(null);

  async function sendSms() {
    setBusy("send_sms");
    setError(null);
    const res = await api<{ status?: string; maskedPhone?: string | null; error?: string }>(
      "/api/platform/auth/step-up",
      { method: "POST", body: JSON.stringify({ action: "send_sms" }) },
    );
    setBusy(null);
    if (!res.ok) {
      setError(smsErrorText(res.data.error));
      return;
    }
    setSms({ maskedPhone: res.data.maskedPhone ?? null });
    setCode("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const usingPassword = password.length > 0;
    if (!usingPassword && !code.trim()) {
      setError(
        method === "sms_otp" && !sms
          ? "ابتدا کد پیامکی را درخواست کنید."
          : "رمز عبور یا کد دومرحله‌ای را وارد کنید.",
      );
      return;
    }
    if (!usingPassword && method === "sms_otp" && !sms) {
      setError("ابتدا کد پیامکی را درخواست کنید.");
      return;
    }
    setBusy("verify");
    const body = usingPassword
      ? { password }
      : { code: code.trim(), method };
    const res = await api<{ error?: string }>("/api/platform/auth/step-up", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBusy(null);
    if (!res.ok) {
      setError(verifyErrorText(res.data.error));
      return;
    }
    setPassword("");
    setCode("");
    setSms(null);
    onVerified();
  }

  const smsSelected = !password && method === "sms_otp";
  const canVerify =
    busy === null &&
    ((password.length > 0) || (code.trim().length > 0 && (!smsSelected || sms !== null)));

  return (
    <V18Panel
      title="تأیید مجدد هویت"
      titleLevel="h3"
      description="این عملیات حساس است. هویت خود را تأیید کنید تا همان درخواست دوباره اجرا شود."
      className="mb-4"
    >
      <form onSubmit={submit} className="space-y-3">
        {error ? <V18Alert tone="danger" title={error} /> : null}
        {sms ? (
          <V18Alert tone="positive" title="کد پیامکی ارسال شد">
            {sms.maskedPhone ? (
              <>
                کد به شمارهٔ <bdi dir="ltr">{sms.maskedPhone}</bdi> ارسال شد؛ کد را وارد کنید.
              </>
            ) : (
              "کد پیامکی ارسال شد؛ کد را وارد کنید."
            )}
          </V18Alert>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <V18Field label="رمز عبور فعلی" htmlFor={`${idBase}-password`}>
            <input
              id={`${idBase}-password`}
              type="password"
              dir="ltr"
              autoComplete="current-password"
              value={password}
              disabled={busy !== null}
              onChange={(e) => setPassword(e.target.value)}
              className="v18-input"
            />
          </V18Field>
          <V18Field label="یا کد دومرحله‌ای" htmlFor={`${idBase}-code`}>
            <input
              id={`${idBase}-code`}
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              value={code}
              disabled={busy !== null || password.length > 0}
              onChange={(e) => setCode(e.target.value)}
              className="v18-input"
            />
          </V18Field>
        </div>
        <V18Field label="روش کد دومرحله‌ای" htmlFor={`${idBase}-method`}>
          <select
            id={`${idBase}-method`}
            className="v18-select"
            value={method}
            disabled={busy !== null || password.length > 0}
            onChange={(e) => {
              const next = e.target.value === "sms_otp" ? "sms_otp" : "totp";
              setMethod(next);
              setSms(null);
              setCode("");
              setError(null);
            }}
          >
            <option value="totp">برنامهٔ احرازکننده</option>
            <option value="sms_otp">کد پیامکی</option>
          </select>
        </V18Field>
        {smsSelected ? (
          <div className="flex flex-wrap items-center gap-2">
            <V18Button
              variant="soft"
              className="platform-touch"
              onClick={() => void sendSms()}
              busy={busy === "send_sms"}
              busyLabel="در حال ارسال…"
              disabled={busy !== null && busy !== "send_sms"}
            >
              {sms ? "ارسال دوبارهٔ کد پیامکی" : "ارسال کد پیامکی"}
            </V18Button>
            {!sms ? (
              <span className="platform-muted text-xs">برای دریافت کد، ابتدا آن را درخواست کنید.</span>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <V18Button
            type="submit"
            variant="primary"
            className="platform-touch"
            busy={busy === "verify"}
            busyLabel="در حال تأیید…"
            disabled={!canVerify}
          >
            تأیید و ادامه
          </V18Button>
          <V18Button variant="ghost" className="platform-touch" onClick={onCancel} disabled={busy !== null}>
            انصراف
          </V18Button>
        </div>
      </form>
    </V18Panel>
  );
}
