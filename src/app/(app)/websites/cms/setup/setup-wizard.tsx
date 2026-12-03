"use client";

/**
 * ساخت سایت — the four-step wizard, in the order an owner actually works in.
 *
 *   ۱ دامنه    — buy one through the platform's registrar, or point one they own.
 *   ۲ CDN      — ArvanCloud in front of the site, or a recorded «بدون CDN».
 *   ۳ نوع سایت — معرفی کسب‌وکار / نمونه‌کار / فروشگاه, plus the plan it runs on.
 *   ۴ ساخت     — the site is created on the CMS and connected to this account.
 *
 * Every answer is saved as it is given (`PATCH /api/cms/website/setup`), so
 * the wizard can be abandoned on a phone and finished on a desk. Which step
 * is "current" is never stored twice: the server derives it from the answers
 * (`src/lib/website/setup.ts`) and this screen renders what it is told.
 *
 * The money is deliberately visible here rather than at the end: a domain is
 * priced before it is ordered, the wallet balance sits next to the price, and
 * the plan's monthly fee is shown on the step that picks it. A business
 * should never meet a charge it did not agree to on the screen before.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  CircleCheckIcon,
  GlobeIcon,
  PlugZapIcon,
  SearchIcon,
  ShieldCheckIcon,
  WandSparklesIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { useMoney } from "@/components/money/money-context";
import {
  buildReadiness,
  CDN_PROVIDER_LABELS,
  completedStepCount,
  currentStep,
  DOMAIN_MODE_LABELS,
  isStepComplete,
  isValidDomain,
  normalizeDomain,
  SITE_TYPE_HINTS,
  SITE_TYPE_LABELS,
  SITE_TYPES,
  WEBSITE_SETUP_STEPS,
  type DomainContact,
  type DomainMode,
  type SiteType,
  type WebsiteSetupState,
  type WebsiteSetupStepKey,
} from "@/lib/website/setup";
import type { WebsitePlan } from "@/lib/website/billing";
import { plansForSiteType } from "@/lib/website/billing";
import {
  EmptyState,
  SectionCard,
  SectionCardSkeleton,
  StatusBadge,
} from "@/app/dashboard/page-chrome";
import { api, ErrorBox, errorMessageOrRaw, Field, InfoBox, inputClass } from "@/app/dashboard/ui";
import { cmsSectionHref } from "../../website-routes";

interface DomainSearch {
  domain: string;
  tld: string;
  period: number;
  availability: "available" | "managedHere" | "registered" | "reservedInPlatform" | "unknown";
  availabilityMessage: string;
  checkedWith: "none" | "platform" | "rdap" | "whois";
  operations: Array<"register" | "transfer" | "renew">;
  quotesRial: Partial<Record<"register" | "transfer" | "renew", number | null>>;
  resellerEnabled: boolean;
  balanceRial: number;
}

export function WebsiteSetupWizard() {
  const [setup, setSetup] = useState<WebsiteSetupState | null>(null);
  const [plans, setPlans] = useState<WebsitePlan[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openStep, setOpenStep] = useState<WebsiteSetupStepKey | null>(null);

  const reload = useCallback(() => {
    setLoading(true);
    Promise.all([
      api<{ setup: WebsiteSetupState; plans: WebsitePlan[] }>("/api/cms/website/setup"),
      api<{ connected: boolean }>("/api/cms/website/state"),
    ]).then(([setupRes, stateRes]) => {
      setLoading(false);
      if (setupRes.ok) {
        setError("");
        setSetup(setupRes.data.setup);
        setPlans(setupRes.data.plans);
      } else {
        setError(errorMessageOrRaw((setupRes.data as { error?: string }).error));
      }
      if (stateRes.ok) {
        setConnected(stateRes.data.connected);
      } else if (setupRes.ok) {
        // Do not silently render a completed wizard as disconnected when the
        // second request failed. Keeping the previous value is safer than
        // replacing it with false during a transient network error.
        setError((stateRes.data as { error?: string }).error ?? "وضعیت اتصال سایت خوانده نشد.");
      }
    });
  }, []);

  useEffect(reload, [reload]);

  const save = useCallback(
    async (patch: Record<string, unknown>): Promise<boolean> => {
      const { ok, data } = await api<{ setup: WebsiteSetupState; error?: string }>("/api/cms/website/setup", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (!ok) {
        toast.error(errorMessageOrRaw(data.error));
        return false;
      }
      setSetup(data.setup);
      return true;
    },
    [],
  );

  if (loading) return <SectionCardSkeleton rows={5} />;
  if (!setup) return <ErrorBox>{error || "وضعیت ساخت سایت خوانده نشد."}</ErrorBox>;

  if (connected || setup.stage === "built") {
    return (
      <SectionCard title="سایت ساخته شده است" description="ساخت سایت کامل شده و این حساب به آن وصل است.">
        <div className="flex flex-wrap gap-2">
          <Button asChild className="px-4">
            <Link href={cmsSectionHref("overview")}>
              <GlobeIcon className="size-4" />
              رفتن به میز کار سایت
            </Link>
          </Button>
          <Button asChild variant="outline" className="px-4">
            <Link href={cmsSectionHref("billing")}>اشتراک و صورت‌حساب</Link>
          </Button>
        </div>
      </SectionCard>
    );
  }

  const active = openStep ?? currentStep(setup);
  const done = completedStepCount(setup);

  return (
    <div className="space-y-4 sm:space-y-5">
      <SectionCard
        title="گام‌های ساخت سایت"
        description={`${toPersianDigits(done)} گام از ${toPersianDigits(WEBSITE_SETUP_STEPS.length)} گام انجام شده است.`}
      >
        <ol className="space-y-2">
          {WEBSITE_SETUP_STEPS.map((step, index) => {
            const complete = isStepComplete(setup, step.key);
            return (
              <li key={step.key}>
                <button
                  type="button"
                  onClick={() => setOpenStep(step.key)}
                  aria-current={active === step.key ? "step" : undefined}
                  className={`flex w-full items-start gap-2.5 rounded-xl border p-3 text-start transition-colors ${
                    active === step.key
                      ? "border-amber-200 dark:border-amber-500/30 bg-amber-100 dark:bg-amber-500/20 text-amber-950 dark:text-amber-200"
                      : "border-border bg-card hover:bg-muted"
                  }`}
                >
                  {complete ? (
                    <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-bold">
                      {toPersianDigits(index + 1)}
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{step.title}</span>
                    <span className="mt-0.5 block text-xs leading-5 opacity-80">{step.description}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </SectionCard>

      {active === "domain" ? <DomainStep setup={setup} save={save} onOrdered={reload} /> : null}
      {active === "cdn" ? <CdnStep setup={setup} save={save} /> : null}
      {active === "type" ? <TypeStep setup={setup} plans={plans} save={save} /> : null}
      {active === "build" ? <BuildStep setup={setup} plans={plans} onBuilt={reload} /> : null}

      <SectionCard
        title="سایت از قبل دارید؟"
        description="اگر سایتی روی سایت‌ساز بیزامیز ساخته‌اید، به‌جای ساخت دوباره آن را در «اتصال‌های فنی» وصل کنید؛ همین‌که وصل شد، همین‌جا دیده می‌شود."
      >
        <Button asChild variant="outline" className="px-4">
          <Link href="/settings/connections?tab=website">اتصال سایت موجود</Link>
        </Button>
      </SectionCard>
    </div>
  );
}

const EMPTY_CONTACT: DomainContact = {
  first_name: "",
  last_name: "",
  company_name: "",
  email: "",
  phone: "",
  address: "",
  city: "",
  state: "",
  postcode: "",
  country: "IR",
};

const REQUIRED_CONTACT_FIELDS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "address",
  "city",
  "state",
  "postcode",
  "country",
] as const;

const AVAILABILITY_LABELS: Record<DomainSearch["availability"], string> = {
  available: "آزاد",
  managedHere: "ثبت‌شده برای همین سایت",
  registered: "قبلاً ثبت شده",
  reservedInPlatform: "در حال مدیریت در پلتفرم",
  unknown: "نامشخص",
};

const AVAILABILITY_TONE: Record<
  DomainSearch["availability"],
  "positive" | "active" | "danger" | "neutral"
> = {
  available: "positive",
  managedHere: "positive",
  registered: "active",
  reservedInPlatform: "active",
  unknown: "neutral",
};

function DomainStep({
  setup,
  save,
  onOrdered,
}: {
  setup: WebsiteSetupState;
  save: (patch: Record<string, unknown>) => Promise<boolean>;
  onOrdered: () => void;
}) {
  const [domain, setDomain] = useState(setup.domain ?? "");
  const [mode, setMode] = useState<DomainMode>(setup.domainMode);
  const [years, setYears] = useState(setup.domainYears);
  const [search, setSearch] = useState<DomainSearch | null>(null);
  const [contact, setContact] = useState<DomainContact>({
    ...EMPTY_CONTACT,
    ...(setup.domainContact ?? {}),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A domain's price and the wallet balance are money: they follow the
  // business's chosen display unit, like every other amount on the platform.
  const money = useMoney();

  const valid = isValidDomain(domain);
  const normalised = normalizeDomain(domain);
  const contactValid = REQUIRED_CONTACT_FIELDS.every((field) => contact[field].trim());
  const priceRial = search?.quotesRial.register ?? null;

  const updateContact = (field: keyof DomainContact, value: string) => {
    setContact((current) => ({ ...current, [field]: value }));
  };

  const checkDomain = async () => {
    setBusy(true);
    setError("");
    setSearch(null);
    const { ok, data } = await api<{ search: DomainSearch; error?: string }>(
      `/api/cms/website/domain/search?domain=${encodeURIComponent(normalised)}&period=${years}`,
    );
    setBusy(false);
    if (!ok) {
      setError(errorMessageOrRaw(data.error));
      return;
    }
    setSearch(data.search);
    // Persist the domain and the contact the owner already typed, so a reload
    // or another device does not lose the registrant details.
    await save({
      domain: normalised,
      domainMode: mode,
      domainYears: years,
      ...(mode === "buy" ? { domainContact: contact } : {}),
    });
  };

  const order = async () => {
    setBusy(true);
    setError("");
    const saved = await save({
      domain: normalised,
      domainMode: "buy",
      domainYears: years,
      domainContact: contact,
    });
    if (!saved) {
      setBusy(false);
      return;
    }
    const { ok, data } = await api<{ error?: string; order?: { unpaid: boolean } }>(
      "/api/cms/website/domain/order",
      {
        method: "POST",
        body: JSON.stringify({
          domain: normalised,
          operation: "register",
          period: years,
          contact,
          ...(setup.domainIrnicHandles ? { irnicHandles: setup.domainIrnicHandles } : {}),
        }),
      },
    );
    setBusy(false);
    if (!ok) {
      setError(errorMessageOrRaw(data.error));
      return;
    }
    toast.success(
      data.order?.unpaid
        ? "سفارش دامنه ثبت شد؛ هزینهٔ آن پرداخت‌نشده مانده است."
        : "سفارش دامنه ثبت شد.",
    );
    onOrdered();
  };

  return (
    <SectionCard
      title="۱ — دامنه"
      description="آدرس سایت. دامنه‌ای که دارید را وصل کنید، یا از همین‌جا بخرید — هزینهٔ خرید از اعتبار پلتفرم کم می‌شود."
      actions={
        setup.domainStatus !== "pending" ? (
          <StatusBadge
            tone={
              setup.domainStatus === "registered"
                ? "positive"
                : setup.domainStatus === "failed"
                  ? "danger"
                  : "active"
            }
          >
            {setup.domainStatus === "registered"
              ? "ثبت‌شده"
              : setup.domainStatus === "ordered"
                ? "در حال ثبت"
                : "ناموفق"}
          </StatusBadge>
        ) : null
      }
    >
      <ErrorBox>{error}</ErrorBox>

      <div className="mb-4 flex flex-wrap gap-2">
        {(Object.keys(DOMAIN_MODE_LABELS) as DomainMode[]).map((value) => (
          <Button
            key={value}
            type="button"
            variant={mode === value ? "default" : "outline"}
            onClick={() => {
              setMode(value);
              // A search is specific to the mode: a taken name is fine to point
              // here, but cannot be bought again.
              setSearch(null);
              setError("");
              void save({ domainMode: value });
            }}
          >
            {value === "own" ? <PlugZapIcon className="size-4" /> : <GlobeIcon className="size-4" />}
            {DOMAIN_MODE_LABELS[value]}
          </Button>
        ))}
      </div>

      <Field label="دامنه" hint="فقط میزبان — مثل acme.ir">
        <input
          className={inputClass}
          dir="ltr"
          placeholder="acme.ir"
          value={domain}
          onChange={(event) => {
            setDomain(event.target.value);
            setSearch(null);
          }}
        />
      </Field>

      {mode === "buy" ? (
        <Field label="مدت ثبت (سال)">
          <select
            className={inputClass}
            value={years}
            onChange={(event) => {
              const next = Number(toLatinDigits(event.target.value));
              setYears(next);
              setSearch(null);
              void save({ domainYears: next });
            }}
          >
            {[1, 2, 3, 4, 5].map((value) => (
              <option key={value} value={value}>
                {toPersianDigits(value)} سال
              </option>
            ))}
          </select>
        </Field>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={!valid || busy}
          onClick={() => void checkDomain()}
        >
          <SearchIcon className="size-4" />
          {busy ? "در حال بررسی…" : "بررسی دامنه"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!valid || busy}
          onClick={async () => {
            const saved = await save({ domain: normalised, domainMode: mode });
            if (saved) toast.success("دامنه ذخیره شد.");
          }}
        >
          ذخیرهٔ دامنه
        </Button>
      </div>

      {mode === "own" ? (
        <InfoBox>
          دامنه را نگه دارید؛ در گام بعد CDN آروان و نیم‌سرورها را می‌گیرید و بعد از ساخت سایت،
          نیم‌سرورها را در پنل ثبت‌کنندهٔ دامنه‌تان می‌گذارید.
        </InfoBox>
      ) : null}

      {search ? (
        <div className="mt-4 rounded-xl border border-border bg-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm leading-6 text-foreground">
              <span dir="ltr" className="font-medium">
                {search.domain}
              </span>
            </p>
            <StatusBadge tone={AVAILABILITY_TONE[search.availability]}>
              {AVAILABILITY_LABELS[search.availability]}
            </StatusBadge>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{search.availabilityMessage}</p>

          {search.availability === "available" || search.availability === "unknown" ? (
            priceRial === null || priceRial === undefined ? (
              <p className="mt-3 text-sm text-foreground">
                قیمت این دامنه به ارز «{search.tld}» قابل محاسبه نیست؛ با پشتیبانی تماس بگیرید.
              </p>
            ) : (
              <>
                <p className="mt-3 text-sm leading-6 text-foreground">
                  قیمت ثبت برای {toPersianDigits(search.period)} سال:{" "}
                  <span className="font-bold">{money.format(priceRial)}</span>
                </p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  اعتبار فعلی شما: {money.format(search.balanceRial)}
                </p>
                {search.availability === "unknown" ? (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    وضعیت قطعی نشد؛ اگر دامنه آزاد باشد ثبت می‌شود، وگرنه ثبت‌کننده درخواست را رد می‌کند.
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={
                      busy ||
                      !search.resellerEnabled ||
                      !contactValid ||
                      search.balanceRial < priceRial
                    }
                    onClick={() => void order()}
                  >
                    {busy ? "در حال ثبت سفارش…" : "خرید و ثبت دامنه"}
                  </Button>
                  {search.balanceRial < priceRial ? (
                    <Button asChild variant="outline" className="px-4">
                      <Link href="/settings/billing">افزایش اعتبار</Link>
                    </Button>
                  ) : null}
                </div>
                {!contactValid ? (
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    برای ثبت، اطلاعات ثبت‌کننده را کامل کنید.
                  </p>
                ) : null}
              </>
            )
          ) : null}

          {search.availability === "registered" ? (
            <InfoBox>
              این دامنه قبلاً ثبت شده است. اگر مالک آن هستید، حالت «دامنه دارم» را انتخاب کنید تا
              DNS و CDN را روی همین سایت تنظیم کنیم.
            </InfoBox>
          ) : null}

          {search.availability === "managedHere" ? (
            <InfoBox>این دامنه از قبل برای همین سایت در پلتفرم مدیریت می‌شود.</InfoBox>
          ) : null}

          {search.availability === "reservedInPlatform" ? (
            <InfoBox>این دامنه در یک گردش‌کار دیگر پلتفرم رزرو شده است.</InfoBox>
          ) : null}
        </div>
      ) : null}

      {mode === "buy" ? (
        <div className="mt-5 rounded-xl border border-border p-3">
          <p className="text-sm font-medium text-foreground">اطلاعات ثبت‌کننده</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            این اطلاعات فقط برای ثبت دامنه به ثبت‌کننده ارسال می‌شود.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="نام">
              <input
                className={inputClass}
                value={contact.first_name}
                onChange={(event) => updateContact("first_name", event.target.value)}
              />
            </Field>
            <Field label="نام خانوادگی">
              <input
                className={inputClass}
                value={contact.last_name}
                onChange={(event) => updateContact("last_name", event.target.value)}
              />
            </Field>
            <Field label="ایمیل">
              <input
                className={inputClass}
                dir="ltr"
                type="email"
                value={contact.email}
                onChange={(event) => updateContact("email", event.target.value)}
              />
            </Field>
            <Field label="تلفن">
              <input
                className={inputClass}
                dir="ltr"
                value={contact.phone}
                onChange={(event) => updateContact("phone", event.target.value)}
              />
            </Field>
            <Field label="شرکت (اختیاری)">
              <input
                className={inputClass}
                value={contact.company_name ?? ""}
                onChange={(event) => updateContact("company_name", event.target.value)}
              />
            </Field>
            <Field label="کد پستی">
              <input
                className={inputClass}
                dir="ltr"
                value={contact.postcode}
                onChange={(event) => updateContact("postcode", event.target.value)}
              />
            </Field>
            <Field label="نشانی">
              <input
                className={inputClass}
                value={contact.address}
                onChange={(event) => updateContact("address", event.target.value)}
              />
            </Field>
            <Field label="شهر">
              <input
                className={inputClass}
                value={contact.city}
                onChange={(event) => updateContact("city", event.target.value)}
              />
            </Field>
            <Field label="استان">
              <input
                className={inputClass}
                value={contact.state}
                onChange={(event) => updateContact("state", event.target.value)}
              />
            </Field>
            <Field label="کشور">
              <input
                className={inputClass}
                dir="ltr"
                value={contact.country}
                onChange={(event) => updateContact("country", event.target.value)}
              />
            </Field>
          </div>
        </div>
      ) : null}
    </SectionCard>
  );
}

/* ------------------------------------------------------------------ */
/* ۲ — CDN                                                              */
/* ------------------------------------------------------------------ */

