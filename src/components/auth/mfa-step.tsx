"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AppleIcon, CopyIcon, DownloadIcon, PlayIcon } from "lucide-react";
import { normalizeSecurityDigits, toPersianDigits } from "@/lib/digits";
import { brandName } from "@/lib/brand";
import { TRUSTED_DEVICE_DAYS } from "@/lib/login-contract";
import { AuthV20Alert } from "./auth-v20-shell";
import styles from "./auth-v20.module.css";

const V20_STEPS = ["۱. نصب برنامه", "۲. اسکن QR", "۳. تأیید کد", "۴. کلید بازیابی"] as const;

function accountLabelFromUri(totpUrl: string | null | undefined): string | null {
  if (!totpUrl) return null;
  try {
    const url = new URL(totpUrl);
    const path = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    const separator = path.lastIndexOf(":");
    return separator >= 0 ? path.slice(separator + 1) : path;
  } catch {
    return null;
  }
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const field = document.createElement("textarea");
      field.value = value;
      document.body.appendChild(field);
      field.select();
      const ok = document.execCommand("copy");
      field.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export type MfaMethod = "totp" | "sms_otp";

export interface MfaEndpoints {
  challenge: string;
  verify: string;
  enrol: string;
}

export interface MfaTheme {
  card: string;
  heading: string;
  muted: string;
  input: string;
  primaryButton: string;
  secondaryButton: string;
  linkButton: string;
  error: string;
  notice: string;
  codeBlock: string;
}

/** The tenant login page's palette — the light card in src/app/login. */
export const TENANT_MFA_THEME: MfaTheme = {
  card: "space-y-4",
  heading: "text-base font-bold",
  muted: "text-sm text-muted-foreground",
  input:
    "w-full rounded-lg border border-input px-3 py-2 text-center text-lg tracking-[0.4em] focus:border-primary focus:outline-none",
  primaryButton:
    "w-full rounded-lg bg-primary py-2.5 font-semibold text-primary-foreground transition hover:bg-primary/85 disabled:opacity-50 outline-none focus-visible:ring focus-visible:ring-ring/50",
  secondaryButton:
    "w-full rounded-lg border border-input py-2.5 text-sm font-semibold transition hover:bg-primary/10 disabled:opacity-50 outline-none focus-visible:ring focus-visible:ring-ring/50",
  linkButton:
    "rounded text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline outline-none focus-visible:ring focus-visible:ring-ring/50",
  error: "text-sm text-destructive",
  notice: "rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm",
  codeBlock:
    "rounded-lg border border-input bg-muted/50 px-3 py-2 font-mono text-sm tracking-wider",
};

/** The console's palette — semantic tokens keep its login flow theme-aware. */
export const PLATFORM_MFA_THEME: MfaTheme = {
  card: "space-y-4 text-foreground",
  heading: "text-base font-bold",
  muted: "text-sm text-muted-foreground",
  input:
    "h-11 w-full rounded-lg border border-border bg-transparent px-3 text-center text-lg tracking-[0.4em] text-foreground outline-none transition-colors focus:border-ring focus:ring-2 focus:ring-ring/20",
  primaryButton:
    "h-10 w-full rounded-lg bg-primary text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/80 disabled:cursor-not-allowed disabled:opacity-50 outline-none focus-visible:ring focus-visible:ring-ring/50",
  secondaryButton:
    "h-10 w-full rounded-lg border border-border text-sm font-semibold text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 outline-none focus-visible:ring focus-visible:ring-ring/50",
  linkButton:
    "rounded text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline outline-none focus-visible:ring focus-visible:ring-ring/50",
  error:
    "rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive",
  notice:
    "rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-primary",
  codeBlock:
    "rounded-lg border border-border bg-muted px-3 py-2 font-mono text-sm tracking-wider text-foreground",
};

function mfaErrorMessage(
  code: string | undefined,
  status: number,
  serverMessage?: string,
): string {
  const map: Record<string, string> = {
    invalid_code: "کد واردشده درست نیست.",
    invalid_recovery_code:
      "این کد بازیابی معتبر نیست یا قبلاً استفاده شده است.",
    missing_code: "کد را وارد کنید.",
    not_enrolled: "برای این حساب هیچ روش دومرحله‌ای ثبت نشده است.",
    invalid_method: "روش انتخاب‌شده معتبر نیست.",
    invalid_phone: "شمارهٔ موبایل معتبر نیست.",
    already_enrolled: "این روش قبلاً برای حساب شما ثبت شده است.",
    missing_phone: "برای این حساب شمارهٔ موبایلی ثبت نشده است.",
    sms_not_enrolled: "برای این حساب تأیید پیامکی فعال نیست.",
    sms_dispatch_failed: "ارسال پیامک ممکن نشد. کمی بعد دوباره تلاش کنید.",
    mfa_distinct_factor_required:
      "چون مرحلهٔ اول با پیامک انجام شده است، مرحلهٔ دوم باید با برنامهٔ رمزساز یا کد بازیابی انجام شود.",
    account_locked: "حساب شما موقتاً قفل شده است؛ کمی بعد دوباره تلاش کنید.",
    unauthorized: "مهلت این مرحله تمام شده است؛ دوباره وارد شوید.",
    no_business_membership: "دسترسی شما به این کسب‌وکار برقرار نیست.",
  };
  if (serverMessage) return serverMessage;
  if (code && map[code]) return map[code];
  if (status === 401) return "کد واردشده درست نیست.";
  return "خطای غیرمنتظره. دوباره تلاش کنید.";
}

function retryAfterMessage(retryAfterMs: unknown): string {
  const ms = typeof retryAfterMs === "number" ? retryAfterMs : 0;
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 90) {
    return `درخواست بعدی تا ${toPersianDigits(String(seconds))} ثانیهٔ دیگر ممکن نیست.`;
  }
  return `درخواست بعدی تا ${toPersianDigits(String(Math.ceil(seconds / 60)))} دقیقهٔ دیگر ممکن نیست.`;
}

