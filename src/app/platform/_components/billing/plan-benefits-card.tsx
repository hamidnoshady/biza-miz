"use client";

/**
 * #1379 — canonical plan benefits (ESH-193 / migration 0309).
 *
 * The Plan Builder's second commercial layer: one row per stable benefit
 * identity on a plan, choosing included / discounted / uncovered, optional
 * policy version, approval and provider-cost handling. Reads are billing.view;
 * writes are billing.manage and audited. The card also previews which approved
 * rows are effective for a given tenant policy version (the same rule the
 * canonical resolver uses) without changing any data.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Loader2Icon, PencilIcon, PlusIcon } from "lucide-react";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { parseBenefitId } from "@/lib/billing/resolver/identities";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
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

type Inclusion = "included" | "discounted" | "uncovered";
type ProviderCostPolicy = "" | "pass_through" | "absorbed";

interface PlanBenefit {
  benefitId: string;
  benefitKind: string;
  capabilityKey: string;
  serviceKind: string | null;
  serviceKey: string | null;
  meterKey: string | null;
  inclusion: Inclusion;
  discountBasisPoints: number;
  chargesTariffWhenIncluded: boolean;
  providerCostPolicy: "pass_through" | "absorbed" | null;
  approved: boolean;
  policyVersion: number;
  updatedBy: string | null;
  updatedAt: string;
}

interface BenefitsPayload {
  planKey: string;
  planStatus: string;
  benefits: PlanBenefit[];
  preview: { policyVersion: number; effective: PlanBenefit[] };
  error?: string;
}

const KIND_LABELS: Record<string, string> = {
  access: "دسترسی",
  setup_once: "راه‌اندازی یک‌بار",
  enabled_time: "اجرت زمان فعال",
  metered_usage: "مصرف متریک",
  allowance_overage: "مازاد سهمیه",
  provider_cost: "هزینهٔ ارائه‌دهنده",
};

const INCLUSION_LABELS: Record<Inclusion, string> = {
  included: "شامل در پلن",
  discounted: "تخفیف‌دار",
  uncovered: "خارج از پوشش",
};

const PROVIDER_POLICY_LABELS: Record<Exclude<ProviderCostPolicy, "">, string> = {
  pass_through: "عبور مستقیم به کسب‌وکار",
  absorbed: "جذب توسط پلتفرم",
};

function percentLabel(basisPoints: number): string {
  const value = basisPoints / 100;
  const text = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  return `${toPersianDigits(text)}٪`;
}

function inclusionSummary(benefit: Pick<PlanBenefit, "inclusion" | "discountBasisPoints" | "chargesTariffWhenIncluded" | "providerCostPolicy">): string {
  const parts = [INCLUSION_LABELS[benefit.inclusion]];
  if (benefit.inclusion === "discounted") parts.push(percentLabel(benefit.discountBasisPoints));
  if (benefit.inclusion === "included" && benefit.chargesTariffWhenIncluded) {
    parts.push("با محاسبهٔ تعرفهٔ منتشرشده");
  }
  if (benefit.providerCostPolicy) parts.push(PROVIDER_POLICY_LABELS[benefit.providerCostPolicy]);
  return parts.join(" · ");
}

function benefitErrorText(code: string, status: number): string {
  switch (code) {
    case "benefit_version_conflict":
      return "این مزیت هم‌زمان تغییر کرده است؛ فهرست تازه بارگذاری شد. برای اعمال دوباره، ردیف را از فهرست تازه ویرایش کنید.";
    case "plan_retired":
      return "پلن بازنشسته قابل ویرایش نیست.";
    case "plan_not_found":
      return "پلن پیدا نشد.";
    case "policy_version_not_found":
      return "نسخهٔ سیاست انتخاب‌شده وجود ندارد.";
    case "invalid_benefit_id":
      return "شناسهٔ مزیت معتبر نیست؛ از شناسهٔ پایدار مانند service:app:accounting/setup_once@services.activation استفاده کنید.";
    case "invalid_inclusion":
      return "نوع پوشش نامعتبر است.";
    case "invalid_discount":
      return "درصد تخفیف باید بین ۰ تا ۱۰۰ باشد و فقط برای پوشش تخفیف‌دار ثبت شود.";
    case "invalid_charge_policy":
      return "محاسبهٔ تعرفه فقط برای پوشش «شامل در پلن» مجاز است.";
    case "invalid_provider_cost_policy":
      return "سیاست هزینهٔ ارائه‌دهنده فقط برای مزیت provider_cost مجاز است.";
    case "invalid_approved":
      return "وضعیت تأیید نامعتبر است.";
    case "invalid_policy_version":
      return "نسخهٔ سیاست باید عدد صحیح نامنفی باشد.";
    case "invalid_expected_version":
      return "نسخهٔ مبنا نامعتبر است؛ فهرست را دوباره بارگذاری کنید.";
    default:
      if (status === 403) return "دسترسی مدیریت صورت‌حساب لازم است.";
      if (status === 401) return "برای این تغییر ورود دوباره لازم است.";
      return "ذخیرهٔ مزیت انجام نشد.";
  }
}

export function PlanBenefitsCard({
  planKey,
  planName,
  retired,
}: {
  planKey: string;
  planName: string;
  retired: boolean;
}) {
  const can = useCan();
  const canManage = can("billing.manage") && !retired;
  const [benefits, setBenefits] = useState<PlanBenefit[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [previewVersion, setPreviewVersion] = useState("0");

  const [benefitId, setBenefitId] = useState("");
  const [inclusion, setInclusion] = useState<Inclusion>("included");
  const [discountPercent, setDiscountPercent] = useState("");
  const [chargesTariff, setChargesTariff] = useState(false);
  const [providerPolicy, setProviderPolicy] = useState<ProviderCostPolicy>("");
  const [approved, setApproved] = useState(false);
  const [policyVersion, setPolicyVersion] = useState("0");
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(() => JSON.stringify({ benefitId: "", inclusion: "included", discountPercent: "", chargesTariff: false, providerPolicy: "", approved: false, policyVersion: "0" }));
  const applyBaseline = useCallback((v: { benefitId: string; inclusion: Inclusion; discountPercent: string; chargesTariff: boolean; providerPolicy: ProviderCostPolicy; approved: boolean; policyVersion: string }) => setBaseline(JSON.stringify(v)), []);
  const formState = { benefitId, inclusion, discountPercent, chargesTariff, providerPolicy, approved, policyVersion };
  useUnsavedForm(canManage && JSON.stringify(formState) !== baseline);

  const resetForm = useCallback(() => {
    setBenefitId("");
    setInclusion("included");
    setDiscountPercent("");
    setChargesTariff(false);
    setProviderPolicy("");
    setApproved(false);
    setPolicyVersion("0");
    setExpectedUpdatedAt(null);
    setConflict(false);
    applyBaseline({ benefitId: "", inclusion: "included", discountPercent: "", chargesTariff: false, providerPolicy: "", approved: false, policyVersion: "0" });
  }, [applyBaseline]);

  const load = useCallback(async () => {
    setLoadError("");
    const result = await api<BenefitsPayload>(
      `/api/platform/billing/plans/${encodeURIComponent(planKey)}/benefits`,
    );
    if (result.ok) {
      setBenefits(result.data.benefits ?? []);
    } else {
      setBenefits([]);
      setLoadError(result.data.error === "plan_not_found" ? "پلن پیدا نشد." : "بارگذاری مزایای پلن ممکن نشد.");
    }
  }, [planKey]);

  useEffect(() => {
    setBenefits(null);
    setError("");
    setInfo("");
    setPreviewVersion("0");
    resetForm();
    void load();
  }, [load, resetForm]);

  const parsedIdentity = useMemo(
    () => (benefitId.trim().length >= 5 && benefitId.trim().length <= 300 ? parseBenefitId(benefitId.trim()) : null),
    [benefitId],
  );
  const isProviderCost = parsedIdentity?.kind === "provider_cost";

  const previewPolicyNumber = useMemo(() => {
    const normalized = toLatinDigits(previewVersion.trim() || "0").replace(/[^\d]/g, "");
    const value = Number(normalized || "0");
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }, [previewVersion]);

  const effectiveBenefits = useMemo(
    () => (benefits ?? []).filter((benefit) => benefit.approved && benefit.policyVersion <= previewPolicyNumber),
    [benefits, previewPolicyNumber],
  );

  function startEdit(benefit: PlanBenefit) {
    setError("");
    setInfo("");
    setConflict(false);
    setBenefitId(benefit.benefitId);
    setInclusion(benefit.inclusion);
    setDiscountPercent(
      benefit.inclusion === "discounted" ? String(benefit.discountBasisPoints / 100) : "",
    );
    setChargesTariff(benefit.chargesTariffWhenIncluded);
    setProviderPolicy(benefit.providerCostPolicy ?? "");
    setApproved(benefit.approved);
    setPolicyVersion(String(benefit.policyVersion));
    setExpectedUpdatedAt(benefit.updatedAt);
    applyBaseline({
      benefitId: benefit.benefitId,
      inclusion: benefit.inclusion,
      discountPercent: benefit.inclusion === "discounted" ? String(benefit.discountBasisPoints / 100) : "",
      chargesTariff: benefit.chargesTariffWhenIncluded,
      providerPolicy: benefit.providerCostPolicy ?? "",
      approved: benefit.approved,
      policyVersion: String(benefit.policyVersion),
    });
  }

  async function saveBenefit(ev: FormEvent) {
    ev.preventDefault();
    if (conflict) return;
    setError("");
    setInfo("");
    const trimmedId = benefitId.trim();
    if (!parsedIdentity || trimmedId.length < 5 || trimmedId.length > 300) {
      setError(benefitErrorText("invalid_benefit_id", 400));
      return;
    }

    let discountBasisPoints = 0;
    if (inclusion === "discounted") {
      const normalized = toLatinDigits(discountPercent.trim()).replace(/[٬,\s]/g, "").replace("٫", ".");
      const value = Number(normalized);
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(normalized) || !Number.isFinite(value) || value <= 0 || value > 100) {
        setError(benefitErrorText("invalid_discount", 400));
        return;
      }
      discountBasisPoints = Math.round(value * 100);
    }

    const normalizedVersion = toLatinDigits(policyVersion.trim() || "0");
    const parsedPolicyVersion = Number(normalizedVersion);
    if (!/^\d+$/.test(normalizedVersion) || !Number.isSafeInteger(parsedPolicyVersion) || parsedPolicyVersion > 1_000_000) {
      setError(benefitErrorText("invalid_policy_version", 400));
      return;
    }

    setBusy(true);
    const result = await api<{ benefit?: PlanBenefit; error?: string; currentUpdatedAt?: string | null }>(
      `/api/platform/billing/plans/${encodeURIComponent(planKey)}/benefits`,
      {
        method: "POST",
        body: JSON.stringify({
          benefitId: trimmedId,
          inclusion,
          discountBasisPoints,
          chargesTariffWhenIncluded: inclusion === "included" ? chargesTariff : false,
          providerCostPolicy: isProviderCost && providerPolicy ? providerPolicy : null,
          approved,
          policyVersion: parsedPolicyVersion,
          expectedUpdatedAt,
        }),
      },
    );
    setBusy(false);
    if (result.ok) {
      setInfo(expectedUpdatedAt ? "مزیت پلن به‌روزرسانی شد." : "مزیت پلن ذخیره شد.");
      resetForm();
      await load();
      return;
    }
    setError(benefitErrorText(result.data.error ?? "", result.status));
    if (result.data.error === "benefit_version_conflict") {
      // Keep the stale token and form values: an immediate retry must not
      // overwrite the concurrent edit with the fresher version. The operator
      // must explicitly re-edit the row from the refreshed list.
      setConflict(true);
      await load();
    }
  }

  return (
    <Card title={`مزایای پلن «${planName}»`}>
      <InfoBox>
        هر ردیف با شناسهٔ پایدار مزیت تعریف می‌شود و فقط ردیف <strong>تأییدشده</strong> با نسخهٔ سیاست
        کمتر یا مساوی نسخهٔ کسب‌وکار در قیمت‌گذاری اثر دارد. ردیف تأییدنشده بی‌اثر است.
      </InfoBox>
      {retired && (
        <InfoBox>پلن بازنشسته است؛ مزایای آن فقط خواندنی و به‌عنوان سند تاریخی نگهداری می‌شود.</InfoBox>
      )}
      {loadError && <ErrorBox>{loadError}</ErrorBox>}
      {error && <ErrorBox>{error}</ErrorBox>}
      {info && <InfoBox>{info}</InfoBox>}

      {canManage && (
        <form onSubmit={saveBenefit} className="mb-4 rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-foreground">
              {expectedUpdatedAt ? "ویرایش مزیت پلن" : "افزودن / به‌روزرسانی مزیت پلن"}
            </p>
            {expectedUpdatedAt && (
              <Button variant="ghost" onClick={resetForm} disabled={busy}>
                <PlusIcon className="size-4" />
                ردیف جدید
              </Button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field
              label="شناسهٔ پایدار مزیت (benefitId)"
              hint={
                parsedIdentity
                  ? `نوع: ${KIND_LABELS[parsedIdentity.kind] ?? parsedIdentity.kind} · قابلیت: ${parsedIdentity.capabilityKey}`
                  : "مثلاً service:app:accounting/setup_once@services.activation"
              }
            >
              <input
                dir="ltr"
                className={inputClass}
                value={benefitId}
                onChange={(event) => setBenefitId(event.target.value)}
                disabled={busy || expectedUpdatedAt !== null}
                placeholder="service:app:accounting/setup_once@services.activation"
              />
            </Field>
            <Field label="نوع پوشش">
              <select
                className={selectClass}
                value={inclusion}
                onChange={(event) => setInclusion(event.target.value as Inclusion)}
                disabled={busy}
              >
                <option value="included">شامل در پلن</option>
                <option value="discounted">تخفیف‌دار</option>
                <option value="uncovered">خارج از پوشش</option>
              </select>
            </Field>
            {inclusion === "discounted" && (
              <Field label="درصد تخفیف (۰ تا ۱۰۰)">
                <PersianNumberInput
                  className={inputClass}
                  inputMode="decimal"
                  value={discountPercent}
                  onChange={(event) => setDiscountPercent(event.target.value)}
                  disabled={busy}
                  placeholder="مثلاً ۲۰"
                />
              </Field>
            )}
            <Field
              label="نسخهٔ سیاست"
              hint="۰ برای همهٔ کسب‌وکارهای legacy؛ n فقط برای کسب‌وکارهای ثبت‌نام‌شده در نسخهٔ n و بالاتر."
            >
              <PersianNumberInput
                className={inputClass}
                inputMode="numeric"
                value={policyVersion}
                onChange={(event) => setPolicyVersion(event.target.value)}
                disabled={busy}
              />
            </Field>
            {isProviderCost && (
              <Field label="سیاست هزینهٔ ارائه‌دهنده">
                <select
                  className={selectClass}
                  value={providerPolicy}
                  onChange={(event) => setProviderPolicy(event.target.value as ProviderCostPolicy)}
                  disabled={busy}
                >
                  <option value="">بدون تعیین</option>
                  <option value="pass_through">عبور مستقیم به کسب‌وکار</option>
                  <option value="absorbed">جذب توسط پلتفرم</option>
                </select>
              </Field>
            )}
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-4 text-sm">
            {inclusion === "included" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={chargesTariff}
                  onChange={(event) => setChargesTariff(event.target.checked)}
                  disabled={busy}
                />
                با وجود پوشش، تعرفهٔ منتشرشده محاسبه شود
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={approved}
                onChange={(event) => setApproved(event.target.checked)}
                disabled={busy}
              />
              تأییدشده (فعال در قیمت‌گذاری)
            </label>
          </div>
          <Button type="submit" disabled={busy || conflict}>
            {busy ? <Loader2Icon className="size-4 animate-spin" /> : <PencilIcon className="size-4" />}
            {expectedUpdatedAt ? "ذخیرهٔ تغییرات مزیت" : "ذخیرهٔ مزیت"}
          </Button>
        </form>
      )}

      {!benefits ? (
        <SkeletonRows rows={3} />
      ) : benefits.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          برای این پلن هنوز مزیت تجاری تعریف نشده است.
        </p>
      ) : (
        <div className="space-y-2">
          {benefits.map((benefit) => (
            <div
              key={benefit.benefitId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="min-w-0">
                <p className="wrap-anywhere text-sm font-medium text-foreground" dir="ltr">
                  {benefit.benefitId}
                </p>
                <p className="text-xs text-muted-foreground">
                  {KIND_LABELS[benefit.benefitKind] ?? benefit.benefitKind}
                  {" · "}
                  {inclusionSummary(benefit)}
                  {" · "}
                  نسخهٔ سیاست {toPersianDigits(benefit.policyVersion)}
                  {" · "}
                  {benefit.approved ? "تأییدشده" : "تأییدنشده (بی‌اثر)"}
                  {benefit.updatedAt
                    ? ` · به‌روزرسانی ${formatJalali(benefit.updatedAt, { withMonthName: true, withTime: true })}`
                    : ""}
                </p>
              </div>
              {canManage && (
                <Button
                  variant="ghost"
                  onClick={() => startEdit(benefit)}
                  disabled={busy}
                  title={`ویرایش مزیت ${benefit.benefitId}`}
                >
                  ویرایش
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 rounded-xl border border-border bg-card p-4">
        <p className="mb-3 text-sm font-semibold text-foreground">پیش‌نمایش پوشش</p>
        <Field label="پیش‌نمایش برای نسخهٔ سیاست">
          <PersianNumberInput
            className={inputClass}
            inputMode="numeric"
            value={previewVersion}
            onChange={(event) => setPreviewVersion(event.target.value)}
          />
        </Field>
        <p className="mb-2 text-sm text-muted-foreground">
          برای نسخهٔ سیاست {toPersianDigits(previewPolicyNumber)}،{" "}
          {effectiveBenefits.length === 0
            ? "هیچ مزیت تأییدشده‌ای مؤثر نیست."
            : `${toPersianDigits(effectiveBenefits.length)} مزیت تأییدشده مؤثر است:`}
        </p>
        {effectiveBenefits.length > 0 && (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {effectiveBenefits.map((benefit) => (
              <li key={benefit.benefitId} className="flex flex-wrap items-center gap-2">
                <span dir="ltr" className="font-medium text-foreground">
                  {benefit.benefitId}
                </span>
                <span>— {inclusionSummary(benefit)}</span>
                <span>· نسخهٔ سیاست {toPersianDigits(benefit.policyVersion)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