function CdnStep({
  setup,
  save,
}: {
  setup: WebsiteSetupState;
  save: (patch: Record<string, unknown>) => Promise<boolean>;
}) {
  return (
    <SectionCard
      title="۲ — CDN و DNS"
      description="سایت به‌صورت پیش‌فرض پشت ابر آروان می‌رود: سرعت بیشتر، گواهی SSL و محافظت. تنظیمات پیشرفته لازم نیست."
      actions={
        <StatusBadge
          tone={
            setup.cdnStatus === "active"
              ? "positive"
              : setup.cdnStatus === "failed"
                ? "danger"
                : "active"
          }
        >
          {setup.cdnStatus === "active"
            ? "فعال"
            : setup.cdnStatus === "failed"
              ? "ناموفق"
              : setup.cdnStatus === "requested"
                ? "در انتظار فعال‌سازی"
                : "آماده"}
        </StatusBadge>
      }
    >
      <InfoBox>
        پس از ساخت سایت، زون ابر آروان برای دامنهٔ شما ساخته می‌شود. اگر دامنه را از همین‌جا
        خریده باشید، نیم‌سرورها از قبل روی آروان تنظیم شده‌اند؛ اگر دامنهٔ خودتان را آورده‌اید،
        نیم‌سرورهای نمایش‌داده‌شده را در پنل ثبت‌کنندهٔ دامنه بگذارید.
      </InfoBox>
      <div className="mt-3">
        <Button
          type="button"
          onClick={async () => {
            if (await save({ cdnProvider: "arvancloud", cdnStatus: "requested" })) {
              toast.success("CDN آروان برای این سایت ثبت شد.");
            }
          }}
        >
          <ShieldCheckIcon className="size-4" />
          تأیید CDN آروان
        </Button>
      </div>
    </SectionCard>
  );
}

