"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormLoadingSkeleton } from "@/components/form-loading-skeleton";
import { AuthV20Alert, AuthV20Shell } from "@/components/auth/auth-v20-shell";
import styles from "@/components/auth/auth-v20.module.css";
import { BRAND_NAME_FA } from "@/lib/brand";
import { toPersianDigits } from "@/lib/digits";
import type { Industry } from "@/lib/industries";
import {
  LOGO_MAX_BYTES,
  LOGO_MIME_TYPES,
  isLogoMimeType,
} from "@/lib/business-logo-rules";
import type { BusinessLogo } from "@/lib/business-logo";
import type { OnboardingDraft, OnboardingState } from "@/lib/onboarding";

type StepId = "industry" | "basics" | "logo" | "profile" | "review";

const STEP_TITLES: Record<StepId, string> = {
  industry: "نوع کسب‌وکار",
  basics: "اطلاعات کسب‌وکار",
  logo: "لوگوی کسب‌وکار",
  profile: "پروفایل شخصی",
  review: "بازبینی و ثبت",
};

const STEP_ORDER: StepId[] = ["industry", "basics", "logo", "profile", "review"];

const STEP_SHORT: Record<StepId, string> = {
  industry: "نوع کسب‌وکار",
  basics: "اطلاعات کسب‌وکار",
  logo: "لوگو",
  profile: "پروفایل",
  review: "بازبینی",
};

const STEP_DESCRIPTIONS: Record<StepId, string> = {
  industry:
    "صنف خود را انتخاب کنید تا برنامه‌ها و تنظیمات متناسب با کسب‌وکار شما آماده شود.",
  basics: "فقط اطلاعات ضروری کسب‌وکار را وارد کنید. نام و شمارهٔ موبایل شما قبلاً ثبت شده و دوباره پرسیده نمی‌شود.",
  logo: "لوگو روی فاکتور و اسناد چاپ می‌شود. اگر آماده نیست، می‌توانید این مرحله را رد کنید و بعداً از تنظیمات اضافه کنید.",
  profile: "هر دو مورد اختیاری است و رد کردن آن‌ها مانع ادامه نمی‌شود. رمز عبور را می‌توانید بعداً از بخش امنیت حساب تنظیم کنید.",
  review:
    "این اطلاعات همین حالا ثبت می‌شود و سپس وارد راه‌اندازی کامل کسب‌وکار می‌شوید. هیچ برنامه‌ای فعال نمی‌شود و هیچ مبلغی کسر یا از کیف پول درخواست نمی‌شود.",
};

/**
 * Industry-aware examples are copy, never a second industry registry: the keys
 * are typed by `Industry`, so a missing trade is a type error and a new trade
 * must add one line here.
 */
const BUSINESS_NAME_EXAMPLES: Record<Industry, string> = {
  food_service: "مثلاً کافه رستوران بهار",
  jewelry: "مثلاً گالری طلای پارسیان",
  watch: "مثلاً ساعت‌فروشی زمان",
  accessories: "مثلاً فروشگاه بدلیجات نگین",
  cosmetics: "مثلاً فروشگاه آرایشی بهداشتی گل",
  wholesale: "مثلاً پخش عمدهٔ کالای ایرانی",
  tools_fittings: "مثلاً ابزار و یراق‌آلات صنعت",
  haberdashery: "مثلاً خرازی رنگین‌کمان",
  fashion_apparel: "مثلاً پوشاک مردانهٔ ایرانیان",
  service_saas: "مثلاً خدمات نرم‌افزاری ابری",
  architecture_construction: "مثلاً دفتر مهندسی و پیمانکاری سازه",
  automotive: "مثلاً نمایشگاه خودرو امید",
  advertising_agency: "مثلاً آژانس تبلیغاتی ایده",
};