type Stage = "enrol_choose" | "enrol_sms_phone" | "enrol_show" | "challenge" | "handover";

interface EnrolResponse {
  status?: string;
  method?: MfaMethod;
  totpSecret?: string | null;
  totpUrl?: string | null;
  totpQr?: string | null;
  phone?: string | null;
  maskedPhone?: string | null;
  recoveryCodes?: string[];
  error?: string;
}

export interface MfaStepProps {
  /** The five-minute `mfa_pending` token from the login response. */
  mfaToken: string;
  /** Which factor the account already holds, or null when it has none yet. */
  mfaMethod?: MfaMethod | null;
  initialMethod?: MfaMethod | null;
  availableMethods?: MfaMethod[];
  primaryAuth?: "password" | "phone_otp" | "telegram";
  endpoints?: MfaEndpoints;
  endpointPrefix?: "/api/auth/mfa" | "/api/platform/auth/mfa";
  theme?: MfaTheme;
  /**
   * Offer the «مرا در این دستگاه به خاطر بسپار» box under the code field.
   *
   * Off unless a tenant sign-in door asks for it: the console's realm has no
   * trusted-device table, and the invitation hand-off is not a routine login.
   */
  offerTrustDevice?: boolean;
  /** Initial state of that box; false unless the member already ticked it on an earlier step. */
  trustDeviceDefault?: boolean;
  /**
   * #1585 — let the same box also grant the persistent login.
   *
   * One box, two authorities: device trust waives this routine challenge for
   * seven days, while remembering keeps the browser signed in after it closes.
   * They are one choice because a member asking to stay on this device means
   * both; each flag is only sent when its own door asked for it.
   */
  offerRememberLogin?: boolean;
  /** Carried from the sign-in form so the choice survives the second factor. */
  rememberLoginDefault?: boolean;
  /** `v20` renders the approved 2FA setup wizard / login challenge; default keeps the legacy card. */
  variant?: "default" | "v20";
  /** Called after `verify` has minted the real session cookie. */
  onVerified: () => void;
  /** Back to the email/password form — the token is discarded. */
  onCancel: () => void;
}

