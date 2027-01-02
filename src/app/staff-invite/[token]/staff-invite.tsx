"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormLoadingSkeleton } from "@/components/form-loading-skeleton";
import {
  ErrorBox,
  Field,
  InfoBox,
  LinkButton,
  PrimaryButton,
  api,
  errorMessage,
  inputClass,
} from "@/app/setup/ui";
import { SetupPublicShell } from "@/app/setup/public-shell";
import {
  MfaStep,
  type MfaMethod,
  type MfaTheme,
} from "@/components/auth/mfa-step";
import {
  useNowTick,
  useResendCooldown,
} from "@/components/auth/use-resend-cooldown";
import { roleLabel } from "@/lib/role-labels";
import { toLatinDigits } from "@/lib/digits";
import { isValidPin } from "@/lib/pin-policy";
import {
  OTP_RESEND_COOLDOWN_SECONDS,
  computeOtpExpiresAt,
  formatOtpClock,
  rateLimitMessage,
} from "./otp-timing";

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
  invitation_expired: "این دعوت منقضی شده است.",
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
type TerminalKind = "invalid" | "expired" | "revoked" | "accepted" | "other";

function terminalKindFromCode(code: string | undefined): TerminalKind | null {
  switch (code) {
    case "invalid_invitation":
      return "invalid";
    case "invitation_expired":
      return "expired";
    case "invitation_revoked":
      return "revoked";
    case "invitation_accepted":
      return "accepted";
    default:
      return null;
  }
}

/** V20-flavoured MFA palette on the setup tokens, 44px controls. */
const SETUP_MFA_THEME: MfaTheme = {
  card: "space-y-4",
  heading: "text-base font-bold text-foreground",
  muted: "text-sm leading-6 text-muted-foreground",
  input: `${inputClass} text-center text-lg tracking-[0.4em]`,
  primaryButton:
    "inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:border disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
  secondaryButton:
    "inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-100",
  linkButton:
    "inline-flex min-h-11 items-center rounded-lg px-2 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
  error:
    "rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive",
  notice:
    "rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-foreground",
  codeBlock:
    "rounded-lg border border-input bg-muted/50 px-3 py-2 font-mono text-sm tracking-wider",
};