const ERRORS: Record<string, string> = {
  bad_request: "درخواست کامل نیست. دوباره تلاش کنید.",
  continuation_invalid: "مهلت ادامهٔ راه‌اندازی تمام شده است. دوباره وارد شوید.",
  memberships_exist: "این شماره از قبل به یک کسب‌وکار متصل است. برای ورود به صفحهٔ ورود می‌روید.",
  industry_required: "ابتدا نوع کسب‌وکار را انتخاب کنید.",
  invalid_industry: "نوع کسب‌وکار انتخاب‌شده معتبر نیست.",
  // Issue #1578 — the type was hidden after it was chosen. The draft's other
  // fields survive; the person only has to pick another type.
  industry_hidden:
    "این نوع کسب‌وکار دیگر در ثبت‌نام عمومی ارائه نمی‌شود. لطفاً نوع دیگری انتخاب کنید؛ اطلاعات دیگر شما حفظ شده است.",
  invalid_business_name: "نام کسب‌وکار الزامی است.",
  invalid_location_name: "نام شعبه معتبر نیست.",
  field_too_long: "طول یکی از فیلدها بیش از حد مجاز است.",
  invalid_email: "ایمیل واردشده معتبر نیست.",
  email_taken: "این ایمیل قبلاً برای حساب دیگری ثبت شده است.",
  invalid_national_id: "کد ملی واردشده معتبر نیست.",
  national_id_taken: "این کد ملی قبلاً برای حساب دیگری ثبت شده است.",
  encryption_unavailable: "ذخیرهٔ امن کد ملی در این نصب ممکن نیست؛ می‌توانید این مرحله را رد کنید.",
  invalid_logo: "فایل لوگو معتبر نیست. PNG، JPEG، WebP یا SVG با حجم حداکثر ۲۵۶ کیلوبایت انتخاب کنید.",
  missing_file: "فایلی انتخاب نشده است.",
  not_started: "اطلاعات این مرحله کامل نیست. از ابتدا دوباره تلاش کنید.",
  missing_business_name: "نام کسب‌وکار الزامی است.",
  identity_missing: "حساب شما در دسترس نیست. دوباره وارد شوید.",
  submit_failed: "ثبت کسب‌وکار انجام نشد. اطلاعات شما حفظ شده است؛ دوباره تلاش کنید.",
};

function messageFor(error: string | undefined): string {
  return ERRORS[error ?? ""] ?? "انجام نشد. لطفاً دوباره تلاش کنید.";
}

function firstStep(draft: OnboardingDraft): number {
  const done = new Set(draft.completedSteps);
  for (let index = 0; index < STEP_ORDER.length - 1; index++) {
    if (!done.has(STEP_ORDER[index] as Exclude<StepId, "review">)) return index;
  }
  return STEP_ORDER.length - 1;
}

function digits(value: string): string {
  return toPersianDigits(value);
}

/**
 * The entry realm reserves its shape while the server state is unavailable;
 * the page normally supplies it, so this is the fallback rather than a flash.
 */
export function OnboardingWizard({ initialState }: { initialState?: OnboardingState }) {
  if (!initialState) return <FormLoadingSkeleton />;
  return <OnboardingWizardLoaded initialState={initialState} />;
}