/* ------------------------------------------------------------------ */
/* ۳ — نوع سایت و طرح                                                   */
/* ------------------------------------------------------------------ */

function TypeStep({
  setup,
  plans,
  save,
}: {
  setup: WebsiteSetupState;
  plans: WebsitePlan[];
  save: (patch: Record<string, unknown>) => Promise<boolean>;
}) {
  const [type, setType] = useState<SiteType>(setup.siteType);
  const [name, setName] = useState(setup.siteName ?? "");
  const [planKey, setPlanKey] = useState(setup.planKey ?? "");
  const available = plansForSiteType(plans, type);
  const money = useMoney();

  return (
    <SectionCard
      title="۳ — نوع سایت"
      description="بلوک‌ها و محتوای اولیهٔ سایت از این انتخاب می‌آید. بعداً هم می‌توانید محتوا را تغییر دهید."
    >
      <div className="mb-4 grid gap-2 sm:grid-cols-3">
        {SITE_TYPES.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setType(value);
              setPlanKey("");
              void save({ siteType: value });
            }}
            className={`rounded-xl border p-3 text-start transition-colors ${
              type === value ? "border-amber-200 dark:border-amber-500/30 bg-amber-100 dark:bg-amber-500/20 text-amber-950 dark:text-amber-200" : "border-border bg-card hover:bg-muted"
            }`}
          >
            <span className="block text-sm font-medium">{SITE_TYPE_LABELS[value]}</span>
            <span className="mt-0.5 block text-xs leading-5 opacity-80">{SITE_TYPE_HINTS[value]}</span>
          </button>
        ))}
      </div>

      <Field label="نام سایت" hint="همان چیزی که در عنوان صفحه‌ها و بالای سایت دیده می‌شود.">
        <input
          className={inputClass}
          placeholder="کافه اصفهان"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>

      <Field label="طرح اشتراک سایت" hint="هزینهٔ ماهانهٔ سایت از اعتبار پلتفرم کم می‌شود.">
        {available.length === 0 ? (
          <EmptyState>برای این نوع سایت هنوز طرحی تعریف نشده است؛ می‌توانید بدون طرح ادامه دهید.</EmptyState>
        ) : (
          <select className={inputClass} value={planKey} onChange={(event) => setPlanKey(event.target.value)}>
            <option value="">بدون طرح (بعداً انتخاب می‌کنم)</option>
            {available.map((plan) => (
              <option key={plan.key} value={plan.key}>
                {plan.name} — ماهانه {money.format(plan.monthlyPriceRial)}
              </option>
            ))}
          </select>
        )}
      </Field>

      <Button
        type="button"
        disabled={!name.trim()}
        onClick={async () => {
          if (await save({ siteType: type, siteName: name.trim(), planKey: planKey || null })) {
            toast.success("نوع سایت ذخیره شد.");
          }
        }}
      >
        ذخیره و ادامه
      </Button>
    </SectionCard>
  );
}