export function StaffInvite({ token }: { token: string }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("loading");
  const [terminal, setTerminal] = useState<TerminalKind>("other");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [otpExpiresAt, setOtpExpiresAt] = useState<number | null>(null);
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
  const codeRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const currentPasswordRef = useRef<HTMLInputElement>(null);

  const {
    waitSeconds: resendWait,
    coolingDown,
    start: startCooldown,
    applyRetryAfterMs,
  } = useResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
  const now = useNowTick(step === "otp", 1000);

  useEffect(() => {
    if (step === "otp") codeRef.current?.focus();
  }, [step]);

  useEffect(() => {
    void (async () => {
      const res = await api<Preview & { error?: string }>(
        `/api/auth/staff-invite?token=${encodeURIComponent(token)}`,
      );
      if (res.ok) {
        setPreview(res.data);
        setStep("preview");
      } else {
        setTerminal(terminalKindFromCode(res.data.error) ?? "other");
        setError(inviteError(res.data.error));
        setStep("unavailable");
      }
    })();
  }, [token]);

  async function requestOtp() {
    setBusy(true);
    setError("");
    const res = await api<{
      error?: string;
      maskedPhone?: string;
      expiresInSeconds?: number;
      retryAfterMs?: number;
    }>("/api/auth/staff-invite/request-otp", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    setBusy(false);
    if (!res.ok) {
      if (res.data.error === "rate_limited" || res.status === 429) {
        applyRetryAfterMs(res.data.retryAfterMs);
        setError(rateLimitMessage(res.data.retryAfterMs));
        return;
      }
      const kind = terminalKindFromCode(res.data.error);
      if (kind) {
        setTerminal(kind);
        setStep("unavailable");
        setError(inviteError(res.data.error));
        return;
      }
      setError(inviteError(res.data.error));
      return;
    }
    setOtpExpiresAt(computeOtpExpiresAt(Date.now(), res.data.expiresInSeconds));
    startCooldown();
    setCode("");
    setError("");
    setStep("otp");
    if (step === "otp") {
      window.setTimeout(() => codeRef.current?.focus(), 0);
    }
  }

  async function verifyOtp() {
    if (otpExpired) {
      setError("کد تأیید منقضی شد؛ دوباره ارسال کنید.");
      return;
    }
    setBusy(true);
    setError("");
    const res = await api<{ error?: string }>("/api/auth/staff-invite/verify", {
      method: "POST",
      body: JSON.stringify({ token, code }),
    });
    setBusy(false);
    if (!res.ok) {
      const kind = terminalKindFromCode(res.data.error);
      if (kind) {
        setTerminal(kind);
        setStep("unavailable");
      }
      setError(inviteError(res.data.error));
      if (!kind) codeRef.current?.focus();
      return;
    }
    setStep("credential");
  }

  async function complete() {
    setBusy(true);
    setError("");
    const payload = preview?.pinRequired
      ? { pin, pinConfirm }
      : currentPassword
        ? { currentPassword }
        : { password, passwordConfirm };
    const res = await api<{
      error?: string;
      mfaRequired?: boolean;
      mfaToken?: string;
      mfaMethod?: MfaMethod | null;
      availableMethods?: MfaMethod[];
      next?: string;
    }>("/api/auth/staff-invite/complete", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    setBusy(false);
    if (!res.ok) {
      const kind = terminalKindFromCode(res.data.error);
      if (kind) {
        setTerminal(kind);
        setStep("unavailable");
      }
      setError(inviteError(res.data.error));
      if (res.data.error === "current_password_required" || res.data.error === "invalid_credentials") {
        currentPasswordRef.current?.focus();
      } else if (res.data.error === "invalid_pin" || res.data.error === "pin_mismatch") {
        pinRef.current?.focus();
      } else if (res.data.error === "weak_password" || res.data.error === "password_mismatch") {
        passwordRef.current?.focus();
      }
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
      <SetupPublicShell badge="دعوت به همکاری">
        <FormLoadingSkeleton rows={3} label="در حال بارگذاری دعوت‌نامه" />
      </SetupPublicShell>
    );
  }

  if (step === "unavailable") {
    const accepted = terminal === "accepted";
    return (
      <SetupPublicShell badge="دعوت به همکاری">
        <div className="space-y-4">
          <h1 className="text-xl font-bold text-foreground">دعوت به همکاری</h1>
          <ErrorBox>{error}</ErrorBox>
          <p className="text-sm leading-6 text-muted-foreground">
            {accepted
              ? "اگر عضویت را کامل کرده‌اید، از صفحهٔ ورود با حساب خود وارد شوید."
              : "برای دریافت لینک تازه، از مدیر کسب‌وکار بخواهید دعوت را دوباره برای شما ارسال کند."}
          </p>
          <LinkButton href="/login" className="w-full">
            {accepted ? "وارد شوید" : "بازگشت به صفحهٔ ورود"}
          </LinkButton>
        </div>
      </SetupPublicShell>
    );
  }

  if (step === "mfa" && mfa) {
    return (
      <SetupPublicShell badge="تأیید دومرحله‌ای">
        <div className="space-y-4">
          <div>
            <h1 className="text-xl font-bold text-foreground">
              تأیید دومرحله‌ای
            </h1>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              برای تکمیل عضویت، عامل دوم حساب خود را تأیید کنید.
            </p>
          </div>
          <MfaStep
            mfaToken={mfa.token}
            mfaMethod={mfa.method}
            availableMethods={mfa.availableMethods}
            theme={SETUP_MFA_THEME}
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
      </SetupPublicShell>
    );
  }

  const usingExistingPassword = currentPassword.length > 0;
  const pinReady = isValidPin(pin) && pin === pinConfirm;
  const passwordReady = preview?.passwordRequired
    ? usingExistingPassword ||
      (password.length >= 8 && password === passwordConfirm)
    : false;
  const credentialReady = preview?.pinRequired ? pinReady : passwordReady;

  const otpExpired =
    otpExpiresAt !== null && step === "otp" && now >= otpExpiresAt;
  const otpRemainingSeconds =
    otpExpiresAt !== null
      ? Math.max(0, Math.ceil((otpExpiresAt - now) / 1000))
      : null;
  const codeInvalid = error === inviteError("invalid_code");

  const pinFormatError =
    pin.length > 0 && !isValidPin(pin) ? "پین باید ۴ تا ۱۲ رقم باشد." : null;
  const pinMismatchError =
    pinConfirm.length > 0 && pin !== pinConfirm
      ? "تکرار پین با پین یکسان نیست."
      : null;
  const passwordFormatError =
    !usingExistingPassword && password.length > 0 && password.length < 8
      ? "گذرواژه باید حداقل ۸ کاراکتر باشد."
      : null;
  const passwordMismatchError =
    !usingExistingPassword &&
    passwordConfirm.length > 0 &&
    password !== passwordConfirm
      ? "تکرار گذرواژه با گذرواژه یکسان نیست."
      : null;
  const submitLabel = usingExistingPassword
    ? "تأیید رمز عبور فعلی و ورود"
    : "ثبت گذرواژه و ورود";

  return (
    <SetupPublicShell badge="دعوت به همکاری">
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold text-foreground">دعوت به همکاری</h1>
          {preview ? (
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {preview.fullName} عزیز، شما به‌عنوان «{roleLabel(preview.role)}»
              به «{preview.businessName}» دعوت شده‌اید.
            </p>
          ) : null}
        </div>

        <ErrorBox>{error}</ErrorBox>

        {preview ? (
          <>
            <Field label="شمارهٔ موبایل ثبت‌شده در دعوت">
              <input
                className={`${inputClass} bg-muted/50`}
                dir="ltr"
                readOnly
                value={preview.maskedPhone}
              />
            </Field>

            {step === "preview" ? (
              <>
                <InfoBox>
                  برای اطمینان از اینکه این شماره متعلق به شماست، یک کد تأیید
                  پیامکی ارسال می‌شود. لینک دعوت به‌تنهایی برای ورود کافی نیست.
                </InfoBox>
                <PrimaryButton
                  onClick={requestOtp}
                  disabled={busy || coolingDown}
                  className="w-full"
                >
                  {busy
                    ? "در حال ارسال…"
                    : coolingDown
                      ? `ارسال دوباره تا ${formatOtpClock(resendWait)}`
                      : `ارسال کد تأیید به ${preview.maskedPhone}`}
                </PrimaryButton>
              </>
            ) : null}

            {step === "otp" ? (
              <>
                <Field
                  label="کد تأیید پیامکی *"
                  hintId="staff-invite-otp-hint"
                  hint={
                    otpExpired
                      ? "کد منقضی شده است؛ برای دریافت کد تازه «ارسال دوباره» را بزنید."
                      : otpRemainingSeconds !== null
                        ? `کد ۶ رقمی ارسال‌شده را وارد کنید. اعتبار کد تا ${formatOtpClock(otpRemainingSeconds)} دیگر.`
                        : "کد ۶ رقمی ارسال‌شده را وارد کنید."
                  }
                >
                  <input
                    ref={codeRef}
                    className={`${inputClass} text-center text-lg tracking-[0.4em]`}
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    aria-invalid={codeInvalid || undefined}
                    aria-describedby="staff-invite-otp-hint"
                    value={code}
                    onChange={(e) => {
                      setCode(
                        toLatinDigits(e.target.value).replace(/[^0-9]/g, ""),
                      );
                      if (error) setError("");
                    }}
                  />
                </Field>
                {otpExpired ? (
                  <p
                    role="alert"
                    className="rounded-lg border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
                  >
                    کد تأیید منقضی شد؛ دوباره ارسال کنید.
                  </p>
                ) : null}
                <PrimaryButton
                  onClick={verifyOtp}
                  disabled={busy || code.length !== 6 || otpExpired}
                  className="w-full"
                >
                  {busy ? "در حال بررسی…" : "تأیید شماره و ادامه"}
                </PrimaryButton>
                <button
                  type="button"
                  onClick={requestOtp}
                  disabled={busy || coolingDown}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-100"
                >
                  {coolingDown
                    ? `ارسال دوبارهٔ کد تا ${formatOtpClock(resendWait)}`
                    : "ارسال دوبارهٔ کد"}
                </button>
                <p className="text-xs leading-5 text-muted-foreground">
                  شماره اشتباه است؟ از مدیر کسب‌وکار بخواهید دعوت را لغو و برای
                  شمارهٔ درست دوباره ارسال کند.
                </p>
              </>
            ) : null}

            {step === "credential" && preview.pinRequired ? (
              <>
                <InfoBox>
                  شمارهٔ شما تأیید شد و عضویت شما ثبت شد. اکنون پین شخصی خود را
                  انتخاب کنید (۴ تا ۱۲ رقم). این پین را فقط خودتان می‌دانید.
                </InfoBox>
                <Field
                  label="پین جدید *"
                  hint="۴ تا ۱۲ رقم"
                  hintId="staff-invite-pin-hint"
                  error={pinFormatError}
                  errorId="staff-invite-pin-error"
                >
                  <input
                    ref={pinRef}
                    className={`${inputClass} text-center tracking-[0.25em]`}
                    dir="ltr"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    required
                    aria-invalid={Boolean(pinFormatError) || undefined}
                    aria-describedby={
                      pinFormatError
                        ? "staff-invite-pin-hint staff-invite-pin-error"
                        : "staff-invite-pin-hint"
                    }
                    value={pin}
                    onChange={(e) => {
                      setPin(
                        toLatinDigits(e.target.value).replace(/[^0-9]/g, ""),
                      );
                      if (error) setError("");
                    }}
                  />
                </Field>
                <Field
                  label="تکرار پین *"
                  error={pinMismatchError}
                  errorId="staff-invite-pin-confirm-error"
                >
                  <input
                    className={`${inputClass} text-center tracking-[0.25em]`}
                    dir="ltr"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    required
                    aria-invalid={Boolean(pinMismatchError) || undefined}
                    aria-describedby={
                      pinMismatchError
                        ? "staff-invite-pin-confirm-error"
                        : undefined
                    }
                    value={pinConfirm}
                    onChange={(e) => {
                      setPinConfirm(
                        toLatinDigits(e.target.value).replace(/[^0-9]/g, ""),
                      );
                      if (error) setError("");
                    }}
                  />
                </Field>
                {!pinReady ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    {pin.length === 0
                      ? "پین ۴ تا ۱۲ رقمی انتخاب کنید."
                      : isValidPin(pin) && pinConfirm.length === 0
                        ? "برای ادامه، تکرار پین را وارد کنید."
                        : null}
                  </p>
                ) : null}
                <PrimaryButton
                  onClick={complete}
                  disabled={busy || !credentialReady}
                  className="w-full"
                >
                  ثبت پین و ورود
                </PrimaryButton>
              </>
            ) : null}

            {step === "credential" && preview.passwordRequired ? (
              <>
                <InfoBox>
                  شمارهٔ شما تأیید شد و عضویت شما ثبت شد. برای ورود مدیران و
                  نقش‌های مالی، گذرواژهٔ قوی لازم است. اگر این شماره از قبل حساب
                  دارد، رمز فعلی را وارد کنید؛ در غیر این صورت گذرواژهٔ جدیدی
                  انتخاب کنید.
                </InfoBox>
                <Field
                  label="گذرواژهٔ جدید *"
                  hint="حداقل ۸ کاراکتر"
                  hintId="staff-invite-password-hint"
                  error={passwordFormatError}
                  errorId="staff-invite-password-error"
                >
                  <input
                    ref={passwordRef}
                    className={inputClass}
                    dir="ltr"
                    type="password"
                    autoComplete="new-password"
                    required
                    aria-invalid={Boolean(passwordFormatError) || undefined}
                    aria-describedby={
                      passwordFormatError
                        ? "staff-invite-password-hint staff-invite-password-error"
                        : "staff-invite-password-hint"
                    }
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </Field>
                <Field
                  label="تکرار گذرواژهٔ جدید *"
                  error={passwordMismatchError}
                  errorId="staff-invite-password-confirm-error"
                >
                  <input
                    className={inputClass}
                    dir="ltr"
                    type="password"
                    autoComplete="new-password"
                    required
                    aria-invalid={Boolean(passwordMismatchError) || undefined}
                    aria-describedby={
                      passwordMismatchError
                        ? "staff-invite-password-confirm-error"
                        : undefined
                    }
                    value={passwordConfirm}
                    onChange={(e) => {
                      setPasswordConfirm(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </Field>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border" aria-hidden="true" />
                  <span>یا</span>
                  <span className="h-px flex-1 bg-border" aria-hidden="true" />
                </div>
                <Field
                  label="رمز عبور فعلی (اختیاری — فقط اگر از قبل حساب دارید)"
                  hint="اگر این شماره قبلاً حساب دارد و می‌خواهید همان رمز بماند، فقط رمز فعلی را وارد کنید؛ در این حالت گذرواژهٔ جدید لازم نیست."
                >
                  <input
                    ref={currentPasswordRef}
                    className={inputClass}
                    dir="ltr"
                    type="password"
                    autoComplete="current-password"
                    aria-invalid={
                      error === inviteError("current_password_required") ||
                      error === inviteError("invalid_credentials") ||
                      undefined
                    }
                    value={currentPassword}
                    onChange={(e) => {
                      setCurrentPassword(e.target.value);
                      if (error) setError("");
                    }}
                  />
                </Field>
                {!credentialReady ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    {usingExistingPassword
                      ? "برای ادامه، رمز عبور فعلی را وارد کنید."
                      : "برای فعال‌شدن دکمه، گذرواژهٔ جدید (حداقل ۸ کاراکتر) و تکرار آن را کامل کنید؛ یا رمز عبور فعلی را وارد کنید."}
                  </p>
                ) : null}
                <PrimaryButton
                  onClick={complete}
                  disabled={busy || !credentialReady}
                  className="w-full"
                >
                  {submitLabel}
                </PrimaryButton>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </SetupPublicShell>
  );
}
