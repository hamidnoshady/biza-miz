"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AuthV20Alert, AuthV20Shell } from "@/components/auth/auth-v20-shell";
import { FormLoadingSkeleton } from "@/components/form-loading-skeleton";
import styles from "@/components/auth/auth-v20.module.css";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";

/**
 * ESH-200 / #1385 — the public phone-first signup screen.
 *
 * Two steps, three fields: first name, last name, mobile. No email, password,
 * national ID, business name, app or payment is asked for. The account does not
 * exist until the SMS code is redeemed (`/api/auth/signup/verify`), which is the
 * whole point of the screen rather than an implementation detail.
 *
 * The signup gate (maintenance / administratively disabled) is resolved
 * server-side by the page and handed in as `initialGate`; a refusal arriving
 * from the API mid-flow switches this screen into the same real state instead
 * of pretending the door is open.
 */
type Step = "details" | "code";

export interface SignupGateState {
  enabled: boolean;
  reason: string;
  maintenanceMessage: string | null;
}

const SIGNUP_ERRORS: Record<string, string> = {
  invalid_name: "نام و نام خانوادگی را کامل وارد کنید.",
  invalid_phone: "شمارهٔ موبایل معتبر نیست. نمونه: ۰۹۱۲۱۲۳۴۵۶۷",
  signup_disabled:
    "ثبت‌نام عمومی در حال حاضر غیرفعال است. اگر فکر می‌کنید اشتباهی رخ داده، با پشتیبانی تماس بگیرید.",
  // Issue #1388 — a maintenance pause is its own state with recovery guidance,
  // never the same sentence as an administratively disabled door.
  signup_maintenance:
    "ثبت‌نام عمومی موقتاً برای تعمیرات متوقف شده است. لطفاً کمی بعد دوباره تلاش کنید. حساب قبلی شما دست‌نخورده است.",
  rate_limited: "درخواست‌های زیاد از این شماره. کمی بعد دوباره تلاش کنید.",
  sms_dispatch_failed: "ارسال پیامک انجام نشد. لطفاً دوباره تلاش کنید.",
  invalid_code: "کد واردشده درست یا معتبر نیست.",
  account_ambiguous: "برای این شماره بیش از یک حساب ثبت شده است. با پشتیبانی تماس بگیرید.",
  account_unavailable: "این حساب در حال حاضر قابل استفاده نیست. با پشتیبانی تماس بگیرید.",
  continuation_failed: "حساب ساخته شد اما ادامهٔ راه‌اندازی آماده نشد. دوباره تلاش کنید.",
  bad_request: "درخواست کامل نیست. دوباره تلاش کنید.",
};

function messageFor(error: string | undefined): string {
  return SIGNUP_ERRORS[error ?? ""] ?? "انجام نشد. لطفاً دوباره تلاش کنید.";
}

/** `۳:۰۵` from a millisecond remaining value, never negative. */
function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return toPersianDigits(`${minutes}:${String(seconds).padStart(2, "0")}`);
}