/* ------------------------------------------------------------------ */
/* ۴ — ساخت                                                             */
/* ------------------------------------------------------------------ */

function BuildStep({
  setup,
  plans,
  onBuilt,
}: {
  setup: WebsiteSetupState;
  plans: WebsitePlan[];
  onBuilt: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readiness = buildReadiness(setup);
  const plan = plans.find((row) => row.key === setup.planKey) ?? null;
  const money = useMoney();

  return (
    <SectionCard
      title="۴ — ساخت سایت"
      description="سایت روی سایت‌ساز ساخته می‌شود، کلید دسترسی آن صادر و رمزنگاری‌شده ذخیره می‌شود، و اشتراک طرح انتخابی شروع می‌شود."
    >
      <ErrorBox>{error}</ErrorBox>
      <dl className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">دامنه</dt>
          <dd dir="ltr" className="mt-0.5 truncate text-sm font-medium text-foreground">
            {setup.domain ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">CDN</dt>
          <dd className="mt-0.5 text-sm font-medium text-foreground">{CDN_PROVIDER_LABELS[setup.cdnProvider]}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">نوع سایت</dt>
          <dd className="mt-0.5 text-sm font-medium text-foreground">{SITE_TYPE_LABELS[setup.siteType]}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">طرح</dt>
          <dd className="mt-0.5 text-sm font-medium text-foreground">
            {plan ? `${plan.name} — ماهانه ${money.format(plan.monthlyPriceRial)}` : "بدون طرح"}
          </dd>
        </div>
      </dl>

      {!readiness.ok ? <InfoBox>{readiness.reason}</InfoBox> : null}

      <Button
        type="button"
        disabled={!readiness.ok || busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          const { ok, data } = await api<{ error?: string }>("/api/cms/website/setup/build", { method: "POST" });
          setBusy(false);
          if (!ok) {
            setError(errorMessageOrRaw(data.error));
            return;
          }
          toast.success("سایت ساخته شد.");
          onBuilt();
        }}
      >
        <WandSparklesIcon className="size-4" />
        {busy ? "در حال ساخت سایت…" : "ساخت سایت"}
      </Button>

      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        پس از ساخت، از «میز کار سایت» می‌توانید DNS را بررسی کنید، پیش‌نمایش زنده را ببینید و صفحه‌ها،
        منو، فرم‌ها و «پنل کامل سایت» را همین‌جا مدیریت کنید.
      </p>
    </SectionCard>
  );
}