export function MfaStep({
  mfaToken,
  mfaMethod,
  initialMethod,
  availableMethods = [],
  primaryAuth = "password",
  endpoints: explicitEndpoints,
  endpointPrefix = "/api/auth/mfa",
  theme = TENANT_MFA_THEME,
  offerTrustDevice = false,
  trustDeviceDefault = false,
  offerRememberLogin = false,
  rememberLoginDefault = false,
  variant = "default",
  onVerified,
  onCancel,
}: MfaStepProps) {
  const v20 = variant === "v20";
  const resolvedInitialMethod = mfaMethod !== undefined ? mfaMethod : (initialMethod ?? null);
  const endpoints: MfaEndpoints = explicitEndpoints ?? {
    challenge: `${endpointPrefix}/challenge`,
    verify: `${endpointPrefix}/verify`,
    enrol: `${endpointPrefix}/enrol`,
  };

  const [stage, setStage] = useState<Stage>(
    resolvedInitialMethod ? "challenge" : "enrol_choose",
  );
  const [method, setMethod] = useState<MfaMethod | null>(resolvedInitialMethod);
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [staySignedIn, setStaySignedIn] = useState(trustDeviceDefault || rememberLoginDefault);
  const [trustChoice, setTrustChoice] = useState(trustDeviceDefault);
  const [rememberChoice, setRememberChoice] = useState(rememberLoginDefault);
  const [enrolment, setEnrolment] = useState<EnrolResponse | null>(null);
  const [maskedPhone, setMaskedPhone] = useState<string | null>(null);
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedKeys, setCopiedKeys] = useState(false);
  const [backupSaved, setBackupSaved] = useState(false);
  const v20EnrolmentActive = resolvedInitialMethod === null;

  const authHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${mfaToken}`,
  };

  const sendChallenge = useCallback(
    async (silent = false) => {
      if (primaryAuth === "phone_otp") return;
      setBusy(true);
      if (!silent) setError(null);
      try {
        const res = await fetch(endpoints.challenge, {
          method: "POST",
          headers: authHeaders,
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) {
          setError(
            retryAfterMessage(
              (data as { retryAfterMs?: unknown }).retryAfterMs,
            ),
          );
          return;
        }
        if (!res.ok) {
          setError(
            mfaErrorMessage(
              (data as { error?: string }).error,
              res.status,
              (data as { message?: string }).message,
            ),
          );
          return;
        }
        const status = (data as { status?: string }).status;
        if (status === "sent" || status === "challenge_sent") {
          const masked = (data as { maskedPhone?: string }).maskedPhone ?? null;
          setMaskedPhone(masked);
          setNotice(
            masked
              ? `کد یک‌بارمصرف به ${toPersianDigits(masked)} پیامک شد.`
              : "کد یک‌بارمصرف پیامک شد.",
          );
        }
      } catch {
        setError("ارتباط با سرور برقرار نشد.");
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoints.challenge, mfaToken, primaryAuth],
  );

  const challengeStarted = useRef(false);
  useEffect(() => {
    if (
      stage !== "challenge" ||
      method !== "sms_otp" ||
      primaryAuth === "phone_otp" ||
      challengeStarted.current
    )
      return;
    challengeStarted.current = true;
    void sendChallenge(true);
  }, [stage, method, primaryAuth, sendChallenge]);

  async function submitEnrol(chosen: MfaMethod): Promise<EnrolResponse | null> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoints.enrol, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          method: chosen,
          phone: chosen === "sms_otp" ? phone : undefined,
        }),
      });
      const data: EnrolResponse = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(mfaErrorMessage(data.error, res.status));
        return null;
      }
      setMethod(chosen);
      setEnrolment(data);
      setStage("enrol_show");
      return data;
    } catch {
      setError("ارتباط با سرور برقرار نشد.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submitVerify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const trust = v20 ? trustChoice : staySignedIn;
    const remember = v20 ? rememberChoice : staySignedIn;
    try {
      const res = await fetch(endpoints.verify, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          code: code.trim(),
          useRecoveryCode: recoveryMode,
          ...(method ? { method } : {}),
          // A recovery code never earns trust (the route refuses it too), so
          // the choice is not even sent with one.
          ...(offerTrustDevice && trust && !recoveryMode ? { trustDevice: true } : {}),
          // #1585 — the persistent-login consent carried by the same box.
          ...(offerRememberLogin && remember ? { remember: true } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
        recoveryCodes?: string[];
      };
      if (!res.ok) {
        setError(mfaErrorMessage(data.error, res.status));
        setCode("");
        return;
      }
      // Issue #885, gap 5 — a 200 is not a verification.
      //
      // `res.json().catch(() => ({}))` deliberately swallows a malformed body
      // so a proxy error page cannot throw out of the submit handler, but that
      // means `data` can legitimately be `{}`. Treating "the request
      // succeeded" as "the factor was accepted" would then hand the session
      // over on an empty object, an HTML error page that happened to return
      // 200, or a truncated response. Only the route's explicit verdict
      // counts, and anything else is reported as a failure the member can
      // retry rather than a silent pass.
      if (data.status !== "verified") {
        setError(mfaErrorMessage(data.error, res.status));
        setCode("");
        return;
      }
      if (Array.isArray(data.recoveryCodes) && data.recoveryCodes.length > 0) {
        setIssuedRecoveryCodes(data.recoveryCodes);
        setStage("handover");
        return;
      }
      onVerified();
    } catch {
      setError("ارتباط با سرور برقرار نشد.");
    } finally {
      setBusy(false);
    }
  }

  const alternateMethod =
    !recoveryMode &&
    availableMethods.find((m) => m !== method && (primaryAuth !== "phone_otp" || m !== "sms_otp"));

  if (v20) {
    // --- Step 4: recovery keys (the real, one-time codes the server issued) ---
    if (stage === "handover") {
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            pill="مرحلهٔ ۴ از ۴"
            title="ذخیرهٔ کلیدهای بازیابی اضطراری"
            description="تأیید دو‌مرحله‌ای فعال شد! این کلیدها را کپی یا دانلود کنید و در جای امنی نگه دارید."
          />
          <V20Stepper active={4} />
          <AuthV20Alert tone="warn">
            این کلیدها فقط همین یک‌بار نمایش داده می‌شوند. اگر گوشی خود را از دست بدهید، هر کلید یک‌بار
            برای ورود اضطراری کار می‌کند.
          </AuthV20Alert>
          <div className={styles.backupGrid} aria-label="کلیدهای بازیابی اضطراری">
            {issuedRecoveryCodes.map((entry) => (
              <div key={entry} className={styles.backupKey}>
                {entry}
              </div>
            ))}
          </div>
          <div className={styles.altActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnFull}`}
              onClick={async () => {
                const ok = await copyText(
                  `${brandName("en")} 2FA Backup Recovery Keys\n${issuedRecoveryCodes.join("\n")}`,
                );
                setCopiedKeys(ok);
              }}
            >
              <CopyIcon aria-hidden="true" />
              <span>{copiedKeys ? "همه کپی شد ✓" : "کپی همهٔ کلیدها"}</span>
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnFull}`}
              onClick={() => {
                try {
                  const content = [
                    `${brandName("en")} — Emergency 2FA Backup Recovery Keys`,
                    "Keep these one-time keys in a safe place. Each key can be used once.",
                    "",
                    ...issuedRecoveryCodes.map((entry, index) => `${index + 1}. ${entry}`),
                  ].join("\n");
                  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const anchor = document.createElement("a");
                  anchor.href = url;
                  anchor.download = "bizamiz-2fa-backup-keys.txt";
                  document.body.appendChild(anchor);
                  anchor.click();
                  anchor.remove();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                } catch {
                  // Download is a convenience; the copy button and the visible
                  // grid above remain the primary ways to save the keys.
                }
              }}
            >
              <DownloadIcon aria-hidden="true" />
              <span>دانلود فایل (.txt)</span>
            </button>
          </div>
          <div className={styles.sessionOpts}>
            <div className={styles.checkRow}>
              <label className={styles.checkLabel}>
                <input
                  type="checkbox"
                  checked={backupSaved}
                  onChange={(event) => setBackupSaved(event.target.checked)}
                />
                <span className={styles.checkText}>
                  <span>کلیدهای بازیابی را در جای امنی ذخیره کردم</span>
                  <small>پس از ادامه، امکان مشاهدهٔ دوبارهٔ این فهرست وجود ندارد</small>
                </span>
              </label>
            </div>
          </div>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            disabled={!backupSaved}
            onClick={onVerified}
          >
            تکمیل و ورود به فضای کار
          </button>
        </div>
      );
    }

    // --- Enrolment step 1: install Google Authenticator ---
    if (stage === "enrol_choose") {
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            pill="مرحلهٔ ۱ از ۴"
            title="فعال‌سازی تأیید دو‌مرحله‌ای (2FA)"
            description="برای محافظت از حساب و اطلاعات مالی کسب‌وکار، برنامهٔ Google Authenticator را نصب و متصل کنید."
          />
          <V20Stepper active={1} />
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <div className={styles.storeGrid}>
            <a
              className={styles.storeCard}
              href="https://apps.apple.com/app/google-authenticator/id388497605"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className={styles.storeIco} aria-hidden="true">
                <AppleIcon size={17} />
              </span>
              <span className={styles.storeCopy}>
                <small>دانلود برای آیفون</small>
                <strong>App Store</strong>
              </span>
            </a>
            <a
              className={styles.storeCard}
              href="https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className={styles.storeIco} aria-hidden="true">
                <PlayIcon size={16} />
              </span>
              <span className={styles.storeCopy}>
                <small>دانلود برای اندروید</small>
                <strong>Google Play</strong>
              </span>
            </a>
          </div>
          <p className={styles.fieldHint}>
            اگر از قبل Google Authenticator، Microsoft Authenticator یا 1Password دارید، مستقیماً به
            مرحلهٔ بعد بروید.
          </p>
          <button
            type="button"
            disabled={busy}
            className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            onClick={() => {
              if (enrolment?.totpSecret) {
                setStage("enrol_show");
                return;
              }
              void submitEnrol("totp");
            }}
          >
            {busy ? "در حال آماده‌سازی…" : "برنامه را نصب کردم، ادامه"}
          </button>
          {primaryAuth !== "phone_otp" ? (
            <button
              type="button"
              disabled={busy}
              className={`${styles.btn} ${styles.btnFull}`}
              onClick={() => {
                setError(null);
                setStage("enrol_sms_phone");
              }}
            >
              ثبت شمارهٔ موبایل برای کد پیامکی
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              className={`${styles.btn} ${styles.btnFull}`}
              onClick={() => {
                setRecoveryMode(true);
                setStage("challenge");
              }}
            >
              استفاده از کد بازیابی
            </button>
          )}
          <button type="button" onClick={onCancel} className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}>
            انصراف و بازگشت به ورود
          </button>
        </div>
      );
    }

    // --- Enrolment: SMS phone number ---
    if (stage === "enrol_sms_phone") {
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            title="ثبت شمارهٔ موبایل"
            description="کد یک‌بارمصرف هر بار به این شماره پیامک می‌شود."
          />
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <form
            className={styles.formStack}
            onSubmit={(e) => {
              e.preventDefault();
              void submitEnrol("sms_otp");
            }}
            noValidate
          >
            <div className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor="v20-mfa-phone" className={styles.fieldLabel}>
                  شمارهٔ موبایل
                </label>
              </div>
              <input
                id="v20-mfa-phone"
                dir="ltr"
                inputMode="tel"
                autoFocus
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="09121234567"
                className={`${styles.input} ${styles.inputLtr}`}
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            >
              {busy ? "در حال ثبت…" : "ثبت شماره"}
            </button>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStage("enrol_choose");
              }}
              className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
            >
              بازگشت
            </button>
          </form>
        </div>
      );
    }

    // --- Enrolment step 2: scan the real server QR / manual key ---
    if (stage === "enrol_show" && method === "totp") {
      const accountTag = accountLabelFromUri(enrolment?.totpUrl);
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            pill="مرحلهٔ ۲ از ۴"
            title="اسکن کد QR در برنامه"
            description="برنامهٔ Google Authenticator را باز کنید، علامت + را بزنید و این کد را اسکن کنید (یا کلید را دستی وارد کنید)."
          />
          <V20Stepper active={2} />
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <div className={styles.qrStage}>
            {enrolment?.totpQr ? (
              <div className={styles.qrFrame} aria-label="کد QR اتصال به Google Authenticator">
                <img src={enrolment.totpQr} alt="کد QR ورود دومرحله‌ای" />
              </div>
            ) : null}
            <span className={styles.qrMeta}>
              حساب: <span className={`${styles.bdi} ${styles.mono}`}>{accountTag ?? brandName("fa")}</span>
            </span>
            {enrolment?.totpSecret ? (
              <div className={styles.secretBox}>
                <span className={styles.secretCode}>{enrolment.totpSecret}</span>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnSm}`}
                  onClick={async () => {
                    const ok = await copyText(enrolment.totpSecret ?? "");
                    setCopiedSecret(ok);
                  }}
                >
                  {copiedSecret ? "کپی شد ✓" : "کپی کلید"}
                </button>
              </div>
            ) : null}
          </div>
          <div className={styles.altActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
              onClick={() => {
                setError(null);
                setNotice(null);
                setCode("");
                setStage("challenge");
              }}
            >
              اسکن کردم، ادامه
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
              onClick={() => setStage("enrol_choose")}
            >
              مرحلهٔ قبل
            </button>
          </div>
        </div>
      );
    }

    // --- SMS enrolment sent ---
    if (stage === "enrol_show") {
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            title="شماره ثبت شد"
            description={`کد یک‌بارمصرف به ${toPersianDigits(enrolment?.phone ?? "")} پیامک می‌شود تا شماره تأیید گردد.`}
          />
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            onClick={() => {
              setError(null);
              setNotice(null);
              setCode("");
              setStage("challenge");
            }}
          >
            ادامه و تأیید کد ۶ رقمی
          </button>
        </div>
      );
    }

    // --- Enrolment step 3: confirm the 6-digit code ---
    if (stage === "challenge" && v20EnrolmentActive && method === "totp" && !recoveryMode) {
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="امنیت حساب · تأیید دو‌مرحله‌ای"
            pill="مرحلهٔ ۳ از ۴"
            title="تأیید کد ۶ رقمی"
            description="کد ۶ رقمی نمایش‌داده‌شده برای بیزامیز را در کادر زیر وارد کنید تا اتصال تأیید شود."
          />
          <V20Stepper active={3} />
          {notice && !error ? <p className={styles.noticeText}>{notice}</p> : null}
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <form onSubmit={submitVerify} className={styles.formStack} noValidate>
            <div className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor="v20-mfa-setup-code" className={styles.fieldLabel}>
                  کد ۶ رقمی Google Authenticator
                </label>
                <span className={styles.fieldHint}>هر ۳۰ ثانیه تغییر می‌کند</span>
              </div>
              <input
                id="v20-mfa-setup-code"
                dir="ltr"
                autoFocus
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(normalizeSecurityDigits(e.target.value, 6))}
                placeholder="------"
                aria-label="کد تأیید ۶ رقمی"
                className={`${styles.input} ${styles.inputOtp}`}
              />
            </div>
            <div className={styles.altActions}>
              <button
                type="submit"
                disabled={busy || code.trim().length === 0}
                className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
              >
                {busy ? "در حال بررسی…" : "تأیید و فعال‌سازی"}
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
                onClick={() => {
                  setError(null);
                  setCode("");
                  setStage("enrol_show");
                }}
              >
                بازگشت به کد QR
              </button>
            </div>
          </form>
        </div>
      );
    }

    // --- Login challenge (already-enrolled factor) ---
    if (stage === "challenge") {
      const isSms = method === "sms_otp" && !recoveryMode;
      return (
        <div className={styles.formStack}>
          <AuthV20Head
            eyebrow="بیزامیز · تأیید دو‌مرحله‌ای"
            pill="حساب محافظت‌شده"
            title={
              recoveryMode
                ? "کد بازیابی یک‌بارمصرف را وارد کنید"
                : isSms
                  ? "کد پیامکی را وارد کنید"
                  : "کد Google Authenticator را وارد کنید"
            }
            description={
              recoveryMode
                ? "یکی از کدهای بازیابی که هنگام فعال‌سازی ذخیره کرده‌اید را وارد کنید. هر کد فقط یک بار کار می‌کند."
                : isSms
                  ? maskedPhone
                    ? `کد ۶ رقمی پیامک‌شده به ${toPersianDigits(maskedPhone)} را وارد کنید.`
                    : "کد ۶ رقمی پیامک‌شده را وارد کنید."
                  : "کد ۶ رقمی نمایش‌داده‌شده در برنامهٔ احراز هویت گوشی خود را وارد کنید."
            }
          />
          {notice && !error ? <p className={styles.noticeText}>{notice}</p> : null}
          {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
          <form onSubmit={submitVerify} className={styles.formStack} noValidate>
            <div className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor="v20-mfa-challenge-code" className={styles.fieldLabel}>
                  {recoveryMode ? "کلید بازیابی یک‌بارمصرف" : "کد ۶ رقمی"}
                </label>
                <button
                  type="button"
                  className={styles.linkInline}
                  onClick={() => {
                    setRecoveryMode((value) => !value);
                    setCode("");
                    setError(null);
                  }}
                >
                  {recoveryMode ? "بازگشت به کد ۶ رقمی" : "استفاده از کلید بازیابی"}
                </button>
              </div>
              <input
                id="v20-mfa-challenge-code"
                dir="ltr"
                autoFocus
                autoComplete="one-time-code"
                inputMode={recoveryMode ? "text" : "numeric"}
                maxLength={recoveryMode ? 20 : 6}
                required
                value={code}
                onChange={(e) =>
                  setCode(recoveryMode ? e.target.value : normalizeSecurityDigits(e.target.value, 6))
                }
                placeholder={recoveryMode ? "ABCDE-FGHJK" : "------"}
                aria-label={recoveryMode ? "کد بازیابی" : "کد تأیید ۶ رقمی"}
                className={`${styles.input} ${recoveryMode ? styles.inputLtr : styles.inputOtp}`}
              />
            </div>
            {(offerTrustDevice || offerRememberLogin) && !recoveryMode ? (
              <div className={styles.sessionOpts}>
                <div className={styles.checkRow}>
                  <label className={styles.checkLabel}>
                    <input
                      type="checkbox"
                      checked={offerTrustDevice ? trustChoice : rememberChoice}
                      onChange={(e) =>
                        offerTrustDevice
                          ? setTrustChoice(e.target.checked)
                          : setRememberChoice(e.target.checked)
                      }
                    />
                    <span className={styles.checkText}>
                      <span>
                        {offerTrustDevice
                          ? `اعتماد به این دستگاه برای ${toPersianDigits(String(TRUSTED_DEVICE_DAYS))} روز`
                          : "ورودم را حفظ کن"}
                      </span>
                      <small>
                        {offerTrustDevice
                          ? "در ورودهای بعدی این دستگاه کد ۲FA پرسیده نشود"
                          : "پس از بستن مرورگر هم وارد فضای کار بمانید"}
                      </small>
                    </span>
                  </label>
                </div>
              </div>
            ) : null}
            <button
              type="submit"
              disabled={busy || code.trim().length === 0}
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
            >
              {busy ? "در حال بررسی…" : "تأیید و ورود"}
            </button>
            {!recoveryMode && method === "sms_otp" && primaryAuth !== "phone_otp" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendChallenge()}
                className={`${styles.btn} ${styles.btnFull}`}
              >
                ارسال دوبارهٔ کد
              </button>
            ) : null}
            {alternateMethod ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setCode("");
                  setMethod(alternateMethod);
                  if (alternateMethod === "sms_otp") {
                    challengeStarted.current = true;
                    void sendChallenge();
                  }
                }}
                className={`${styles.btn} ${styles.btnFull}`}
              >
                {alternateMethod === "totp"
                  ? "استفاده از برنامهٔ رمزساز"
                  : "استفاده از کد پیامکی (SMS)"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onCancel}
              className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
            >
              بازگشت به صفحهٔ ورود
            </button>
          </form>
        </div>
      );
    }
  }

  if (stage === "handover") {
    return (
      <div className={theme.card}>
        <div>
          <h2 className={theme.heading}>کدهای بازیابی یک‌بارمصرف</h2>
          <p className={theme.muted}>
            ورود دومرحله‌ای شما تأیید و فعال شد. این کدها فقط همین یک بار نمایش داده می‌شوند.
          </p>
        </div>
        <RecoveryCodeSheet codes={issuedRecoveryCodes} theme={theme} />
        <button type="button" className={theme.primaryButton} onClick={onVerified}>
          ذخیره کردم؛ ادامه
        </button>
      </div>
    );
  }

  if (stage === "enrol_choose") {
    return (
      <div className={theme.card}>
        <div>
          <h2 className={theme.heading}>ورود دومرحله‌ای را فعال کنید</h2>
          <p className={theme.muted}>
            {primaryAuth === "phone_otp"
              ? "چون مرحلهٔ اول با پیامک انجام شده است، برای تکمیل ورود باید برنامهٔ رمزساز یا کد بازیابی را به کار ببرید."
              : "برای این حساب هنوز روش دومرحله‌ای ثبت نشده و مهلت فعال‌سازی تمام شده است. یکی از دو روش زیر را انتخاب کنید."}
          </p>
        </div>
        {error ? <p role="alert" className={theme.error}>{error}</p> : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void submitEnrol("totp")}
          className={theme.primaryButton}
        >
          برنامهٔ رمزساز (Google Authenticator)
        </button>
        {primaryAuth !== "phone_otp" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError(null);
              setStage("enrol_sms_phone");
            }}
            className={theme.secondaryButton}
          >
            پیامک یک‌بارمصرف
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setRecoveryMode(true);
              setStage("challenge");
            }}
            className={theme.secondaryButton}
          >
            استفاده از کد بازیابی
          </button>
        )}
        <p className={theme.muted}>
          روی نصب محلی و بدون اینترنت، برنامهٔ رمزساز تنها روشی است که همیشه کار می‌کند.
        </p>
        <div className="text-center">
          <button type="button" onClick={onCancel} className={theme.linkButton}>
            انصراف و بازگشت
          </button>
        </div>
      </div>
    );
  }

  if (stage === "enrol_sms_phone") {
    return (
      <form
        className={theme.card}
        onSubmit={(e) => {
          e.preventDefault();
          void submitEnrol("sms_otp");
        }}
      >
        <div>
          <h2 className={theme.heading}>شمارهٔ موبایل</h2>
          <p className={theme.muted}>
            کد یک‌بارمصرف هر بار به این شماره پیامک می‌شود.
          </p>
        </div>
        {error ? <p role="alert" className={theme.error}>{error}</p> : null}
        <input
          dir="ltr"
          inputMode="tel"
          autoFocus
          required
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="09121234567"
          className={theme.input}
        />
        <button type="submit" disabled={busy} className={theme.primaryButton}>
          {busy ? <Spinner /> : "ثبت شماره"}
        </button>
        <div className="text-center">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setStage("enrol_choose");
            }}
            className={theme.linkButton}
          >
            بازگشت
          </button>
        </div>
      </form>
    );
  }

  if (stage === "enrol_show") {
    return (
      <div className={theme.card}>
        <div>
          <h2 className={theme.heading}>
            {method === "totp"
              ? "برنامهٔ رمزساز را تنظیم کنید"
              : "شماره ثبت شد"}
          </h2>
          {method === "totp" ? (
            <p className={theme.muted}>
              این کد QR را در برنامهٔ رمزساز اسکن کنید و در مرحلهٔ بعد کد ۶ رقمی را برای تأیید نهایی
              وارد نمایید.
            </p>
          ) : (
            <p className={theme.muted}>
              کد یک‌بارمصرف به{" "}
              {toPersianDigits(enrolment?.phone ?? "")} پیامک می‌شود تا شماره تأیید گردد.
            </p>
          )}
        </div>

        {method === "totp" && enrolment?.totpQr ? (
          <div className="flex justify-center">
            <img
              src={enrolment.totpQr}
              alt="کد QR ورود دومرحله‌ای"
              className="size-48 rounded-lg bg-white p-2"
            />
          </div>
        ) : null}

        {method === "totp" && enrolment?.totpSecret ? (
          <div>
            <p className={theme.muted}>یا این کد را دستی وارد کنید:</p>
            <p dir="ltr" className={theme.codeBlock}>
              {enrolment.totpSecret}
            </p>
          </div>
        ) : null}

        <RecoveryCodeSheet
          codes={enrolment?.recoveryCodes ?? []}
          theme={theme}
        />

        <button
          type="button"
          className={theme.primaryButton}
          onClick={() => {
            setError(null);
            setNotice(null);
            setCode("");
            setStage("challenge");
          }}
        >
          ادامه و تأیید کد ۶ رقمی
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submitVerify} className={theme.card}>
      <div>
        <h2 className={theme.heading}>
          {recoveryMode ? "کد بازیابی" : "کد تأیید دومرحله‌ای"}
        </h2>
        <p id="mfa-code-hint" className={theme.muted}>
          {recoveryMode
            ? "یکی از کدهای بازیابی که هنگام فعال‌سازی ذخیره کرده‌اید را وارد کنید. هر کد فقط یک بار کار می‌کند."
            : method === "sms_otp"
              ? maskedPhone
                ? `کد ۶ رقمی پیامک‌شده به ${toPersianDigits(maskedPhone)} را وارد کنید.`
                : "کد ۶ رقمی پیامک‌شده را وارد کنید."
              : "کد ۶ رقمی برنامهٔ رمزساز را وارد کنید."}
        </p>
      </div>

      {notice && !error ? <p className={theme.notice}>{notice}</p> : null}
      {error ? <p role="alert" className={theme.error}>{error}</p> : null}

      <input
        dir="ltr"
        autoFocus
        autoComplete="one-time-code"
        inputMode={recoveryMode ? "text" : "numeric"}
        maxLength={recoveryMode ? 20 : 6}
        required
        value={code}
        onChange={(e) =>
          // Issue #854 (pass 4): digits are normalized, not stripped, so a
          // Persian keyboard still types a valid code; recovery codes stay
          // free text — the server folds them (see normalizeRecoveryCode).
          setCode(recoveryMode ? e.target.value : normalizeSecurityDigits(e.target.value, 6))
        }
        placeholder={recoveryMode ? "ABCDE-FGHJK" : "------"}
        aria-label={recoveryMode ? "کد بازیابی" : "کد تأیید ۶ رقمی"}
        aria-describedby="mfa-code-hint"
        className={theme.input}
      />

      {(offerTrustDevice || offerRememberLogin) && !recoveryMode ? (
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-input px-3 py-2.5 text-sm">
          <input
            type="checkbox"
            checked={staySignedIn}
            onChange={(e) => setStaySignedIn(e.target.checked)}
            className="mt-0.5 size-4 accent-primary"
          />
          <span>مرا در این دستگاه به خاطر بسپار</span>
        </label>
      ) : null}

      <button
        type="submit"
        disabled={busy || code.trim().length === 0}
        className={theme.primaryButton}
      >
        {busy ? <Spinner /> : "تأیید و ورود"}
      </button>

      {!recoveryMode && method === "sms_otp" && primaryAuth !== "phone_otp" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void sendChallenge()}
          className={theme.secondaryButton}
        >
          ارسال دوبارهٔ کد
        </button>
      ) : null}

      {alternateMethod ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            setCode("");
            setMethod(alternateMethod);
            if (alternateMethod === "sms_otp") {
              challengeStarted.current = true;
              void sendChallenge();
            }
          }}
          className={theme.secondaryButton}
        >
          {alternateMethod === "totp"
            ? "استفاده از برنامهٔ رمزساز"
            : "استفاده از کد پیامکی (SMS)"}
        </button>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={theme.linkButton}
          onClick={() => {
            setRecoveryMode((v) => !v);
            setCode("");
            setError(null);
          }}
        >
          {recoveryMode ? "بازگشت به کد تأیید" : "استفاده از کد بازیابی"}
        </button>
        <button type="button" onClick={onCancel} className={theme.linkButton}>
          انصراف
        </button>
      </div>
    </form>
  );
}