function OnboardingWizardLoaded({ initialState }: { initialState: OnboardingState }) {
  const router = useRouter();
  const hiddenIndustry =
    Boolean(initialState.draft.industry) && initialState.industryVisible === false;
  const [draft, setDraft] = useState<OnboardingDraft>(initialState.draft);
  const [stepIndex, setStepIndex] = useState(() =>
    hiddenIndustry ? 0 : firstStep(initialState.draft),
  );
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState("");
  const [staleIndustry, setStaleIndustry] = useState(hiddenIndustry);

  const [industry, setIndustry] = useState<Industry | "">(
    hiddenIndustry ? "" : (initialState.draft.industry ?? ""),
  );
  const [businessName, setBusinessName] = useState(initialState.draft.businessName);
  const [locationName, setLocationName] = useState(initialState.draft.locationName);
  const [address, setAddress] = useState(initialState.draft.address);
  const [phone, setPhone] = useState(initialState.draft.phone);
  const [logo, setLogo] = useState<BusinessLogo | null>(initialState.draft.logo);
  const [email, setEmail] = useState(initialState.identity.email ?? "");
  const [nationalId, setNationalId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [emailNotice, setEmailNotice] = useState("");
  const fileInput = useRef<HTMLInputElement | null>(null);

  const step = STEP_ORDER[stepIndex];
  const stepTitle = STEP_TITLES[step];

  useEffect(() => {
    if (initialState.provisioned || draft.provisionedBusinessId) {
      router.replace("/setup/business");
    }
  }, [draft.provisionedBusinessId, initialState.provisioned, router]);

  const completion = useMemo(() => {
    const done = new Set(draft.completedSteps);
    return STEP_ORDER.slice(0, -1).filter((id) => done.has(id as Exclude<StepId, "review">)).length;
  }, [draft.completedSteps]);

  const emailChanged =
    email.trim().toLowerCase() !== (initialState.identity.email ?? "").toLowerCase();
  const emailVerified = initialState.identity.emailVerified && !emailChanged;

  async function callJson<T>(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
    const response = await fetch(url, init);
    const data = (await response.json().catch(() => ({}))) as T;
    return { ok: response.ok, status: response.status, data };
  }

  function goLogin() {
    router.replace("/login");
  }

  async function saveStep(payload: Record<string, unknown>): Promise<boolean> {
    setSaveState("saving");
    setError("");
    try {
      const { ok, status, data } = await callJson<{
        ok?: boolean;
        draft?: OnboardingDraft;
        emailVerification?: "sent" | "unavailable" | "failed";
        error?: string;
        next?: string;
      }>("/api/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, action: "step" }),
      });
      if (status === 401) {
        goLogin();
        return false;
      }
      if (!ok || !data.ok || !data.draft) {
        // Issue #1578 — the saved type was hidden while the person was
        // finishing the form. Return to the type step so they can recover
        // without losing the rest of the draft.
        if (data.error === "industry_hidden") {
          setIndustry("");
          setStaleIndustry(true);
          setStepIndex(0);
        }
        setError(messageFor(data.error));
        setSaveState("error");
        return false;
      }
      setDraft(data.draft);
      if (data.emailVerification === "sent") {
        setEmailNotice("پیوند تأیید به ایمیل شما ارسال شد.");
      } else if (data.emailVerification === "unavailable") {
        setEmailNotice(
          "ایمیل ثبت شد؛ اما ارسال ایمیل تأیید در این نصب پیکربندی نشده است. برای استفادهٔ حساس، تأیید لازم است.",
        );
      } else if (data.emailVerification === "failed") {
        setEmailNotice(
          "ایمیل ثبت شد؛ اما ارسال پیام تأیید ناموفق بود. می‌توانید دوباره ذخیره کنید یا بعداً از بخش امنیت حساب تلاش کنید.",
        );
      }
      setSaveState("saved");
      return true;
    } catch {
      setError(messageFor(undefined));
      setSaveState("error");
      return false;
    }
  }

  async function continueStep() {
    setError("");
    if (step === "industry") {
      if (!industry) {
        setError("نوع کسب‌وکار را انتخاب کنید.");
        return;
      }
      if (await saveStep({ step: "industry", industry })) setStepIndex(1);
      return;
    }
    if (step === "basics") {
      if (!businessName.trim()) {
        setError("نام کسب‌وکار را وارد کنید.");
        return;
      }
      if (
        await saveStep({
          step: "basics",
          businessName,
          locationName,
          address,
          phone,
        })
      ) {
        setStepIndex(2);
      }
      return;
    }
    if (step === "logo") {
      if (await saveStep({ step: "logo" })) setStepIndex(3);
      return;
    }
    if (step === "profile") {
      if (
        await saveStep({
          step: "profile",
          // An emptied field on an address that was present is an explicit
          // removal; a field that was never filled stays "not provided".
          ...(email.trim()
            ? { email: email.trim() }
            : initialState.identity.email
              ? { email: null }
              : {}),
          ...(nationalId.trim() ? { nationalId: nationalId.trim() } : {}),
        })
      ) {
        setStepIndex(4);
      }
      return;
    }
    await submit();
  }

  async function uploadLogo(file: File) {
    setError("");
    if (!isLogoMimeType(file.type)) {
      setError("فقط تصویر PNG، JPEG، WebP یا SVG قابل استفاده است.");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setError("حجم لوگو باید کمتر از ۲۵۶ کیلوبایت باشد.");
      return;
    }

    setBusy(true);
    setSaveState("saving");
    try {
      const form = new FormData();
      form.append("action", "logo");
      form.append("file", file);
      const { ok, status, data } = await callJson<{
        ok?: boolean;
        logo?: BusinessLogo;
        draft?: OnboardingDraft;
        error?: string;
      }>("/api/onboarding", { method: "POST", body: form });
      if (status === 401) {
        goLogin();
        return;
      }
      if (!ok || !data.ok || !data.logo) {
        setError(messageFor(data.error));
        setSaveState("error");
        return;
      }
      if (data.draft) setDraft(data.draft);
      if (data.logo) setLogo(data.logo);
      setSaveState("saved");
    } catch {
      setError(messageFor(undefined));
      setSaveState("error");
    } finally {
      setBusy(false);
    }
  }

  async function removeLogo() {
    setBusy(true);
    setError("");
    setSaveState("saving");
    try {
      const { ok, status, data } = await callJson<{
        ok?: boolean;
        draft?: OnboardingDraft;
        error?: string;
      }>("/api/onboarding", { method: "DELETE" });
      if (status === 401) {
        goLogin();
        return;
      }
      if (!ok || !data.ok) {
        setError(messageFor(data.error));
        setSaveState("error");
        return;
      }
      setLogo(null);
      if (data.draft) setDraft(data.draft);
      if (fileInput.current) fileInput.current.value = "";
      setSaveState("saved");
    } catch {
      setError(messageFor(undefined));
      setSaveState("error");
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!confirmed) {
      setError("برای ثبت، خلاصهٔ اطلاعات را تأیید کنید.");
      return;
    }
    setBusy(true);
    setError("");
    setSaveState("saving");
    try {
      const { ok, status, data } = await callJson<{
        ok?: boolean;
        signedIn?: boolean;
        next?: string;
        error?: string;
      }>("/api/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "submit" }),
      });
      if (status === 401) {
        goLogin();
        return;
      }
      if (!ok || !data.ok) {
        if (data.error === "memberships_exist") {
          goLogin();
          return;
        }
        if (data.error === "industry_hidden") {
          setIndustry("");
          setStaleIndustry(true);
          setStepIndex(0);
          setError(messageFor("industry_hidden"));
          setSaveState("error");
          return;
        }
        setError(messageFor(data.error ?? "submit_failed"));
        setSaveState("error");
        return;
      }
      router.replace(data.next ?? "/setup/business");
    } catch {
      setError(messageFor("submit_failed"));
      setSaveState("error");
    } finally {
      setBusy(false);
    }
  }

  function skipLogo() {
    void (async () => {
      if (await saveStep({ step: "logo" })) setStepIndex(3);
    })();
  }

  return (
    <AuthV20Shell active={null}>
      <div className={styles.formStack}>
        <div className={styles.authHead}>
          <div className={styles.eyebrowRow}>
            <span className={styles.eyebrow}>
              {BRAND_NAME_FA} · راه‌اندازی کسب‌وکار جدید
            </span>
            <span className={`${styles.pill} ${styles.pillSuccess}`}>
              مرحلهٔ {digits(String(stepIndex + 1))} از {digits(String(STEP_ORDER.length))}
            </span>
          </div>
          <h1>{stepTitle}</h1>
          <p>{STEP_DESCRIPTIONS[step]}</p>
          <p className={styles.fieldHint}>
            {initialState.identity.fullName}
            {initialState.identity.maskedPhone
              ? ` — ${toPersianDigits(initialState.identity.maskedPhone)}`
              : ""}
            <span aria-live="polite">
              {saveState === "saving"
                ? " · در حال ذخیره…"
                : saveState === "saved"
                  ? " · ذخیره شد"
                  : saveState === "error"
                    ? " · ذخیره نشد"
                    : completion > 0
                      ? ` · ${digits(String(completion))} مرحله ذخیره شده`
                      : ""}
            </span>
          </p>
        </div>

        <div
          className={styles.stepper}
          style={{ gridTemplateColumns: `repeat(${STEP_ORDER.length}, minmax(0, 1fr))` }}
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={STEP_ORDER.length}
          aria-valuenow={stepIndex + 1}
          aria-label="پیشرفت راه‌اندازی"
        >
          {STEP_ORDER.map((id, index) => {
            const isActive = index === stepIndex;
            const isDone = index < stepIndex;
            return (
              <div
                key={id}
                className={`${styles.stepSeg} ${isActive ? styles.stepSegActive : ""} ${
                  isDone ? styles.stepSegDone : ""
                }`}
              >
                <span className={styles.stepBar} />
                <span className={styles.stepLbl}>{STEP_SHORT[id]}</span>
              </div>
            );
          })}
        </div>

        {error ? <AuthV20Alert tone="danger">{error}</AuthV20Alert> : null}
        {staleIndustry ? (
          <AuthV20Alert tone="warn">
            نوع کسب‌وکاری که قبلاً انتخاب کرده بودید دیگر در ثبت‌نام عمومی ارائه نمی‌شود.
            لطفاً یک نوع دیگر انتخاب کنید؛ سایر اطلاعات شما حفظ شده است.
          </AuthV20Alert>
        ) : null}

        {step === "industry" ? (
          <fieldset className={styles.field}>
            <legend className={styles.fieldLabel}>
              نوع کسب‌وکار <span aria-hidden="true">*</span>
            </legend>
            <p className={styles.fieldHint}>
              این انتخاب پس از ثبت کسب‌وکار تغییر نمی‌کند و مراحل بعدی راه‌اندازی بر اساس آن تنظیم می‌شود.
            </p>
            <div className={styles.industryGrid} role="radiogroup" aria-label="نوع کسب‌وکار">
              {initialState.industries.map((item) => {
                const selected = industry === item.key;
                return (
                  <label
                    key={item.key}
                    className={`${styles.indCard} ${selected ? styles.indCardSelected : ""}`}
                  >
                    <input
                      type="radio"
                      name="industry"
                      value={item.key}
                      checked={selected}
                      onChange={() => {
                        setIndustry(item.key);
                        setStaleIndustry(false);
                      }}
                      className={styles.srOnly}
                    />
                    <span>{item.label}</span>
                    <span className={styles.indDot} aria-hidden="true" />
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : null}

          {step === "basics" ? (
            <div className={styles.formStack}>
              <div className={styles.fieldRow2}>
                <div className={styles.field}>
                  <label htmlFor="onboarding-business-name" className={styles.fieldLabel}>
                    نام کسب‌وکار *
                  </label>
                  <input
                    id="onboarding-business-name"
                    className={styles.input}
                    value={businessName}
                    onChange={(event) => setBusinessName(event.target.value)}
                    placeholder={industry ? BUSINESS_NAME_EXAMPLES[industry] : "مثلاً فروشگاه بهار"}
                    autoComplete="organization"
                    required
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="onboarding-location-name" className={styles.fieldLabel}>
                    نام شعبهٔ اول
                  </label>
                  <input
                    id="onboarding-location-name"
                    className={styles.input}
                    value={locationName}
                    onChange={(event) => setLocationName(event.target.value)}
                    placeholder="شعبه مرکزی"
                    autoComplete="off"
                  />
                  <span className={styles.fieldHint}>
                    اختیاری؛ اگر خالی بماند «شعبه مرکزی» ثبت می‌شود.
                  </span>
                </div>
              </div>
              <div className={styles.field}>
                <label htmlFor="onboarding-address" className={styles.fieldLabel}>
                  نشانی کسب‌وکار
                </label>
                <input
                  id="onboarding-address"
                  className={styles.input}
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  autoComplete="street-address"
                />
                <span className={styles.fieldHint}>
                  اختیاری؛ روی اسناد و مسیریابی شعبه استفاده می‌شود.
                </span>
              </div>
              <div className={styles.field}>
                <label htmlFor="onboarding-phone" className={styles.fieldLabel}>
                  تلفن کسب‌وکار
                </label>
                <input
                  id="onboarding-phone"
                  className={`${styles.input} ${styles.inputLtr}`}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  dir="ltr"
                  inputMode="tel"
                  autoComplete="tel"
                />
                <span className={styles.fieldHint}>
                  اختیاری؛ شمارهٔ شخصی شما دوباره پرسیده نمی‌شود.
                </span>
              </div>
            </div>
          ) : null}

          {step === "logo" ? (
            <div className={styles.formStack}>
              <div className={styles.setupCard}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
                  {logo ? (
                    <img
                      src={logo.dataUrl}
                      alt="پیش‌نمایش لوگوی کسب‌وکار"
                      style={{
                        height: 80,
                        width: "auto",
                        maxWidth: 192,
                        borderRadius: 6,
                        border: "1px solid var(--v20-border)",
                        background: "var(--v20-bg)",
                        padding: 4,
                      }}
                    />
                  ) : (
                    <div
                      className={styles.fieldHint}
                      style={{
                        display: "flex",
                        height: 80,
                        width: 144,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: 6,
                        border: "1px dashed var(--v20-border-strong)",
                      }}
                    >
                      بدون لوگو
                    </div>
                  )}
                  <div className={styles.field} style={{ flex: 1, minWidth: 180 }}>
                    <input
                      ref={fileInput}
                      id="onboarding-logo"
                      type="file"
                      accept={LOGO_MIME_TYPES.join(",")}
                      aria-label="انتخاب فایل لوگوی کسب‌وکار"
                      disabled={busy}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void uploadLogo(file);
                      }}
                      className={styles.fieldHint}
                    />
                    <span className={styles.fieldHint}>
                      PNG، JPEG، WebP یا SVG — حداکثر {digits(String(Math.floor(LOGO_MAX_BYTES / 1024)))} کیلوبایت.
                    </span>
                  </div>
                </div>
                {logo ? (
                  <div>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSm}`}
                      onClick={() => void removeLogo()}
                      disabled={busy}
                    >
                      حذف لوگو
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {step === "profile" ? (
            <div className={styles.formStack}>
              <div className={styles.field}>
                <label htmlFor="onboarding-email" className={styles.fieldLabel}>
                  ایمیل
                </label>
                <input
                  id="onboarding-email"
                  className={`${styles.input} ${styles.inputLtr}`}
                  type="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setEmailNotice("");
                  }}
                  dir="ltr"
                  autoComplete="email"
                  placeholder="name@example.com"
                />
                <span className={styles.fieldHint}>
                  {emailVerified
                    ? "ایمیل فعلی تأیید شده است."
                    : "برای اطلاع‌رسانی حساس و بازیابی حساب، تأیید ایمیل لازم است."}
                </span>
              </div>
              {emailNotice ? (
                <p className={styles.noticeText} role="status">
                  {emailNotice}
                </p>
              ) : null}
              <div className={styles.field}>
                <label htmlFor="onboarding-national-id" className={styles.fieldLabel}>
                  کد ملی
                </label>
                <input
                  id="onboarding-national-id"
                  className={`${styles.input} ${styles.inputLtr}`}
                  value={nationalId}
                  onChange={(event) => setNationalId(event.target.value)}
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={12}
                  placeholder="۱۰ رقم"
                />
                <span className={styles.fieldHint}>
                  {initialState.identity.hasNationalId
                    ? "کد ملی قبلاً به‌صورت رمزنگاری‌شده ثبت شده است. برای جایگزینی، مقدار تازه را وارد کنید."
                    : "به‌صورت رمزنگاری‌شده ذخیره می‌شود و در فهرست‌های معمولی نمایش داده نمی‌شود."}
                </span>
              </div>
            </div>
          ) : null}

          {step === "review" ? (
            <div className={styles.formStack}>
              <div className={styles.setupCard}>
                <h3>
                  <span>خلاصهٔ راه‌اندازی کسب‌وکار</span>
                  <span className={`${styles.pill} ${styles.pillSuccess}`}>آمادهٔ ساخت</span>
                </h3>
                <div className={styles.buildSteps}>
                  <SummaryRow label="نوع کسب‌وکار" value={industry ? industryLabel(initialState, industry) : "—"} />
                  <SummaryRow label="نام کسب‌وکار" value={businessName || "—"} />
                  <SummaryRow label="شعبهٔ اول" value={locationName || "شعبه مرکزی"} />
                  <SummaryRow label="نشانی" value={address || "—"} />
                  <SummaryRow label="تلفن کسب‌وکار" value={phone || "—"} />
                  <SummaryRow
                    label="ایمیل"
                    value={email ? `${email}${emailVerified ? " (تأییدشده)" : " (تأییدنشده)"}` : "ثبت نشده"}
                  />
                  <SummaryRow
                    label="کد ملی"
                    value={
                      nationalId.trim() || initialState.identity.hasNationalId
                        ? "ثبت می‌شود (رمزنگاری‌شده)"
                        : "ثبت نشده"
                    }
                  />
                  <SummaryRow label="لوگو" value={logo ? "انتخاب شده" : "بدون لوگو"} />
                </div>
              </div>
              {logo ? (
                <div>
                  <img
                    src={logo.dataUrl}
                    alt="پیش‌نمایش لوگوی کسب‌وکار"
                    style={{
                      height: 64,
                      width: "auto",
                      maxWidth: 160,
                      borderRadius: 6,
                      border: "1px solid var(--v20-border)",
                      background: "var(--v20-bg)",
                      padding: 4,
                    }}
                  />
                </div>
              ) : null}
              <div className={styles.opt2faBanner}>
                <div>
                  <strong>تأیید دو‌مرحله‌ای (Google Authenticator) · اختیاری</strong>
                  <small>
                    پس از ساخت کسب‌وکار و ورود به میز کار، از تنظیمات امنیت حساب فعال می‌شود.
                  </small>
                </div>
              </div>
              <div className={styles.sessionOpts}>
                <div className={styles.checkRow}>
                  <label className={styles.checkLabel}>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    <span className={styles.checkText}>
                      <span>
                        اطلاعات بالا را بررسی کردم و تأیید می‌کنم که کسب‌وکار با همین مشخصات ساخته شود.
                      </span>
                    </span>
                  </label>
                </div>
              </div>
            </div>
          ) : null}

          <div className={styles.altActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnFull}`}
              onClick={() => setStepIndex((index) => Math.max(0, index - 1))}
              disabled={stepIndex === 0 || busy || saveState === "saving"}
            >
              بازگشت
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
              onClick={() => void continueStep()}
              disabled={busy || saveState === "saving" || (step === "review" && !confirmed)}
            >
              {step === "review" ? "ثبت کسب‌وکار و ادامه" : "ذخیره و ادامه"}
            </button>
          </div>
          {step === "logo" && !logo ? (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
              onClick={skipLogo}
              disabled={busy || saveState === "saving"}
            >
              رد کردن لوگو
            </button>
          ) : null}

          <p className={styles.fieldHint}>
            نام و شمارهٔ موبایل شما در ثبت‌نام گرفته شده و دوباره پرسیده نمی‌شود. انتخاب برنامه‌ها،
            قیمت‌ها و کیف پول فقط در مرحلهٔ بعد از راه‌اندازی کامل نمایش داده می‌شود.
          </p>
      </div>
    </AuthV20Shell>
  );
}

function industryLabel(state: OnboardingState, industry: Industry): string {
  return state.industries.find((item) => item.key === industry)?.label ?? industry;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.buildRow}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
