"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FormLoadingSkeleton } from "@/components/form-loading-skeleton";
import {
  ErrorBox,
  Field,
  InfoBox,
  PrimaryButton,
  api,
  errorMessage,
  inputClass,
} from "@/app/dashboard/ui";
import {
  MfaStep,
  TENANT_MFA_THEME,
  type MfaMethod,
} from "@/components/auth/mfa-step";
import { roleLabel } from "@/lib/role-labels";
import { toLatinDigits } from "@/lib/digits";
import { isValidPin } from "@/lib/pin-policy";

interface Preview {
  businessName: string;
  fullName: string;
  role: string;
  maskedPhone: string;
  pinRequired: boolean;
  passwordRequired: boolean;
  expiresAt: string;
}

const INVITE_ERRORS: Record<string, string> = {
  invalid_invitation: "این لینک دعوت معتبر نیست.",
  invitation_expired: "این دعوت منقضی شده است؛ از مدیر بخواهید دعوت را دوباره ارسال کند.",
  invitation_revoked: "این دعوت لغو شده است.",
  invitation_accepted: "این دعوت قبلاً استفاده شده است.",
  invalid_code: "کد واردشده نامعتبر یا منقضی است.",
  rate_limited: "تعداد درخواست‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید.",
  sms_not_configured:
    "سامانهٔ پیامک هنوز تنظیم نشده است؛ از مدیر بخواهید پیامک را فعال کند.",
  sms_dispatch_failed: "ارسال پیامک ممکن نشد؛ کمی بعد دوباره تلاش کنید.",
  invalid_pin: "پین باید ۴ تا ۱۲ رقم باشد.",
  pin_mismatch: "تکرار پین با پین یکسان نیست.",
  weak_password: "گذرواژه باید حداقل ۸ کاراکتر باشد.",
  password_mismatch: "تکرار گذرواژه با گذرواژه یکسان نیست.",
  current_password_required: "رمز عبور فعلی حساب خود را وارد کنید.",
  invalid_credentials: "رمز عبور فعلی درست نیست.",
  invalid_session: "زمان این مرحله تمام شد؛ لینک دعوت را دوباره باز کنید.",
  login_managed_by_cloud: "ورود این کاربر توسط سرور مرکزی مدیریت می‌شود.",
  already_enrolled: "پین قبلاً ثبت شده است؛ از صفحهٔ ورود استفاده کنید.",
};

function inviteError(code: string | undefined): string {
  if (!code) return "خطای غیرمنتظره. دوباره تلاش کنید.";
  return INVITE_ERRORS[code] ?? errorMessage(code);
}

type Step = "loading" | "preview" | "otp" | "credential" | "mfa" | "unavailable";