export function SignupForm({ initialGate }: { initialGate?: SignupGateState }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("details");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [requestToken, setRequestToken] = useState("");
  const [maskedPhone, setMaskedPhone] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [gateReason, setGateReason] = useState<string>(initialGate?.reason ?? "enabled");
  const [gateClosed, setGateClosed] = useState<boolean>(initialGate ? !initialGate.enabled : false);
  const [maintenanceMessage, setMaintenanceMessage] = useState<string | null>(
    initialGate?.maintenanceMessage ?? null,
  );
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step !== "code") return;
    codeRef.current?.focus();
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [step]);

  const expired = step === "code" && expiresAt > 0 && now >= expiresAt;
  const resendWaitMs = Math.max(0, resendAt - (now || Date.now()));
  const isMaintenance = gateClosed && gateReason === "maintenance";

  function applyGateError(codeName: string | undefined): boolean {
    if (codeName === "signup_maintenance") {
      setGateReason("maintenance");
      setGateClosed(true);
      return true;
    }
    if (codeName === "signup_disabled") {
      setGateReason("administratively_disabled");
      setGateClosed(true);
      return true;
    }
    return false;
  }

  async function requestCode(event: React.FormEvent) {
    event.preventDefault();
    if (busy || gateClosed) return;
    if (!firstName.trim() || !lastName.trim()) {
      setError(SIGNUP_ERRORS.invalid_name);
      return;
    }
    if (!phone.trim()) {
      setError(SIGNUP_ERRORS.invalid_phone);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/signup/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName, lastName, phone }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        maskedPhone?: string;
        requestToken?: string;
        expiresInSeconds?: number;
        resendAfterSeconds?: number;
        error?: string;
        retryAfterMs?: number;
      };

      if (res.status === 429 && typeof data.retryAfterMs === "number") {
        const waitMs = Math.max(0, data.retryAfterMs);
        if (step === "code") setResendAt(Date.now() + waitMs);
        setError(
          `درخواست‌های زیاد از این شماره. ${countdown(waitMs)} دیگر دوباره تلاش کنید.`,
        );
        return;
      }
      if (!res.ok || !data.ok || !data.requestToken) {
        if (applyGateError(data.error)) {
          setError(messageFor(data.error));
          return;
        }
        setError(messageFor(data.error));
        return;
      }

      const issuedAt = Date.now();
      setRequestToken(data.requestToken);
      setMaskedPhone(data.maskedPhone ?? "");
      setExpiresAt(issuedAt + (data.expiresInSeconds ?? 300) * 1_000);
      setResendAt(issuedAt + (data.resendAfterSeconds ?? 60) * 1_000);
      setCode("");
      setStep("code");
      setNotice(`کد تأیید به شمارهٔ ${toPersianDigits(data.maskedPhone ?? "")} پیامک شد.`);
      // On a resend the step is already "code", so the effect below will not
      // run again; return the keyboard to the field the person needs next.
      codeRef.current?.focus();
    } catch {
      setError(messageFor(undefined));
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (expired) {
      setError("مهلت این کد تمام شده است. کد تازه بگیرید.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/signup/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName, lastName, phone, requestToken, code }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        next?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        if (applyGateError(data.error)) {
          setError(messageFor(data.error));
          return;
        }
        setError(messageFor(data.error));
        if (data.error === "invalid_code") {
          setCode("");
          codeRef.current?.focus();
        }
        return;
      }
      if (data.message === "account_exists" || data.next === "/login") {
        setNotice("این شماره از قبل حساب دارد. برای ورود به صفحهٔ ورود می‌روید.");
        router.push("/login");
        return;
      }
      router.push(data.next ?? "/onboarding");
    } catch {
      setError(messageFor(undefined));
    } finally {
      setBusy(false);
    }
  }

  const stepLabel = step === "details" ? "مرحلهٔ ۱ از ۲" : "مرحلهٔ ۲ از ۲";
  const footer = (
    <>
      <span>از قبل حساب دارید؟</span>
      <Link className={styles.linkInline} href="/login">
        ورود به حساب
      </Link>
    </>
  );

  return (
    <AuthV20Shell active="signup" footer={footer}>
      <div className={styles.formStack}>
        <div className={styles.authHead}>
          <div className={styles.eyebrowRow}>
            <span className={styles.eyebrow}>بیزامیز · ثبت‌نام</span>
            <span className={`${styles.pill} ${styles.pillSuccess}`}>{stepLabel}</span>
          </div>
          <h1>{step === "details" ? "ساخت حساب شخصی" : "تأیید شمارهٔ موبایل"}</h1>
          <p>
            {step === "details"
              ? "اگر صاحب کسب‌وکار جدید هستید، ابتدا با نام و شمارهٔ موبایل حساب شخصی بسازید. برای ورود پرسنل، «ورود به حساب» را انتخاب کنید."
              : `کد ۶ رقمی ارسال‌شده به ${toPersianDigits(maskedPhone)} را وارد کنید.`}
          </p>
        </div>

        {isMaintenance ? (
          <AuthV20Alert tone="warn">
            {maintenanceMessage ??
              "ثبت‌نام عمومی موقتاً برای تعمیرات متوقف شده است. لطفاً کمی بعد دوباره تلاش کنید. حساب قبلی شما دست‌نخورده است."}
          </AuthV20Alert>
        ) : gateClosed ? (
          <AuthV20Alert tone="warn">{SIGNUP_ERRORS.signup_disabled}</AuthV20Alert>
        ) : null}

        {notice && step === "code" ? <AuthV20Alert tone="success">{notice}</AuthV20Alert> : null}
        {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}

        {busy && step === "details" ? (
          <FormLoadingSkeleton rows={3} label="در حال ارسال کد تأیید" />
        ) : step === "details" ? (
          <form onSubmit={requestCode} className={styles.formStack} noValidate>
            <div className={styles.fieldRow2}>
              <div className={styles.field}>
                <div className={styles.fieldHead}>
                  <label htmlFor="signup-first-name" className={styles.fieldLabel}>
                    نام
                  </label>
                </div>
                <input
                  id="signup-first-name"
                  name="firstName"
                  className={styles.input}
                  value={firstName}
                  onChange={(event) => setFirstName(event.target.value)}
                  autoComplete="given-name"
                  placeholder="مثلاً: محمد"
                  required
                />
              </div>
              <div className={styles.field}>
                <div className={styles.fieldHead}>
                  <label htmlFor="signup-last-name" className={styles.fieldLabel}>
                    نام خانوادگی
                  </label>
                </div>
                <input
                  id="signup-last-name"
                  name="lastName"
                  className={styles.input}
                  value={lastName}
                  onChange={(event) => setLastName(event.target.value)}
                  autoComplete="family-name"
                  placeholder="مثلاً: محمدی"
                  required
                />
              </div>
            </div>
            <div className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor="signup-phone" className={styles.fieldLabel}>
                  شمارهٔ موبایل
                </label>
                <span className={styles.fieldHint}>نمونه: ۰۹۱۲۱۲۳۴۵۶۷</span>
              </div>
              <input
                id="signup-phone"
                name="phone"
                className={`${styles.input} ${styles.inputLtr}`}
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                inputMode="tel"
                autoComplete="tel"
                dir="ltr"
                placeholder="09121234567"
                required
              />
              <span className={styles.fieldHint}>
                پس از تأیید پیامک، می‌توانید راه‌اندازی کسب‌وکار و انتخاب برنامه‌ها را شروع کنید.
              </span>
            </div>
            <button
              type="submit"
              disabled={busy || gateClosed}
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            >
              {busy ? "در حال ارسال کد…" : "ارسال کد تأیید"}
            </button>
          </form>
        ) : (
          <form onSubmit={verifyCode} className={styles.formStack} noValidate>
            <div className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor="signup-code" className={styles.fieldLabel}>
                  کد تأیید
                </label>
                <span className={`${styles.fieldHint} ${styles.num}`}>
                  {expired
                    ? "مهلت این کد تمام شده است."
                    : `اعتبار کد: ${countdown(expiresAt - (now || Date.now()))}`}
                </span>
              </div>
              <input
                ref={codeRef}
                id="signup-code"
                name="code"
                className={`${styles.input} ${styles.inputOtp}`}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                onPaste={(event) => {
                  // A copied SMS often carries spaces or Persian digits; let the
                  // one field accept it rather than truncating at maxLength.
                  const pasted = toLatinDigits(
                    event.clipboardData?.getData("text") ?? "",
                  ).replace(/\D+/g, "");
                  if (!pasted) return;
                  event.preventDefault();
                  setCode(pasted.slice(0, 6));
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                dir="ltr"
                maxLength={6}
                aria-invalid={Boolean(error) || undefined}
                placeholder="------"
                required
              />
            </div>
            <button
              type="submit"
              disabled={busy || expired}
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            >
              {busy ? "در حال بررسی…" : "تأیید و ساخت حساب"}
            </button>
            <div className={styles.altActions}>
              <button
                type="button"
                disabled={busy || resendWaitMs > 0}
                onClick={requestCode}
                className={`${styles.btn} ${styles.btnFull}`}
              >
                {resendWaitMs > 0
                  ? `ارسال دوباره تا ${countdown(resendWaitMs)}`
                  : "ارسال دوبارهٔ کد"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep("details");
                  setCode("");
                  setRequestToken("");
                  setError(null);
                  setNotice(null);
                }}
                className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
              >
                تغییر شماره
              </button>
            </div>
          </form>
        )}
      </div>
    </AuthV20Shell>
  );
}
