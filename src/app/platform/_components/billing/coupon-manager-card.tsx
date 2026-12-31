"use client";

/**
 * #1382 — Superadmin coupon catalogue manager (migration 0304).
 *
 * The canonical quote/coupon lifecycle lives in `src/lib/billing/quote/*`; this
 * card only manages the global `billing_coupons` catalogue through the
 * guarded `/api/platform/billing/coupons` route. That route owns permissions,
 * recent-auth, validation, optimistic conflict tokens, and before/after audit.
 * The UI keeps create/edit drafts across list refreshes, rides the shared
 * billing unsaved-changes guard, and only shows write controls to
 * `billing.manage` holders.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  BanIcon,
  HistoryIcon,
  Loader2Icon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { guardedNavigate } from "@/components/navigation/unsaved-changes-guard";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali, isoDateInTimeZone, todayIsoDate } from "@/lib/jalali";
import { parseSafeIntInput, tomanLabel } from "@/lib/platform-money";
import { summarizePayload } from "./audit-payload-format";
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

type CouponStatus = "active" | "paused" | "retired";
type DiscountKind = "percent" | "fixed";
type MinTermMonths = "1" | "3" | "12";

interface CouponStats {
  activeHolds: number;
  redemptionRows: number;
  releasedAttempts: number;
  redeemedDiscountRial: number;
  remainingCapacity: number | null;
}

interface Coupon {
  id: string;
  code: string;
  description: string;
  discountKind: DiscountKind;
  percentBasisPoints: number | null;
  amountRial: number | null;
  minTermMonths: number;
  validFrom: string;
  validUntil: string | null;
  maxRedemptions: number | null;
  maxRedemptionsPerBusiness: number;
  redeemedCount: number;
  status: CouponStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  stats: CouponStats;
}

interface CouponsPayload {
  coupons?: Coupon[];
  coupon?: Coupon;
  total?: number;
  limit?: number;
  offset?: number;
  query?: string;
  status?: string;
  current?: Partial<Coupon>;
  error?: string;
}

interface CouponRedemptionHistory {
  id: string;
  businessId: string;
  businessName: string | null;
  quoteId: string | null;
  status: "reserved" | "redeemed" | "released";
  amountRial: number;
  reservedUntil: string | null;
  redeemedAt: string | null;
  createdAt: string | null;
}

interface CouponAuditHistory {
  id: string;
  action: string;
  entityId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
  actorName: string | null;
  actorRole: string | null;
}

interface CouponDetail {
  coupon?: Coupon;
  redemptions?: CouponRedemptionHistory[];
  audit?: CouponAuditHistory[];
  error?: string;
}

interface CouponFormState {
  code: string;
  description: string;
  discountKind: DiscountKind;
  percent: string;
  amountToman: string;
  minTermMonths: MinTermMonths;
  validFromDate: string;
  validUntilDate: string;
  maxRedemptions: string;
  maxRedemptionsPerBusiness: string;
  status: "active" | "paused";
}

const PAGE_SIZE = 25;

const STATUS_LABELS: Record<CouponStatus, string> = {
  active: "فعال",
  paused: "متوقف",
  retired: "بازنشسته",
};

const REDEMPTION_STATUS_LABELS: Record<CouponRedemptionHistory["status"], string> = {
  reserved: "رزرو فعال",
  redeemed: "مصرف‌شده",
  released: "آزادشده",
};

const COUPON_AUDIT_LABELS: Record<string, string> = {
  "billing.coupon.created": "ایجاد کوپن",
  "billing.coupon.updated": "ویرایش کوپن",
  "billing.coupon.paused": "توقف کوپن",
  "billing.coupon.resumed": "ازسرگیری کوپن",
  "billing.coupon.retired": "بازنشستگی کوپن",
};

const STATUS_CLASSES: Record<CouponStatus, string> = {
  active: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  paused: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  retired: "border-border bg-muted text-muted-foreground",
};

function emptyCouponForm(): CouponFormState {
  return {
    code: "",
    description: "",
    discountKind: "percent",
    percent: "",
    amountToman: "",
    minTermMonths: "1",
    validFromDate: todayIsoDate(),
    validUntilDate: "",
    maxRedemptions: "",
    maxRedemptionsPerBusiness: "1",
    status: "paused",
  };
}

function couponToForm(coupon: Coupon): CouponFormState {
  return {
    code: coupon.code,
    description: coupon.description,
    discountKind: coupon.discountKind,
    percent:
      coupon.percentBasisPoints === null
        ? ""
        : String(coupon.percentBasisPoints / 100),
    amountToman: coupon.amountRial === null ? "" : String(Math.floor(coupon.amountRial / 10)),
    minTermMonths: String(coupon.minTermMonths) as MinTermMonths,
    validFromDate: isoDateInTimeZone(coupon.validFrom) ?? "",
    validUntilDate: coupon.validUntil ? (isoDateInTimeZone(coupon.validUntil) ?? "") : "",
    maxRedemptions: coupon.maxRedemptions === null ? "" : String(coupon.maxRedemptions),
    maxRedemptionsPerBusiness: String(coupon.maxRedemptionsPerBusiness),
    status: coupon.status === "active" ? "active" : "paused",
  };
}

function couponErrorText(code: string, status: number): string {
  switch (code) {
    case "invalid_coupon_code":
      return "کد کوپن باید ۲ تا ۶۴ نویسهٔ لاتین بزرگ شامل حرف، رقم، خط تیره یا زیرخط باشد و با حرف/رقم شروع شود.";
    case "invalid_description":
      return "توضیح کوپن حداکثر ۵۰۰ نویسه است.";
    case "invalid_discount_kind":
      return "نوع تخفیف باید درصدی یا مبلغ ثابت باشد.";
    case "invalid_discount_shape":
      return "برای تخفیف درصدی فقط درصد و برای تخفیف ثابت فقط مبلغ تومان را وارد کنید.";
    case "invalid_percent_basis_points":
      return "درصد تخفیف باید عدد صحیح بین ۱ تا ۱۰۰ باشد.";
    case "invalid_amount_rial":
      return "مبلغ تخفیف باید بین ۱ تومان تا ۱۰۰ میلیارد تومان باشد.";
    case "invalid_min_term":
      return "حداقل دوره باید یکی از ۱، ۳ یا ۱۲ ماه باشد.";
    case "invalid_valid_from":
      return "تاریخ شروع اعتبار معتبر نیست.";
    case "invalid_valid_until":
      return "تاریخ پایان اعتبار معتبر نیست.";
    case "invalid_validity_window":
      return "پایان اعتبار باید بعد از شروع آن باشد.";
    case "invalid_max_redemptions":
      return "سقف کل مصرف باید عدد صحیح بین ۱ تا ۱٬۰۰۰٬۰۰۰ باشد یا خالی بماند.";
    case "invalid_max_redemptions_per_business":
      return "سقف مصرف هر کسب‌وکار باید عدد صحیح بین ۱ تا ۱٬۰۰۰٬۰۰۰ باشد.";
    case "invalid_coupon_status":
      return "وضعیت اولیهٔ کوپن باید فعال یا متوقف باشد.";
    case "invalid_action":
      return "عملیات درخواستی برای کوپن معتبر نیست.";
    case "invalid_coupon_id":
      return "شناسهٔ کوپن معتبر نیست.";
    case "invalid_expected_updated_at":
    case "invalid_expected_redeemed_count":
      return "توکن هم‌زمانی کوپن نامعتبر است؛ فهرست را دوباره بارگذاری کنید.";
    case "coupon_code_conflict":
      return "کدی با این نام قبلاً ثبت شده است؛ کد کوپن باید یکتا باشد.";
    case "coupon_conflict":
      return "این کوپن هم‌زمان توسط عملیات دیگری یا با مصرف جدید تغییر کرده است؛ فهرست تازه بارگذاری شد. تغییرات را بازبینی و دوباره ذخیره کنید.";
    case "coupon_retired":
      return "کوپن بازنشسته‌شده قابل ویرایش نیست؛ فقط می‌توانید کوپن جدید بسازید.";
    case "coupon_capacity_conflict":
      return "سقف کل مصرف نمی‌تواند کمتر از تعداد مصرف‌شده به‌علاوهٔ رزروهای فعال باشد.";
    case "coupon_business_capacity_conflict":
      return "سقف مصرف هر کسب‌وکار نمی‌تواند کمتر از بیشترین مصرف یا رزرو فعال یک کسب‌وکار باشد.";
    case "coupon_status_conflict":
      return "وضعیت کوپن هم‌زمان تغییر کرده است؛ فهرست تازه بارگذاری شد.";
    case "coupon_not_found":
      return "کوپن پیدا نشد؛ ممکن است حذف یا جابه‌جا شده باشد.";
    default:
      if (status === 403) return "دسترسی مدیریت صورت‌حساب و ورود دوبارهٔ تازه لازم است.";
      if (status === 401) return "ورود دوباره لازم است.";
      return "عملیات کوپن انجام نشد.";
  }
}

function tehranStartIso(date: string): string {
  return new Date(`${date}T00:00:00+03:30`).toISOString();
}

function tehranEndIso(date: string): string {
  return new Date(`${date}T23:59:59+03:30`).toISOString();
}

type FieldsPayload =
  | {
      ok: true;
      fields: {
        description: string;
        discountKind: DiscountKind;
        percentBasisPoints: number | null;
        amountRial: number | null;
        minTermMonths: number;
        validFrom: string;
        validUntil: string | null;
        maxRedemptions: number | null;
        maxRedemptionsPerBusiness: number;
      };
    }
  | { ok: false; error: string };

function buildCouponFields(form: CouponFormState, existing?: Coupon): FieldsPayload {
  const description = form.description.trim();
  if (description.length > 500) return { ok: false, error: "invalid_description" };

  let percentBasisPoints: number | null = null;
  let amountRial: number | null = null;
  if (form.discountKind === "percent") {
    const percent = parseSafeIntInput(form.percent.trim(), { min: 1, max: 100 });
    if (percent === null) return { ok: false, error: "invalid_percent_basis_points" };
    percentBasisPoints = percent * 100;
  } else {
    const toman = parseSafeIntInput(form.amountToman.trim(), {
      min: 1,
      max: 100_000_000_000,
    });
    if (toman === null) return { ok: false, error: "invalid_amount_rial" };
    amountRial = toman * 10;
  }

  const minTerm = parseSafeIntInput(form.minTermMonths, { min: 1, max: 12 });
  if (minTerm === null || !(minTerm === 1 || minTerm === 3 || minTerm === 12)) {
    return { ok: false, error: "invalid_min_term" };
  }

  let validFrom: string;
  if (
    existing &&
    form.validFromDate === (isoDateInTimeZone(existing.validFrom) ?? "") &&
    existing.validFrom
  ) {
    validFrom = existing.validFrom;
  } else {
    if (!form.validFromDate) return { ok: false, error: "invalid_valid_from" };
    validFrom = tehranStartIso(form.validFromDate);
  }

  let validUntil: string | null = null;
  if (form.validUntilDate) {
    if (
      existing &&
      existing.validUntil &&
      form.validUntilDate === (isoDateInTimeZone(existing.validUntil) ?? "")
    ) {
      validUntil = existing.validUntil;
    } else {
      validUntil = tehranEndIso(form.validUntilDate);
    }
    if (new Date(validUntil).getTime() <= new Date(validFrom).getTime()) {
      return { ok: false, error: "invalid_validity_window" };
    }
  }

  let maxRedemptions: number | null = null;
  if (form.maxRedemptions.trim() !== "") {
    maxRedemptions = parseSafeIntInput(form.maxRedemptions.trim(), {
      min: 1,
      max: 1_000_000,
    });
    if (maxRedemptions === null) return { ok: false, error: "invalid_max_redemptions" };
  }
  const maxRedemptionsPerBusiness = parseSafeIntInput(
    form.maxRedemptionsPerBusiness.trim(),
    { min: 1, max: 1_000_000 },
  );
  if (maxRedemptionsPerBusiness === null) {
    return { ok: false, error: "invalid_max_redemptions_per_business" };
  }

  return {
    ok: true,
    fields: {
      description,
      discountKind: form.discountKind,
      percentBasisPoints,
      amountRial,
      minTermMonths: minTerm,
      validFrom,
      validUntil,
      maxRedemptions,
      maxRedemptionsPerBusiness,
    },
  };
}

function discountLabel(coupon: Coupon): string {
  if (coupon.discountKind === "fixed") {
    return `${tomanLabel(coupon.amountRial ?? 0)} (ثابت)`;
  }
  const percent = (coupon.percentBasisPoints ?? 0) / 100;
  const text = Number.isInteger(percent)
    ? String(percent)
    : String(percent).replace(/0+$/, "").replace(/\.$/, "");
  return `${toPersianDigits(text)}٪`;
}

function minTermLabel(months: number): string {
  if (months === 12) return "فقط دورهٔ ۱۲ ماهه";
  if (months === 3) return "دوره‌های ۳ و ۱۲ ماهه";
  return "همهٔ دوره‌ها";
}

function CouponFields({
  form,
  onChange,
  mode,
  disabled,
}: {
  form: CouponFormState;
  onChange: (patch: Partial<CouponFormState>) => void;
  mode: "create" | "edit";
  disabled: boolean;
}) {
  return (
    <div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
      {mode === "create" ? (
        <Field label="کد کوپن" hint="۲ تا ۶۴ نویسهٔ لاتین؛ حروف بزرگ/خط تیره/زیرخط. کد پس از ایجاد تغییرپذیر نیست.">
          <input
            dir="ltr"
            className={inputClass}
            value={form.code}
            onChange={(event) => onChange({ code: event.target.value.toUpperCase() })}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            placeholder="NOWRUZ-1405"
          />
        </Field>
      ) : (
        <Field label="کد کوپن" hint="کد کوپن پس از ایجاد تغییرپذیر نیست.">
          <p
            dir="ltr"
            className="flex h-10 items-center rounded-lg border border-border bg-muted/40 px-3 font-mono text-sm text-foreground"
          >
            {form.code}
          </p>
        </Field>
      )}

      <Field label="توضیح" hint="حداکثر ۵۰۰ نویسه؛ برای نمایش در گزارش‌ها">
        <input
          className={inputClass}
          value={form.description}
          onChange={(event) => onChange({ description: event.target.value })}
          disabled={disabled}
          placeholder="مثلاً تخفیف کمپین نوروز"
        />
      </Field>

      <Field label="نوع تخفیف">
        <select
          className={selectClass}
          value={form.discountKind}
          onChange={(event) =>
            onChange({ discountKind: event.target.value as DiscountKind })
          }
          disabled={disabled}
        >
          <option value="percent">درصدی</option>
          <option value="fixed">مبلغ ثابت (تومان)</option>
        </select>
      </Field>

      {form.discountKind === "percent" ? (
        <Field label="درصد تخفیف" hint="عدد صحیح ۱ تا ۱۰۰ از مبلغ دوره پس از تخفیف مدت">
          <PersianNumberInput
            className={inputClass}
            inputMode="numeric"
            grouping={false}
            value={form.percent}
            onChange={(event) => onChange({ percent: event.target.value })}
            disabled={disabled}
            placeholder="مثلاً ۲۰"
          />
        </Field>
      ) : (
        <Field label="مبلغ تخفیف (تومان)" hint="مبلغ ثابت به تومان؛ در ذخیره‌سازی به ریال تبدیل می‌شود">
          <PersianNumberInput
            className={inputClass}
            inputMode="numeric"
            value={form.amountToman}
            onChange={(event) => onChange({ amountToman: event.target.value })}
            disabled={disabled}
            placeholder="مثلاً ۵۰۰٬۰۰۰"
          />
        </Field>
      )}

      <Field label="حداقل دوره" hint="کوپن فقط روی دوره‌های برابر یا بالاتر اعمال می‌شود">
        <select
          className={selectClass}
          value={form.minTermMonths}
          onChange={(event) =>
            onChange({ minTermMonths: event.target.value as MinTermMonths })
          }
          disabled={disabled}
        >
          <option value="1">همهٔ دوره‌ها (۱، ۳ و ۱۲ ماهه)</option>
          <option value="3">۳ ماهه و ۱۲ ماهه</option>
          <option value="12">فقط ۱۲ ماهه</option>
        </select>
      </Field>

      {mode === "create" && (
        <Field label="وضعیت اولیه" hint="برای فعال‌سازی فوری «فعال» و برای بازبینی پیش از انتشار «متوقف»">
          <select
            className={selectClass}
            value={form.status}
            onChange={(event) =>
              onChange({ status: event.target.value as "active" | "paused" })
            }
            disabled={disabled}
          >
            <option value="paused">متوقف</option>
            <option value="active">فعال</option>
          </select>
        </Field>
      )}

      <Field label="شروع اعتبار" hint="از ابتدای روز به وقت تهران">
        <JalaliDatePicker
          value={form.validFromDate}
          onChange={(date) => onChange({ validFromDate: date })}
          ariaLabel="شروع اعتبار"
          clearable={false}
          disabled={disabled}
          popoverClass="border-border bg-popover text-foreground"
        />
      </Field>

      <Field label="پایان اعتبار" hint="تا پایان همین روز به وقت تهران؛ خالی یعنی بدون پایان">
        <JalaliDatePicker
          value={form.validUntilDate}
          onChange={(date) => onChange({ validUntilDate: date })}
          ariaLabel="پایان اعتبار"
          clearable
          disabled={disabled}
          placeholder="بدون پایان"
          popoverClass="border-border bg-popover text-foreground"
        />
      </Field>

      <Field label="سقف کل مصرف" hint="خالی یعنی بدون سقف؛ با هر مصرف موفق یک واحد کم می‌شود">
        <PersianNumberInput
          className={inputClass}
          inputMode="numeric"
          grouping={false}
          value={form.maxRedemptions}
          onChange={(event) => onChange({ maxRedemptions: event.target.value })}
          disabled={disabled}
          placeholder="نامحدود"
        />
      </Field>

      <Field label="سقف مصرف هر کسب‌وکار" hint="حداقل ۱؛ رزروهای فعال و مصرف‌شده با هم شمرده می‌شوند">
        <PersianNumberInput
          className={inputClass}
          inputMode="numeric"
          grouping={false}
          value={form.maxRedemptionsPerBusiness}
          onChange={(event) =>
            onChange({ maxRedemptionsPerBusiness: event.target.value })
          }
          disabled={disabled}
          placeholder="1"
        />
      </Field>
    </div>
  );
}

export function CouponManagerCard() {
  const can = useCan();
  const canManage = can("billing.manage");

  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [total, setTotal] = useState(0);
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | CouponStatus>("");
  const [offset, setOffset] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const [createForm, setCreateForm] = useState<CouponFormState>(() => emptyCouponForm());
  const [createBaseline, setCreateBaseline] = useState<string>(() =>
    JSON.stringify(emptyCouponForm()),
  );
  const createDirty = canManage && JSON.stringify(createForm) !== createBaseline;
  useUnsavedForm(createDirty);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CouponDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [editing, setEditing] = useState<Coupon | null>(null);
  const [editForm, setEditForm] = useState<CouponFormState | null>(null);
  const [editBaseline, setEditBaseline] = useState("");
  const editDirty =
    canManage &&
    editing !== null &&
    editForm !== null &&
    JSON.stringify(editForm) !== editBaseline;
  useUnsavedForm(editDirty);

  const refresh = useCallback(() => setReloadNonce((nonce) => nonce + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoadError("");
    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(offset));
    if (query) params.set("q", query);
    if (statusFilter) params.set("status", statusFilter);
    void (async () => {
      const result = await api<CouponsPayload>(
        `/api/platform/billing/coupons?${params.toString()}`,
      );
      if (cancelled) return;
      if (result.ok) {
        const rows = result.data.coupons ?? [];
        setCoupons(rows);
        setTotal(result.data.total ?? rows.length);
      } else {
        setCoupons((current) => current ?? []);
        setLoadError("بارگذاری فهرست کوپن‌ها ممکن نشد.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [offset, query, statusFilter, reloadNonce]);

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + (coupons?.length ?? 0), total);

  const editingDateSummary = useMemo(() => {
    if (!editing) return null;
    return {
      validFrom: formatJalali(editing.validFrom, { withMonthName: true }),
      validUntil: editing.validUntil
        ? formatJalali(editing.validUntil, { withMonthName: true })
        : "بدون پایان",
      updatedAt: formatJalali(editing.updatedAt, { withMonthName: true, withTime: true }),
    };
  }, [editing]);

  function resetCreate() {
    const next = emptyCouponForm();
    setCreateForm(next);
    setCreateBaseline(JSON.stringify(next));
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const nextQuery = queryInput.trim();
    if (nextQuery === query && offset === 0) {
      refresh();
      return;
    }
    setQuery(nextQuery);
    setOffset(0);
  }

  function clearSearch() {
    setQueryInput("");
    if (query === "" && offset === 0) {
      refresh();
      return;
    }
    setQuery("");
    setOffset(0);
  }

  function openEdit(coupon: Coupon) {
    if (editing?.id === coupon.id) return;
    const apply = () => {
      const nextForm = couponToForm(coupon);
      setEditing(coupon);
      setEditForm(nextForm);
      setEditBaseline(JSON.stringify(nextForm));
      setError("");
      setInfo("");
    };
    if (editDirty) {
      guardedNavigate("/platform/billing/coupons", apply);
      return;
    }
    apply();
  }

  function closeEdit() {
    setEditing(null);
    setEditForm(null);
    setEditBaseline("");
  }

  function requestCloseEdit() {
    if (editDirty) {
      guardedNavigate("/platform/billing/coupons", closeEdit);
      return;
    }
    closeEdit();
  }

  async function toggleDetail(coupon: Coupon) {
    if (detailId === coupon.id) {
      setDetailId(null);
      setDetail(null);
      setDetailError("");
      return;
    }
    setDetailId(coupon.id);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    const result = await api<CouponDetail>(
      `/api/platform/billing/coupons/detail?id=${encodeURIComponent(coupon.id)}`,
    );
    setDetailLoading(false);
    if (result.ok && result.data.coupon) {
      setDetail(result.data);
      return;
    }
    setDetailError("بارگذاری جزئیات و تاریخچهٔ کوپن ممکن نشد.");
  }

  async function createCoupon(event: FormEvent) {
    event.preventDefault();
    setError("");
    setInfo("");
    const code = createForm.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{1,63}$/.test(code)) {
      setError(couponErrorText("invalid_coupon_code", 400));
      return;
    }
    const built = buildCouponFields(createForm);
    if (!built.ok) {
      setError(couponErrorText(built.error, 400));
      return;
    }
    setBusy("create");
    const result = await api<CouponsPayload>("/api/platform/billing/coupons", {
      method: "POST",
      body: JSON.stringify({
        action: "create",
        code,
        status: createForm.status,
        ...built.fields,
      }),
    });
    setBusy(null);
    if (result.ok && result.data.coupon) {
      setInfo(`کوپن «${result.data.coupon.code}» ثبت شد.`);
      resetCreate();
      refresh();
      return;
    }
    setError(couponErrorText(result.data.error ?? "", result.status));
    if (result.data.error === "coupon_code_conflict") refresh();
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing || !editForm) return;
    setError("");
    setInfo("");
    const built = buildCouponFields(editForm, editing);
    if (!built.ok) {
      setError(couponErrorText(built.error, 400));
      return;
    }
    setBusy("update");
    const result = await api<CouponsPayload>("/api/platform/billing/coupons", {
      method: "POST",
      body: JSON.stringify({
        action: "update",
        id: editing.id,
        expectedUpdatedAt: editing.updatedAt,
        expectedRedeemedCount: editing.redeemedCount,
        ...built.fields,
      }),
    });
    setBusy(null);
    if (result.ok && result.data.coupon) {
      setInfo(`کوپن «${result.data.coupon.code}» ذخیره شد.`);
      closeEdit();
      refresh();
      return;
    }
    setError(couponErrorText(result.data.error ?? "", result.status));
    if (
      result.data.error === "coupon_conflict" &&
      result.data.current?.updatedAt &&
      typeof result.data.current.redeemedCount === "number"
    ) {
      setEditing((current) =>
        current
          ? {
              ...current,
              updatedAt: result.data.current!.updatedAt!,
              redeemedCount: result.data.current!.redeemedCount!,
            }
          : current,
      );
    }
    refresh();
  }

  async function performTransition(coupon: Coupon, action: "pause" | "resume" | "retire") {
    setError("");
    setInfo("");
    setBusy(`${action}:${coupon.id}`);
    const result = await api<CouponsPayload>("/api/platform/billing/coupons", {
      method: "POST",
      body: JSON.stringify({
        action,
        id: coupon.id,
        expectedUpdatedAt: coupon.updatedAt,
        expectedRedeemedCount: coupon.redeemedCount,
      }),
    });
    setBusy(null);
    if (result.ok && result.data.coupon) {
      const label =
        action === "pause" ? "متوقف" : action === "resume" ? "ازسرگیری" : "بازنشسته";
      setInfo(`کوپن «${result.data.coupon.code}» ${label} شد.`);
      if (editing?.id === coupon.id) closeEdit();
      refresh();
      return;
    }
    setError(couponErrorText(result.data.error ?? "", result.status));
    refresh();
  }

  function transition(coupon: Coupon, action: "pause" | "resume" | "retire") {
    if (editing?.id === coupon.id && editDirty) {
      guardedNavigate("/platform/billing/coupons", () => {
        closeEdit();
        void performTransition(coupon, action);
      });
      return;
    }
    void performTransition(coupon, action);
  }

  return (
    <div className="space-y-4">
      <Card title="کاتالوگ کوپن‌ها و کنترل مصرف">
        <InfoBox>
          کوپن‌ها کدهای جهانی پلتفرم‌اند: کد پس از ایجاد تغییر نمی‌کند، فقط یک کوپن روی هر
          صورت‌حساب اعمال می‌شود و سیاست جمع تخفیف با تخفیف مدت در تب «قواعد و تنظیمات» تعیین
          می‌شود. ویرایش شرایط فقط بر پیش‌نمایش‌ها و خریدهای بعدی اثر دارد و قیمت‌ها،
          صورت‌حساب‌ها و رزرو/مصرف‌های تاریخی را بازنویسی نمی‌کند. عملیات write نیازمند
          دسترسی مدیریت صورت‌حساب و ورود دوبارهٔ تازه است و در «تاریخچه تغییرات» با پیش/پس ثبت
          می‌شود.
        </InfoBox>
        {!canManage && (
          <p className="text-xs leading-6 text-muted-foreground">
            دسترسی شما فقط خواندنی است؛ ایجاد، ویرایش، توقف و بازنشستگی کوپن‌ها نیازمند
            مجوز مدیریت صورت‌حساب است.
          </p>
        )}

        {canManage && (
          <form
            aria-label="فرم ایجاد کوپن"
            onSubmit={createCoupon}
            className="mt-4 rounded-xl border border-border bg-card p-4"
          >
            <p className="mb-3 text-sm font-semibold text-foreground">ایجاد کد کوپن جدید</p>
            <CouponFields
              form={createForm}
              onChange={(patch) => setCreateForm((current) => ({ ...current, ...patch }))}
              mode="create"
              disabled={busy !== null}
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy !== null}>
                {busy === "create" ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : (
                  <PlusIcon className="size-4" />
                )}
                ثبت کوپن
              </Button>
              {createDirty && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={resetCreate}
                  disabled={busy !== null}
                >
                  پاک‌کردن فرم
                </Button>
              )}
            </div>
          </form>
        )}
      </Card>

      <Card title="فهرست کوپن‌ها">
        {loadError && <ErrorBox>{loadError}</ErrorBox>}
        {error && <ErrorBox>{error}</ErrorBox>}
        {info && <InfoBox>{info}</InfoBox>}

        <div className="mb-4 flex flex-wrap items-end gap-2">
          <form onSubmit={submitSearch} className="flex min-w-56 flex-1 flex-wrap items-end gap-2">
            <div className="min-w-52 flex-1">
              <Field label="جستجوی کوپن" hint="کد یا توضیح؛ حداکثر ۱۰۰ نویسه">
                <input
                  className={inputClass}
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  disabled={busy !== null}
                  placeholder="مثلاً NOWRUZ یا کد تخفیف"
                />
              </Field>
            </div>
            <Button type="submit" variant="ghost" disabled={busy !== null}>
              جستجو
            </Button>
            {query && (
              <Button
                type="button"
                variant="ghost"
                onClick={clearSearch}
                disabled={busy !== null}
              >
                پاک‌کردن جستجو
              </Button>
            )}
          </form>
          <div className="w-44">
            <Field label="وضعیت">
              <select
                className={selectClass}
                value={statusFilter}
                onChange={(event) => {
                  setStatusFilter(event.target.value as "" | CouponStatus);
                  setOffset(0);
                }}
                disabled={busy !== null}
              >
                <option value="">همهٔ وضعیت‌ها</option>
                <option value="active">فعال</option>
                <option value="paused">متوقف</option>
                <option value="retired">بازنشسته</option>
              </select>
            </Field>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={busy !== null}
            className="mb-4 rounded-lg border border-border p-2 text-foreground hover:bg-muted"
            aria-label="بازخوانی فهرست کوپن‌ها"
          >
            <RefreshCwIcon className="size-4" />
          </button>
        </div>

        {editing && editForm && canManage && (
          <form
            aria-label="فرم ویرایش کوپن"
            onSubmit={saveEdit}
            className="mb-5 rounded-xl border border-sky-500/30 bg-sky-500/5 p-4"
          >
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  ویرایش کوپن <span dir="ltr" className="font-mono">{editing.code}</span>
                </p>
                {editingDateSummary && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    اعتبار: {editingDateSummary.validFrom} تا {editingDateSummary.validUntil}
                    {` · آخرین تغییر ${editingDateSummary.updatedAt}`}
                  </p>
                )}
              </div>
              <span
                className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASSES[editing.status]}`}
              >
                {STATUS_LABELS[editing.status]}
              </span>
            </div>
            <CouponFields
              form={editForm}
              onChange={(patch) => setEditForm((current) => (current ? { ...current, ...patch } : current))}
              mode="edit"
              disabled={busy !== null}
            />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" disabled={busy !== null || !editDirty}>
                {busy === "update" ? (
                  <Loader2Icon className="size-4 animate-spin" />
                ) : (
                  <ShieldCheckIcon className="size-4" />
                )}
                ذخیرهٔ تغییرات کوپن
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={requestCloseEdit}
                disabled={busy !== null}
              >
                انصراف از ویرایش
              </Button>
            </div>
          </form>
        )}

        {!coupons ? (
          <SkeletonRows rows={4} />
        ) : coupons.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {query || statusFilter
              ? "کوپنی با این فیلتر پیدا نشد."
              : "هنوز کوپنی در کاتالوگ ثبت نشده است."}
          </p>
        ) : (
          <>
            <div className="space-y-3">
              {coupons.map((coupon) => (
                <article
                  key={coupon.id}
                  aria-label={`کوپن ${coupon.code}`}
                  className="rounded-xl border border-border bg-card p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                        <span dir="ltr" className="font-mono">{coupon.code}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASSES[coupon.status]}`}
                        >
                          {STATUS_LABELS[coupon.status]}
                        </span>
                      </p>
                      {coupon.description && (
                        <p className="mt-1 text-xs leading-6 text-muted-foreground">
                          {coupon.description}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="ghost"
                        onClick={() => void toggleDetail(coupon)}
                        aria-expanded={detailId === coupon.id}
                      >
                        <HistoryIcon className="size-4" />
                        جزئیات و تاریخچه
                      </Button>
                      {canManage && coupon.status !== "retired" && (
                        <>
                        <Button
                          variant="ghost"
                          onClick={() => openEdit(coupon)}
                          disabled={busy !== null}
                        >
                          <PencilIcon className="size-4" />
                          ویرایش
                        </Button>
                        {coupon.status === "active" && (
                          <Button
                            variant="ghost"
                            onClick={() => transition(coupon, "pause")}
                            disabled={busy !== null}
                          >
                            {busy === `pause:${coupon.id}` ? (
                              <Loader2Icon className="size-4 animate-spin" />
                            ) : (
                              <PauseIcon className="size-4" />
                            )}
                            توقف
                          </Button>
                        )}
                        {coupon.status === "paused" && (
                          <Button
                            variant="ghost"
                            onClick={() => transition(coupon, "resume")}
                            disabled={busy !== null}
                          >
                            {busy === `resume:${coupon.id}` ? (
                              <Loader2Icon className="size-4 animate-spin" />
                            ) : (
                              <PlayIcon className="size-4" />
                            )}
                            ازسرگیری
                          </Button>
                        )}
                        <Button
                          variant="danger"
                          onClick={() => transition(coupon, "retire")}
                          disabled={busy !== null}
                          title="بازنشستگی دائمی است و پس از آن کوپن قابل ویرایش یا فعال‌سازی نیست"
                        >
                          {busy === `retire:${coupon.id}` ? (
                            <Loader2Icon className="size-4 animate-spin" />
                          ) : (
                            <BanIcon className="size-4" />
                          )}
                          بازنشسته‌سازی دائمی
                        </Button>
                        </>
                      )}
                    </div>
                  </div>

                  <dl className="mt-3 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">تخفیف:</dt>
                      <dd className="font-medium text-foreground">{discountLabel(coupon)}</dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">حداقل دوره:</dt>
                      <dd className="text-foreground">{minTermLabel(coupon.minTermMonths)}</dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">اعتبار:</dt>
                      <dd className="text-foreground">
                        {formatJalali(coupon.validFrom, { withMonthName: true })}
                        {" تا "}
                        {coupon.validUntil
                          ? formatJalali(coupon.validUntil, { withMonthName: true })
                          : "بدون پایان"}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">سقف کل:</dt>
                      <dd className="text-foreground">
                        {coupon.maxRedemptions === null
                          ? "نامحدود"
                          : toPersianDigits(coupon.maxRedemptions)}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">سقف هر کسب‌وکار:</dt>
                      <dd className="text-foreground">
                        {toPersianDigits(coupon.maxRedemptionsPerBusiness)}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">مصرف‌شده / رزرو فعال:</dt>
                      <dd className="text-foreground">
                        {toPersianDigits(coupon.redeemedCount)} /{" "}
                        {toPersianDigits(coupon.stats?.activeHolds ?? 0)}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">ظرفیت باقی‌مانده:</dt>
                      <dd className="text-foreground">
                        {coupon.stats?.remainingCapacity === null ||
                        coupon.stats?.remainingCapacity === undefined
                          ? "نامحدود"
                          : toPersianDigits(coupon.stats.remainingCapacity)}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">تخفیف مصرف‌شده:</dt>
                      <dd className="text-foreground">
                        {tomanLabel(coupon.stats?.redeemedDiscountRial ?? 0)}
                      </dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">آخرین تغییر:</dt>
                      <dd className="text-foreground">
                        {formatJalali(coupon.updatedAt, {
                          withMonthName: true,
                          withTime: true,
                        })}
                      </dd>
                    </div>
                  </dl>

                  {detailId === coupon.id && (
                    <div className="mt-3 rounded-lg border border-border bg-muted/30 p-3">
                      {detailLoading ? (
                        <p className="text-xs text-muted-foreground">
                          در حال بارگذاری جزئیات و تاریخچه…
                        </p>
                      ) : detailError ? (
                        <ErrorBox>{detailError}</ErrorBox>
                      ) : detail?.coupon?.id === coupon.id ? (
                        <div className="grid gap-4 lg:grid-cols-2">
                          <div>
                            <p className="mb-2 text-xs font-semibold text-foreground">
                              رزروها و مصرف‌های اخیر
                            </p>
                            {(detail.redemptions ?? []).length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                هنوز رزرو یا مصرفی برای این کوپن ثبت نشده است.
                              </p>
                            ) : (
                              <ul className="space-y-1.5">
                                {(detail.redemptions ?? []).map((redemption) => (
                                  <li
                                    key={redemption.id}
                                    className="rounded-lg border border-border bg-card px-2.5 py-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="font-medium text-foreground">
                                        {redemption.businessName ?? redemption.businessId}
                                      </span>
                                      <span className="text-muted-foreground">
                                        {REDEMPTION_STATUS_LABELS[redemption.status]} ·{" "}
                                        {tomanLabel(redemption.amountRial)}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-muted-foreground">
                                      {redemption.createdAt
                                        ? `ایجاد ${formatJalali(redemption.createdAt, { withMonthName: true, withTime: true })}`
                                        : ""}
                                      {redemption.redeemedAt
                                        ? ` · مصرف ${formatJalali(redemption.redeemedAt, { withMonthName: true, withTime: true })}`
                                        : redemption.reservedUntil
                                          ? ` · رزرو تا ${formatJalali(redemption.reservedUntil, { withMonthName: true, withTime: true })}`
                                          : ""}
                                    </p>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                          <div>
                            <p className="mb-2 text-xs font-semibold text-foreground">
                              تاریخچهٔ تغییرات کوپن
                            </p>
                            {(detail.audit ?? []).length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                رویداد ثبتی برای این کوپن یافت نشد.
                              </p>
                            ) : (
                              <ul className="space-y-1.5">
                                {(detail.audit ?? []).map((entry) => {
                                  const summary = summarizePayload(entry.payload);
                                  return (
                                    <li
                                      key={entry.id}
                                      className="rounded-lg border border-border bg-card px-2.5 py-2 text-xs"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="font-medium text-foreground">
                                          {COUPON_AUDIT_LABELS[entry.action] ?? entry.action}
                                        </span>
                                        <span className="text-muted-foreground">
                                          {entry.actorName ?? "سیستم"}
                                        </span>
                                      </div>
                                      <p className="mt-1 text-muted-foreground">
                                        {formatJalali(entry.createdAt, {
                                          withMonthName: true,
                                          withTime: true,
                                        })}
                                      </p>
                                      {summary && (
                                        <p className="mt-1 text-muted-foreground" dir="auto">
                                          {summary}
                                        </p>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </article>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                نمایش {toPersianDigits(pageStart)} تا {toPersianDigits(pageEnd)} از{" "}
                {toPersianDigits(total)} کوپن.
                {query ? ` نتیجهٔ جستجو برای «${query}».` : ""}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
                  disabled={busy !== null || offset === 0}
                >
                  صفحهٔ قبل
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setOffset((current) => current + PAGE_SIZE)}
                  disabled={busy !== null || offset + PAGE_SIZE >= total}
                >
                  صفحهٔ بعد
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