function Spinner() {
  return <span className="animate-pulse">لطفاً صبر کنید…</span>;
}

export function RecoveryCodeSheet({
  codes,
  theme,
}: {
  codes: string[];
  theme: MfaTheme;
}) {
  const [copied, setCopied] = useState(false);
  if (codes.length === 0) return null;

  return (
    <div className="space-y-2">
      <p className={theme.notice}>
        این ۱۰ کد بازیابی را چاپ کنید یا جای امنی بنویسید. اگر گوشی‌تان را از
        دست بدهید، تنها راه ورود همین‌هاست و دیگر نمایش داده نمی‌شوند.
      </p>
      <div dir="ltr" className={`grid grid-cols-2 gap-1 ${theme.codeBlock}`}>
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <button
        type="button"
        className={theme.secondaryButton}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(codes.join("\n"));
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "کپی شد" : "کپی کدها"}
      </button>
    </div>
  );
}

function AuthV20Head({
  eyebrow,
  pill,
  title,
  description,
}: {
  eyebrow: string;
  pill?: string;
  title: string;
  description: string;
}) {
  return (
    <div className={styles.authHead}>
      <div className={styles.eyebrowRow}>
        <span className={styles.eyebrow}>{eyebrow}</span>
        {pill ? <span className={`${styles.pill} ${styles.pillSuccess}`}>{pill}</span> : null}
      </div>
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  );
}

function V20Stepper({ active }: { active: 1 | 2 | 3 | 4 }) {
  return (
    <div
      className={styles.stepper}
      style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}
      aria-label="مراحل فعال‌سازی تأیید دو‌مرحله‌ای"
    >
      {V20_STEPS.map((label, index) => {
        const step = (index + 1) as 1 | 2 | 3 | 4;
        const isActive = step === active;
        const isDone = step < active;
        return (
          <div
            key={label}
            className={`${styles.stepSeg} ${isActive ? styles.stepSegActive : ""} ${
              isDone ? styles.stepSegDone : ""
            }`}
          >
            <span className={styles.stepBar} />
            <span className={styles.stepLbl}>{label}</span>
          </div>
        );
      })}
    </div>
  );
}