export function StaffInvite({ token }: { token: string }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("loading");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [mfa, setMfa] = useState<{
    token: string;
    method: MfaMethod | null;
    availableMethods: MfaMethod[];
  } | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await api<Preview & { error?: string }>(
        `/api/auth/staff-invite?token=${encodeURIComponent(token)}`,
      );
      if (res.ok) {
        setPreview(res.data);
        setStep("preview");
      } else {
        setError(inviteError(res.data.error));
        setStep("unavailable");
      }
    })();
  }, [token]);

  async function requestOtp() {
    setBusy(true);
    setError("");
    const res = await api<{ error?: string; maskedPhone?: string }>(
      "/api/auth/staff-invite/request-otp",
      { method: "POST", body: JSON.stringify({ token }) },
    );
    setBusy(false);
    if (!res.ok) {
      setError(inviteError(res.data.error));
      return;
    }
    setStep("otp");
  }

  async function verifyOtp() {
    setBusy(true);
    setError("");
    const res = await api<{ error?: string }>("/api/auth/staff-invite/verify", {
      method: "POST",
      body: JSON.stringify({ token, code }),
    });
    setBusy(false);
    if (!res.ok) {
      setError(inviteError(res.data.error));
      return;
    }
    setStep("credential");
  }

  async function complete() {
    setBusy(true);
    setError("");
    const res = await api<{
      error?: string;
      mfaRequired?: boolean;
      mfaToken?: string;
      mfaMethod?: MfaMethod | null;
      availableMethods?: MfaMethod[];
      next?: string;
    }>("/api/auth/staff-invite/complete", {
      method: "POST",
      body: JSON.stringify({
        pin: pin || undefined,
        pinConfirm: pinConfirm || undefined,
        password: password || undefined,
        passwordConfirm: passwordConfirm || undefined,
        currentPassword: currentPassword || undefined,
      }),
    });
    setBusy(false);
    if (!res.ok) {
      setError(inviteError(res.data.error));
      return;
    }
    if (res.data.mfaRequired && res.data.mfaToken) {
      setMfa({
        token: res.data.mfaToken,
        method: res.data.mfaMethod ?? null,
        availableMethods: res.data.availableMethods ?? [],
      });
      setStep("mfa");
      return;
    }
    router.push(res.data.next || "/dashboard");
    router.refresh();
  }

  if (step === "loading") {
    return (
      <FormLoadingSkeleton
        rows={3}
        className="p-8"
        label="در حال بارگذاری دعوت‌نامه"
      />
    );
  }

  if (step === "mfa" && mfa) {
    return (
      <div className="mx-auto max-w-md space-y-4 p-8">
        <h1 className="text-xl font-bold">تأیید دومرحله‌ای</h1>
        <p className="text-sm text-muted-foreground">
          برای تکمیل عضویت، عامل دوم حساب خود را تأیید کنید.
        </p>
        <MfaStep
          mfaToken={mfa.token}
          mfaMethod={mfa.method}
          availableMethods={mfa.availableMethods}
          theme={TENANT_MFA_THEME}
          onVerified={() => {
            router.push("/dashboard");
            router.refresh();
          }}
          onCancel={() => {
            setMfa(null);
            setError("تأیید دومرحله‌ای کامل نشد؛ دوباره تلاش کنید.");
            setStep("credential");
          }}
        />
      </div>
    );
  }

  const pinReady = isValidPin(pin) && pin === pinConfirm;
  const passwordReady = preview?.passwordRequired
    ? Boolean(currentPassword) ||
      (password.length >= 8 && password === passwordConfirm)
    : false;
  const credentialReady = preview?.pinRequired ? pinReady : passwordReady;

  return (
    <main className="mx-auto max-w-md space-y-4 p-8">
      <h1 className="text-xl font-bold">دعوت به همکاری</h1>
      <ErrorBox>{error}</ErrorBox>

      {step === "unavailable" ? null : preview ? (
        <>
          <InfoBox>
            {preview.fullName} عزیز، شما به‌عنوان «{roleLabel(preview.role)}» به «
            {preview.businessName}» دعوت شده‌اید.
          </InfoBox>

          <Field label="شمارهٔ موبایل ثبت‌شده در دعوت">
            <input
              className={inputClass}
              dir="ltr"
              readOnly
              value={preview.maskedPhone}
            />
          </Field>

          {step === "preview" ? (
            <>
              <InfoBox>
                برای اطمینان از اینکه این شماره متعلق به شماست، یک کد تأیید پیامکی
                ارسال می‌شود. لینک دعوت به‌تنهایی برای ورود کافی نیست.
              </InfoBox>
              <PrimaryButton onClick={requestOtp} disabled={busy}>
                ارسال کد تأیید به {preview.maskedPhone}
              </PrimaryButton>
            </>
          ) : null}

          {step === "otp" ? (
            <>
              <Field
                label="کد تأیید پیامکی"
                hint="کد ۶ رقمی ارسال‌شده را وارد کنید."
              >
                <input
                  className={`${inputClass} text-center tracking-[0.4em]`}
                  dir="ltr"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(e) =>
                    setCode(toLatinDigits(e.target.value).replace(/[^0-9]/g, ""))
                  }
                />
              </Field>
              <PrimaryButton
                onClick={verifyOtp}
                disabled={busy || code.length !== 6}
              >
                تأیید شماره و ادامه
              </PrimaryButton>
              <button
                type="button"
                onClick={requestOtp}
                disabled={busy}
                className="text-sm text-muted-foreground underline-offset-4 hover:underline"
              >
                ارسال دوبارهٔ کد
              </button>
            </>
          ) : null}

          {step === "credential" && preview.pinRequired ? (
            <>
              <InfoBox>
                شمارهٔ شما تأیید شد و عضویت شما ثبت شد. اکنون پین شخصی خود را
                انتخاب کنید (۴ تا ۱۲ رقم). این پین را فقط خودتان می‌دانید.
              </InfoBox>
              <Field label="پین جدید *">
                <input
                  className={`${inputClass} text-center tracking-[0.25em]`}
                  dir="ltr"
                  type="password"
                  inputMode="numeric"
                  maxLength={12}
                  value={pin}
                  onChange={(e) =>
                    setPin(
                      toLatinDigits(e.target.value).replace(/[^0-9]/g, ""),
                    )
                  }
                />
              </Field>
              <Field label="تکرار پین *">
                <input
                  className={`${inputClass} text-center tracking-[0.25em]`}
                  dir="ltr"
                  type="password"
                  inputMode="numeric"
                  maxLength={12}
                  value={pinConfirm}
                  onChange={(e) =>
                    setPinConfirm(
                      toLatinDigits(e.target.value).replace(/[^0-9]/g, ""),
                    )
                  }
                />
              </Field>
              <PrimaryButton onClick={complete} disabled={busy || !credentialReady}>
                ثبت پین و ورود
              </PrimaryButton>
            </>
          ) : null}

          {step === "credential" && preview.passwordRequired ? (
            <>
              <InfoBox>
                شمارهٔ شما تأیید شد و عضویت شما ثبت شد. برای ورود مدیران و نقش‌های
                مالی، گذرواژهٔ قوی لازم است. پین برای این نقش کافی نیست.
              </InfoBox>
              <Field
                label="رمز عبور فعلی (اگر از قبل حساب دارید)"
                hint="اگر این شماره قبلاً حساب کاربری دارد، رمز فعلی همان حساب را وارد کنید؛ رمز شما تغییر نمی‌کند."
              >
                <input
                  className={inputClass}
                  dir="ltr"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </Field>
              <Field label="گذرواژهٔ جدید (حداقل ۸ کاراکتر)">
                <input
                  className={inputClass}
                  dir="ltr"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <Field label="تکرار گذرواژهٔ جدید">
                <input
                  className={inputClass}
                  dir="ltr"
                  type="password"
                  value={passwordConfirm}
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                />
              </Field>
              <PrimaryButton onClick={complete} disabled={busy || !credentialReady}>
                ثبت گذرواژه و ورود
              </PrimaryButton>
            </>
          ) : null}
        </>
      ) : null}
    </main>
  );
}
