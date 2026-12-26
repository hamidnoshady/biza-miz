"use client";

/**
 * Super-admin AI console.
 *
 * Ownership boundaries:
 * - This page: LiteLLM connection and business virtual-key lifecycle only.
 * - LiteLLM: upstream provider deployments, alias catalogue, routing, retries,
 *   fallbacks and any proxy-side limits. The POS `/api/mcp` connector is separate.
 * - Plan/Billing: prices, wallet balance, included AI allowance, top-ups,
 *   overage and monetisation.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { api, errorMessage } from "../ui";
import { useCan } from "../_lib/capability-context";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { formatPersianNumber } from "@/lib/digits";
import { AiConsoleNav } from "./ai-console-nav";

const FLEET_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "همه" },
  { value: "ready", label: "آماده" },
  { value: "missing_key", label: "فاقد کلید" },
  { value: "key_sync_error", label: "خطای همگام‌سازی کلید" },
  { value: "entitlement_disabled", label: "دسترسی غیرفعال" },
  { value: "branch_override", label: "دارای پیکربندی شعبه" },
  { value: "gateway_unavailable", label: "دروازه در دسترس نیست" },
];

const FLEET_STATUS_FA: Record<string, string> = {
  ready: "آماده",
  missing_key: "فاقد کلید",
  key_sync_error: "خطای همگام‌سازی کلید",
  entitlement_disabled: "دسترسی غیرفعال",
  gateway_unavailable: "دروازه در دسترس نیست",
};

const PAGE_SIZE = 10;

const CREDENTIAL_SOURCE_FA: Record<string, string> = {
  branch: "اختصاصی شعبه",
  business: "کسب‌وکار (به‌ارث‌رسیده)",
  master: "کلید اصلی پلتفرم",
  none: "بدون کلید",
};

type CredentialState = "absent" | "present" | "undecryptable";

interface GatewayConfig {
  enabled: boolean;
  baseUrl: string;
  chatModel: string;
  embeddingModel: string;
  virtualKeysEnabled: boolean;
  hasMasterKey: boolean;
  /** Whether the stored master key can actually be decrypted and used. */
  masterKeyState?: CredentialState;
}

interface LocationSummary {
  id: string;
  businessId: string;
  name: string;
}

interface BusinessGateway {
  businessId: string;
  locationId: string | null;
  keyAlias: string | null;
  syncedAt: string | null;
  syncError: string | null;
  hasVirtualKey: boolean;
  credentialState?: CredentialState;
  effectiveModel: string;
}

interface GatewayProbeStage {
  key: string;
  label: string;
  ok: boolean;
  skipped?: boolean;
  status: number | null;
  model: string | null;
  message: string | null;
  detail: string | null;
}

interface GatewayStatus {
  ok: boolean;
  latencyMs: number | null;
  models: string[];
  error: string | null;
  stages: GatewayProbeStage[];
}

interface RuntimeReadiness {
  ready: boolean;
  reason: string | null;
  gatewayReady: boolean;
  authenticationReady: boolean;
  virtualKeyRequired: boolean;
  virtualKeyReady: boolean;
  modelReady: boolean;
}

interface TenantReadiness extends RuntimeReadiness {
  businessId: string;
  entitled: boolean;
  hasBranchOverride: boolean;
  hasBranchSyncError: boolean;
  status: string;
}

interface BranchReadiness extends RuntimeReadiness {
  businessId: string;
  locationId: string | null;
  entitled: boolean;
  credentialSource: "branch" | "business" | "master" | "none";
  businessHasKey: boolean;
  branchHasKey: boolean | null;
  /** A credential is stored but this deployment cannot decrypt it — needs recovery, not re-provisioning. */
  businessCredentialUndecryptable?: boolean;
  branchCredentialUndecryptable?: boolean;
  inheritedFromBusiness: boolean;
  effectiveModel: string;
  lastVerifiedAt: string | null;
  businessSyncError: string | null;
  branchSyncError: string | null;
  syncError: string | null;
}

interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface GatewayData {
  gateway: GatewayConfig | null;
  provider: string;
  platformModel: string;
  platformBaseUrl: string;
  providerIsGateway: boolean;
  active: boolean;
  runtimeReadiness: RuntimeReadiness;
  tenantReadiness: TenantReadiness[];
  branchReadiness: BranchReadiness | null;
  pagination: Pagination;
  locationPagination: Pagination;
  status: GatewayStatus | null;
  gateways: BusinessGateway[];
  businesses: BusinessSummary[];
  locations: LocationSummary[];
  error?: string;
}

interface BusinessSummary {
  businessId: string;
  businessName: string;
  aiEntitled: boolean;
}

function fmtDate(value: string | null): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

const READINESS_REASON_FA: Record<string, string> = {
  platform_disabled: "هوش مصنوعی پلتفرم غیرفعال است",
  gateway_disabled: "دروازهٔ هوش مصنوعی غیرفعال است",
  missing_base_url: "نشانی پایه تنظیم نشده است",
  invalid_base_url: "نشانی پایه معتبر نیست",
  missing_runtime_credential: "اعتبارنامهٔ اجرای درخواست موجود نیست",
  tenant_virtual_key_missing: "کلید مجازی این کسب‌وکار صادر نشده است",
  tenant_credential_undecryptable: "کلید مجازی ذخیره‌شده قابل رمزگشایی نیست؛ نیازمند بازیابی اعتبارنامه",
  missing_model: "مدل گفت‌وگو تنظیم نشده است",
  invalid_max_output_tokens: "سقف توکن خروجی معتبر نیست",
  configuration_load_failed: "خواندن تنظیمات/ساختار پایگاه داده ناموفق بود؛ مهاجرت‌ها و لاگ سرور را بررسی کنید",
};

function readinessText(readiness: RuntimeReadiness | undefined): string {
  if (!readiness) return "نامشخص";
  return readiness.ready ? "آماده" : (readiness.reason ? READINESS_REASON_FA[readiness.reason] ?? readiness.reason : "نیازمند تنظیم");
}

function gatewayErrorFa(message: string | null | undefined, preserveLocalized = false): string {
  if (!message) return "آزمایش اتصال یا اعتبار کلید ناموفق بود.";
  if (preserveLocalized && /^\p{Script=Arabic}/u.test(message.trimStart())) return message;
  if (/invalid api key|authentication error|401/i.test(message)) return "کلید استفاده‌شده در دروازه معتبر نیست. اعتبار آن را بررسی کنید.";
  if (/unreachable|timeout|timed out|ECONNREFUSED/i.test(message)) return "ارتباط با دروازهٔ هوش مصنوعی برقرار نشد؛ وضعیت سرویس را بررسی کنید.";
  if (/not found|404/i.test(message)) return "کلید یا مسیر موردنظر در دروازه پیدا نشد.";
  return "عملیات ناموفق بود؛ جزئیات فنی را بررسی کنید.";
}

function gatewayProbeErrorFa(status: GatewayStatus): string {
  const failedStage = status.stages?.find((stage) => !stage.ok && !stage.skipped);
  return failedStage?.message ? gatewayErrorFa(failedStage.message, true) : gatewayErrorFa(status.error);
}

const PROBE_STAGE_FA: Record<string, string> = {
  server: "دسترسی به دروازه",
  auth: "اعتبار کلید اصلی",
  model_alias: "وجود مدل انتخاب‌شده",
  master_completion: "آزمایش پاسخ‌دهی با کلید اصلی",
  virtual_key_completion: "آزمایش پاسخ‌دهی با کلید مجازی کسب‌وکار",
};

function stageText(stage: GatewayProbeStage): string {
  if (stage.skipped) return "اجرا نشده";
  return stage.ok ? "موفق" : "ناموفق";
}

export default function PlatformAiPage() {
  const can = useCan();
  const [data, setData] = useState<GatewayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<GatewayConfig | null>(null);
  const [masterKey, setMasterKey] = useState("");
  const [selectedBusinessId, setSelectedBusinessId] = useState("");
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [locationSearchInput, setLocationSearchInput] = useState("");
  const [locationSearch, setLocationSearch] = useState("");
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationLoadingMore, setLocationLoadingMore] = useState(false);
  const locationSearchRef = useRef(locationSearch);
  locationSearchRef.current = locationSearch;
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);
  // Issue #757 §B — replacing a master key that is stored but undecryptable
  // is a deliberate decision (the old one may still be live in LiteLLM), so
  // it is confirmed explicitly rather than silently overwritten on save.
  const [masterKeyRecoveryConfirmOpen, setMasterKeyRecoveryConfirmOpen] = useState(false);

  // Debounce free-text fleet search so every keystroke doesn't hit the server
  // (issue #748 P1-6 — server-side search over a large fleet).
  useEffect(() => {
    const handle = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  useEffect(() => {
    const handle = setTimeout(() => setLocationSearch(locationSearchInput.trim()), 250);
    return () => clearTimeout(handle);
  }, [locationSearchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search) params.set("search", search);
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (selectedBusinessId) params.set("businessId", selectedBusinessId);
    if (selectedLocationId) params.set("locationId", selectedLocationId);
    if (selectedBusinessId && locationSearchRef.current) params.set("locationSearch", locationSearchRef.current);
    params.set("locationPage", "1");
    params.set("locationPageSize", "50");
    const result = await api<GatewayData>(`/api/platform/ai/gateway?${params.toString()}`);
    if (!result.ok) {
      setError(result.data.error === "ai_configuration_load_failed"
        ? "خواندن تنظیمات هوش مصنوعی ناموفق بود؛ اجرای مهاجرت‌های پایگاه داده و لاگ سرور را بررسی کنید."
        : result.data.error ? errorMessage(result.data.error) : "خواندن تنظیمات دروازه ممکن نشد.");
      setLoading(false);
      return;
    }
    setData((current) => current
      ? {
          ...result.data,
          status: result.data.status ?? current.status,
          locations: current.locations,
          locationPagination: current.locationPagination,
        }
      : result.data);
    setDraft(result.data.gateway);
    setLoading(false);
  }, [page, search, statusFilter, selectedBusinessId, selectedLocationId]);

  useEffect(() => {
    void load();
  }, [load]);

  // The "which business/branch to manage" picker is server-searched and
  // decoupled from the fleet table's own pagination/filter (issue #748
  // P1-6): a business far outside the fleet table's current page must still
  // be reachable by typing its name.
  const [pickerQueryInput, setPickerQueryInput] = useState("");
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerBusinesses, setPickerBusinesses] = useState<BusinessSummary[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  useEffect(() => {
    const handle = setTimeout(() => setPickerQuery(pickerQueryInput.trim()), 250);
    return () => clearTimeout(handle);
  }, [pickerQueryInput]);

  useEffect(() => {
    let cancelled = false;
    setPickerLoading(true);
    const params = new URLSearchParams({ page: "1", pageSize: "50" });
    if (pickerQuery) params.set("search", pickerQuery);
    void api<GatewayData>(`/api/platform/ai/gateway?${params.toString()}`).then((result) => {
      if (cancelled) return;
      if (result.ok) setPickerBusinesses(result.data.businesses ?? []);
      setPickerLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [pickerQuery]);

  const businessLocations = useMemo(
    () => (data?.locations ?? []).filter((loc) => loc.businessId === selectedBusinessId),
    [data?.locations, selectedBusinessId],
  );

  useEffect(() => {
    if (!selectedBusinessId) return;
    let cancelled = false;
    setLocationLoading(true);
    const params = new URLSearchParams({
      businessId: selectedBusinessId,
      locationPage: "1",
      locationPageSize: "50",
    });
    if (selectedLocationId) params.set("locationId", selectedLocationId);
    if (locationSearch) params.set("locationSearch", locationSearch);
    void api<GatewayData>(`/api/platform/ai/gateway?${params.toString()}`).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setData((current) => current
          ? { ...current, locations: result.data.locations ?? [], locationPagination: result.data.locationPagination }
          : current);
      } else {
        setError(result.data.error ? errorMessage(result.data.error) : "خواندن فهرست شعب ممکن نشد.");
      }
      setLocationLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedBusinessId, selectedLocationId, locationSearch]);

  async function loadMoreLocations() {
    if (!selectedBusinessId || !data?.locationPagination || locationLoading || locationLoadingMore || locationSearchInput.trim() !== locationSearch) return;
    const nextPage = data.locationPagination.page + 1;
    if (nextPage > data.locationPagination.totalPages) return;
    setLocationLoadingMore(true);
    const params = new URLSearchParams({
      businessId: selectedBusinessId,
      locationPage: String(nextPage),
      locationPageSize: "50",
    });
    if (selectedLocationId) params.set("locationId", selectedLocationId);
    if (locationSearch) params.set("locationSearch", locationSearch);
    const result = await api<GatewayData>(`/api/platform/ai/gateway?${params.toString()}`);
    if (result.ok) {
      setData((current) => {
        if (!current) return current;
        const locationsById = new Map(current.locations.map((location) => [location.id, location]));
        for (const location of result.data.locations ?? []) locationsById.set(location.id, location);
        return {
          ...current,
          locations: [...locationsById.values()],
          locationPagination: result.data.locationPagination,
        };
      });
    } else {
      setError(result.data.error ? errorMessage(result.data.error) : "خواندن شعب بیشتر ممکن نشد.");
    }
    setLocationLoadingMore(false);
  }

  const selectedRow = useMemo(() => {
    if (!data?.gateways || !selectedBusinessId) return null;
    const loc = selectedLocationId || null;
    return data.gateways.find((row) => row.businessId === selectedBusinessId && row.locationId === loc) ?? null;
  }, [data?.gateways, selectedBusinessId, selectedLocationId]);

  const branchReadiness = data?.branchReadiness && data.branchReadiness.businessId === selectedBusinessId
    ? data.branchReadiness
    : null;

  const keyRows = useMemo(() => {
    const businesses = data?.businesses ?? [];
    const gateways = data?.gateways ?? [];
    return businesses.map((business) => {
      const key = gateways.find((row) => row.businessId === business.businessId && row.locationId === null);
      const readiness = data?.tenantReadiness?.find((item) => item.businessId === business.businessId) ?? null;
      return { business, key: key ?? null, readiness };
    });
  }, [data?.businesses, data?.gateways, data?.tenantReadiness]);

  async function write(body: Record<string, unknown>, key: string, method: "PUT" | "POST" = "POST") {
    setBusy(key);
    setError("");
    setNotice("");
    const result = await api<{
      error?: string;
      detail?: string | null;
      gateway?: { syncError?: string | null };
      status?: GatewayStatus;
    }>("/api/platform/ai/gateway", { method, body: JSON.stringify(body) });
    setBusy("");
    if (!result.ok) {
      const message = result.data.error ? errorMessage(result.data.error) : "انجام عملیات ممکن نشد.";
      setError(result.data.status && !result.data.status.ok
        ? gatewayProbeErrorFa(result.data.status)
        : result.data.detail ? message + " — " + result.data.detail : message);
      return false;
    }
    // Business verification is independent from global gateway diagnostics.
    // The API returns 200 even when the completion probe itself fails.
    if (result.data.status && !result.data.status.ok) {
      setError(gatewayProbeErrorFa(result.data.status));
      await load();
      return false;
    }
    if (result.data.gateway?.syncError) {
      setError(result.data.gateway.syncError);
      await load();
      return false;
    }
    setNotice(key === "verify" ? "اعتبار کلید کسب‌وکار تأیید شد." : "عملیات کلید مجازی با موفقیت انجام شد.");
    await load();
    return true;
  }

  async function submitConfig(confirmCredentialReplacement = false) {
    if (!draft) return;
    setBusy("config");
    setError("");
    setNotice("");
    const result = await api<{
      error?: string;
      detail?: string | null;
      gateway?: GatewayConfig;
    }>("/api/platform/ai/gateway", {
      method: "PUT",
      body: JSON.stringify({
        action: "config",
        gateway: { ...draft, masterKey: masterKey || undefined },
        ...(confirmCredentialReplacement ? { confirmCredentialReplacement: true } : {}),
      }),
    });
    setBusy("");
    if (!result.ok) {
      if (result.data.error === "ai_gateway_credential_undecryptable" && !confirmCredentialReplacement) {
        // The stored master key cannot be decrypted; ask the operator to
        // explicitly confirm before it is replaced (it may still be a live
        // credential inside LiteLLM).
        setMasterKeyRecoveryConfirmOpen(true);
        return;
      }
      const message = result.data.error ? errorMessage(result.data.error) : "انجام عملیات ممکن نشد.";
      setError(result.data.detail ? `${message} — ${result.data.detail}` : message);
      return;
    }
    setNotice("تغییرات ذخیره شد.");
    setMasterKey("");
    await load();
  }

  async function saveConfig(event: FormEvent) {
    event.preventDefault();
    await submitConfig(false);
  }

  async function probe() {
    if (!draft) return;
    setBusy("probe");
    setError("");
    setNotice("");
    const result = await api<{ status: GatewayStatus; error?: string }>("/api/platform/ai/gateway", {
      method: "PUT",
      body: JSON.stringify({ action: "probe", gateway: { ...draft, masterKey: masterKey || undefined } }),
    });
    setBusy("");
    if (!result.ok) {
      setError(result.data.error ? errorMessage(result.data.error) : "بررسی ارتباط ممکن نشد.");
      return;
    }
    setData((current) => (current ? { ...current, status: result.data.status } : current));
  }

  if (loading) return (
    <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری تنظیمات هوش مصنوعی" className="min-w-0 space-y-4">
      <V18Skeleton style={{ height: 36, maxWidth: 360 }} />
      <V18Skeleton style={{ height: 180 }} />
      <V18Skeleton style={{ height: 240 }} />
    </div>
  );

  const status = data?.status;
  const canManageAi = can("ai.config.manage");

  return (
    <div className="min-w-0 space-y-4 sm:space-y-6">
      <div className="v19-command">
        <div className="v19-command-top">
          <div className="v19-command-title">
            <div className="flex flex-wrap items-center gap-2">
              <h1>تنظیمات هوش مصنوعی</h1>
              <V18Pill tone={data?.runtimeReadiness?.ready ? "positive" : "warn"}>{readinessText(data?.runtimeReadiness)}</V18Pill>
            </div>
            <p>
              این صفحه فقط اتصال فنی دروازهٔ هوش مصنوعی و چرخهٔ عمر کلیدهای مجازی کسب‌وکارها را مدیریت می‌کند. مدل‌ها، ارائه‌دهنده‌ها، مسیریابی و مسیرهای جایگزین در دروازهٔ هوش مصنوعی تنظیم می‌شوند؛ قیمت و اعتبار در بخش صورت‌حساب و درآمد مدیریت می‌شود.
            </p>
          </div>
        </div>
        <div className="v19-command-bottom">
          <AiConsoleNav />
        </div>
      </div>

      {error ? <V18Alert tone="danger" title={error} /> : null}
      {notice ? <V18Alert tone="positive" title={notice} /> : null}

      <V18Panel title="اتصال به دروازهٔ هوش مصنوعی">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="platform-muted">وضعیت اجرای پلتفرم</dt>
            <dd className="mt-1 font-medium">{readinessText(data?.runtimeReadiness)}</dd>
          </div>
          <div>
            <dt className="platform-muted">مدل گفت‌وگو</dt>
            <dd className="mt-1 font-medium" dir="ltr">{draft?.chatModel || data?.platformModel || "—"}</dd>
          </div>
          <div>
            <dt className="platform-muted">کلید مدیر</dt>
            <dd className={`mt-1 font-medium ${draft?.masterKeyState === "undecryptable" ? "platform-warn-text" : ""}`}>
              {draft?.masterKeyState === "undecryptable"
                ? "نیازمند بازیابی (رمزگشایی نشد)"
                : draft?.hasMasterKey
                  ? "ثبت شده"
                  : "ثبت نشده"}
            </dd>
          </div>
          <div className="sm:col-span-3">
            <dt className="platform-muted">نشانی پایه</dt>
            <dd className="mt-1 font-medium" dir="ltr">{draft?.baseUrl ?? data?.platformBaseUrl ?? "—"}</dd>
          </div>
        </dl>

        {status ? (
          <div className="platform-box mt-4 text-sm">
            <p className={status.ok ? "platform-success-text" : "platform-danger-text"}>
              {status.ok ? "تست اتصال موفق بود" : gatewayProbeErrorFa(status)}
              {status.latencyMs !== null ? <> · <bdi dir="ltr">{formatPersianNumber(status.latencyMs)} میلی‌ثانیه</bdi></> : ""}
            </p>
            <div className="mt-3 grid gap-2">
              {(status.stages ?? []).filter((stage) => !stage.skipped).map((stage) => (
                <div key={stage.key} className="platform-box p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>{PROBE_STAGE_FA[stage.key] ?? stage.label}</strong>
                    <span className={stage.ok ? "platform-success-text" : "platform-danger-text"}>{stageText(stage)}</span>
                    {stage.status ? <span>کد وضعیت: <bdi dir="ltr">{formatPersianNumber(stage.status)}</bdi></span> : null}
                    {stage.model ? <span>مدل: <bdi dir="ltr" className="inline-block">{stage.model}</bdi></span> : null}
                  </div>
                  {stage.message ? <p className="platform-muted mt-1 text-xs">{stage.ok ? stage.message : gatewayErrorFa(stage.message, true)}</p> : null}
                  {stage.detail ? <details className="platform-muted mt-2 text-xs"><summary className="platform-summary">جزئیات فنی</summary><p className="mt-1 break-all" dir="ltr">{stage.detail}</p></details> : null}
                </div>
              ))}
            </div>
            {status.models.length > 0 ? <p className="platform-muted mt-2 text-xs" dir="ltr">{status.models.join("، ")}</p> : null}
          </div>
        ) : null}

        {canManageAi && draft ? (
          <form onSubmit={saveConfig} className="mt-4 grid gap-4 lg:grid-cols-2">
            <label className="platform-check-row text-sm lg:col-span-2">
              <input className="platform-check" type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
              فعال
            </label>
            <V18Field label="نشانی پایه" htmlFor="gateway-base-url">
              <input id="gateway-base-url" className="v18-input" dir="ltr" value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} />
            </V18Field>
            <V18Field
              label="کلید اصلی"
              htmlFor="gateway-master-key"
              hint={
                draft.masterKeyState === "undecryptable"
                  ? "کلید ذخیره‌شده با کلید رمزگشایی این استقرار قابل خواندن نیست. پیش از وارد کردن کلید تازه، در صورت امکان کلید رمزگشایی استقرار را بازیابی کنید؛ در غیر این صورت، ثبت کلید تازه نیاز به تأیید صریح دارد."
                  : draft.hasMasterKey
                    ? "کلید ذخیره شده است؛ برای حفظ آن خالی بگذارید."
                    : "کلید مدیر دروازهٔ هوش مصنوعی را وارد کنید."
              }
            >
              <input id="gateway-master-key" className="v18-input" dir="ltr" type="password" value={masterKey} onChange={(event) => setMasterKey(event.target.value)} autoComplete="off" />
            </V18Field>
            <V18Field label="نام مستعار مدل پیش‌فرض گفتگو" htmlFor="gateway-chat-model" hint="باید دقیقاً در فهرست مدل‌های دروازه وجود داشته باشد.">
              <input id="gateway-chat-model" className="v18-input" dir="ltr" placeholder="نام مستعار مدل گفتگو" value={draft.chatModel} onChange={(event) => setDraft({ ...draft, chatModel: event.target.value })} />
            </V18Field>
            <V18Field label="نام مستعار مدل بردارسازی" htmlFor="gateway-embedding-model" hint="اگر استخراج بردار فعال است، نام مستعار مدل بردارسازی را وارد کنید.">
              <input id="gateway-embedding-model" className="v18-input" dir="ltr" placeholder="نام مستعار مدل بردارسازی" value={draft.embeddingModel} onChange={(event) => setDraft({ ...draft, embeddingModel: event.target.value })} />
            </V18Field>
            <label className="platform-check-row text-sm lg:col-span-2">
              <input className="platform-check" type="checkbox" checked={draft.virtualKeysEnabled} onChange={(event) => setDraft({ ...draft, virtualKeysEnabled: event.target.checked })} />
              صدور و استفاده از کلید مجازی برای کسب‌وکارها
            </label>
            <div className="flex flex-wrap gap-2 lg:col-span-2">
              <V18Button type="submit" variant="primary" className="platform-touch" busy={busy === "config"} busyLabel="در حال ذخیره…">ذخیره تنظیمات</V18Button>
              <V18Button type="button" variant="ghost" className="platform-touch" busy={busy === "probe"} busyLabel="در حال آزمایش…" onClick={() => void probe()} disabled={Boolean(busy)}>
                آزمایش اتصال
              </V18Button>
            </div>
          </form>
        ) : null}
      </V18Panel>

      <V18Panel title="مدیریت کلیدهای مجازی کسب‌وکارها" description="مقدار محرمانه کلیدها نمایش داده نمی‌شود. هر ردیف وضعیت صدور کلید، همگام‌سازی و آمادگی سرویس را نشان می‌دهد.">
        {!data?.active ? (
          <div className="mb-3">
            <V18Alert tone="warn" title={`هوش مصنوعی هنوز آماده نیست: ${readinessText(data?.runtimeReadiness)}`} />
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 mb-4">
          <V18Field label="کسب‌وکار" htmlFor="gateway-business">
            <SearchableSelect
              id="gateway-business"
              ariaLabel="کسب‌وکار"
              className="min-h-11"
              value={selectedBusinessId}
              onChange={(value) => {
                setSelectedBusinessId(value);
                setSelectedLocationId("");
                setLocationSearchInput("");
                setLocationSearch("");
              }}
              onQueryChange={setPickerQueryInput}
              loading={pickerLoading}
              options={pickerBusinesses.map((business) => ({ value: business.businessId, label: business.businessName }))}
              searchPlaceholder="جستجوی کسب‌وکار…"
            />
          </V18Field>
          {selectedBusinessId ? (
            <div className="space-y-1">
              <V18Field label="شعبه (اختیاری)" htmlFor="gateway-location">
                <SearchableSelect
                  id="gateway-location"
                  ariaLabel="شعبه (اختیاری)"
                  className="min-h-11"
                  value={selectedLocationId}
                  onChange={(value) => {
                    setSelectedLocationId(value);
                    setLocationSearchInput("");
                    setLocationSearch("");
                  }}
                  onQueryChange={setLocationSearchInput}
                  loading={locationLoading}
                  emptyText="شعبه‌ای یافت نشد."
                  searchPlaceholder="جستجوی شعبه…"
                  options={[{ value: "", label: "کل کسب‌وکار (پیش‌فرض)" }, ...businessLocations.map((loc) => ({ value: loc.id, label: loc.name }))]}
                />
              </V18Field>
              {data?.locationPagination && data.locationPagination.totalPages > data.locationPagination.page ? (
                <div className="platform-muted flex items-center justify-between gap-2 text-xs">
                  <span>{formatPersianNumber(businessLocations.length)} از {formatPersianNumber(data.locationPagination.total)} شعبه</span>
                  <V18Button
                    type="button"
                    variant="ghost"
                    className="platform-touch"
                    busy={locationLoadingMore}
                    busyLabel="در حال بارگذاری…"
                    onClick={() => void loadMoreLocations()}
                    disabled={locationLoading || locationLoadingMore || locationSearchInput.trim() !== locationSearch}
                  >
                    بارگذاری شعب بیشتر
                  </V18Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {selectedBusinessId ? (
          <div className="space-y-4 pt-4" style={{ borderTop: "1px solid var(--v18-border)" }}>
            <div className="platform-box text-sm" style={branchReadiness?.ready && branchReadiness.entitled ? { background: "var(--v18-primary-soft)", borderColor: "var(--v18-primary-border)" } : { background: "var(--v18-warn-soft)", borderColor: "var(--v18-warn-border)" }}>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <p>دسترسی به هوش مصنوعی: <strong>{branchReadiness?.entitled ? "فعال" : "غیرفعال"}</strong></p>
                <p>پیکربندی دروازه: <strong>{branchReadiness?.gatewayReady ? "آماده" : "غیرفعال/ناقص"}</strong></p>
                <p>اتصال به دروازه: <strong>{status ? (status.ok ? "آخرین آزمون موفق" : "آخرین آزمون ناموفق") : "آزمون نشده"}</strong></p>
                <p>کلید مجازی: <strong>{branchReadiness?.virtualKeyRequired ? (branchReadiness.virtualKeyReady ? "آماده" : "نیازمند صدور/رفع خطا") : "الزامی نیست"}</strong></p>
                <p>وضعیت اجرای سرویس: <strong>{branchReadiness?.ready && branchReadiness.entitled ? "آماده" : "نیازمند تنظیم"}</strong></p>
                {/* Audit F24: technical readiness is not commercial readiness. Affordability
                    (wallet balance vs. the per-turn precheck) is a billing decision and is
                    shown on the Billing tab, not inferred from this badge. */}
                <p className="platform-muted text-xs">
                  «آماده» یعنی پیکربندی فنی کامل است؛ به‌معنای قابل‌پرداخت بودن برای کسب‌وکار نیست.
                </p>
                <p>منبع اعتبارنامه: <strong>{branchReadiness ? CREDENTIAL_SOURCE_FA[branchReadiness.credentialSource] : "—"}</strong></p>
                <p>
                  کلید کسب‌وکار:{" "}
                  <strong className={branchReadiness?.businessCredentialUndecryptable ? "platform-warn-text" : undefined}>
                    {branchReadiness?.businessCredentialUndecryptable
                      ? "نیازمند بازیابی (رمزگشایی نشد)"
                      : branchReadiness?.businessHasKey
                        ? "صادر شده"
                        : "صادر نشده"}
                  </strong>
                </p>
                {selectedLocationId ? (
                  <p>
                    کلید شعبه:{" "}
                    <strong className={branchReadiness?.branchCredentialUndecryptable ? "platform-warn-text" : undefined}>
                      {branchReadiness?.branchCredentialUndecryptable
                        ? "نیازمند بازیابی (رمزگشایی نشد)"
                        : branchReadiness?.branchHasKey
                          ? "صادر شده (اختصاصی شعبه)"
                          : branchReadiness?.inheritedFromBusiness
                            ? "به‌ارث‌رسیده از کسب‌وکار"
                            : "صادر نشده"}
                    </strong>
                  </p>
                ) : null}
              </div>
              {branchReadiness && (!branchReadiness.ready || !branchReadiness.entitled) ? (
                <p className="platform-muted mt-2 text-xs">علت: {!branchReadiness.entitled ? "دسترسی دستیار فعال نشده است" : readinessText(branchReadiness)}</p>
              ) : null}
            </div>
            <div className="grid gap-2 text-sm sm:grid-cols-3">
              <p>مدل مؤثر: <bdi dir="ltr" className="font-medium">{branchReadiness?.effectiveModel ?? selectedRow?.effectiveModel ?? draft?.chatModel ?? "—"}</bdi></p>
              <p>وضعیت کلید: {selectedRow?.hasVirtualKey ? "صادر شده" : "صادر نشده"}</p>
              <p>شناسه مستعار کلید: <bdi dir="ltr">{selectedRow?.keyAlias ?? "—"}</bdi></p>
              <p>آخرین بررسی/همگام‌سازی کلید مؤثر: {fmtDate(branchReadiness?.lastVerifiedAt ?? null)}</p>
            </div>
            {selectedLocationId && branchReadiness?.businessSyncError ? (
              <V18Alert tone="danger" title="خطای همگام‌سازی کلید کسب‌وکار">{branchReadiness.businessSyncError}</V18Alert>
            ) : null}
            {(branchReadiness?.branchSyncError ?? (selectedLocationId ? selectedRow?.syncError : null)) ? (
              <V18Alert tone="danger" title="خطای همگام‌سازی کلید شعبه">{branchReadiness?.branchSyncError ?? selectedRow?.syncError}</V18Alert>
            ) : null}
            {!selectedLocationId && (branchReadiness?.businessSyncError ?? selectedRow?.syncError) ? (
              <V18Alert tone="danger" title="خطای همگام‌سازی کلید کسب‌وکار">{branchReadiness?.businessSyncError ?? selectedRow?.syncError}</V18Alert>
            ) : null}
            {canManageAi ? (
              <div className="flex flex-wrap gap-2">
                <V18Button variant="primary" className="platform-touch" busy={busy === "sync"} busyLabel="در حال صدور…" onClick={() => void write({ action: "sync_key", businessId: selectedBusinessId, locationId: selectedLocationId || null }, "sync")} disabled={Boolean(busy)}>
                  صدور / همگام‌سازی
                </V18Button>
                <V18Button variant="ghost" className="platform-touch" busy={busy === "verify"} busyLabel="در حال بررسی…" onClick={() => void write({ action: "verify_key", businessId: selectedBusinessId, locationId: selectedLocationId || null }, "verify")} disabled={Boolean(busy) || !selectedRow?.hasVirtualKey}>
                  بررسی اعتبار
                </V18Button>
                <V18Button variant="ghost" className="platform-touch" busy={busy === "rotate"} busyLabel="در حال بازسازی…" onClick={() => setRotateConfirmOpen(true)} disabled={Boolean(busy)}>
                  بازسازی کلید
                </V18Button>
                <V18Button variant="danger" className="platform-touch" busy={busy === "revoke"} busyLabel="در حال ابطال…" onClick={() => setRevokeConfirmOpen(true)} disabled={Boolean(busy) || !selectedRow?.hasVirtualKey}>
                  ابطال کلید
                </V18Button>
              </div>
            ) : null}
          </div>
        ) : <p className="platform-muted text-sm">یک کسب‌وکار را انتخاب کنید.</p>}

        <div className="mt-5 flex flex-wrap items-end gap-3 pt-4" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <V18Field label="جستجوی کسب‌وکار در فهرست" htmlFor="gateway-fleet-search">
            <input
              id="gateway-fleet-search"
              className="v18-input"
              placeholder="نام کسب‌وکار…"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </V18Field>
          <V18Field label="وضعیت" htmlFor="gateway-fleet-status">
            <select
              id="gateway-fleet-status"
              className="v18-select"
              value={statusFilter}
              onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}
            >
              {FLEET_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </V18Field>
        </div>

        <div className="mt-3 hidden overflow-x-auto md:block">
          <table className="platform-table table-fixed text-sm">
            <thead>
              <tr>
                <th className="w-[28%]">کسب‌وکار و شناسه کلید</th>
                <th className="w-[12%]">دسترسی</th>
                <th className="w-[22%]">وضعیت کلید</th>
                <th className="w-[25%]">آمادگی و خطا</th>
                <th className="w-[13%]">مدیریت</th>
              </tr>
            </thead>
            <tbody>
              {keyRows.map(({ business, key, readiness }) => (
                <tr key={business.businessId}>
                  <td>
                    <p className="font-medium">{business.businessName}</p>
                    {readiness?.hasBranchOverride ? <p className="platform-muted text-xs">دارای کلید اختصاصی شعبه</p> : null}
                    {key?.keyAlias ? <bdi dir="ltr" className="platform-muted mt-1 block max-w-full truncate text-xs" title={key.keyAlias}>{key.keyAlias}</bdi> : null}
                  </td>
                  <td>{business.aiEntitled ? "فعال" : "غیرفعال"}</td>
                  <td>
                    <p>{key?.credentialState === "undecryptable" ? "نیازمند بازیابی اعتبارنامه" : key?.syncError ? "خطای همگام‌سازی" : key?.hasVirtualKey ? "صادر شده (اعتبار نامشخص)" : "صادر نشده"}</p>
                    {key?.syncedAt ? <p className="platform-muted mt-1 text-xs">آخرین همگام‌سازی: {fmtDate(key.syncedAt)}</p> : null}
                  </td>
                  <td>
                    <p>{readiness ? FLEET_STATUS_FA[readiness.status] ?? readinessText(readiness) : "—"}</p>
                    {key?.syncError ? <details className="platform-danger-text mt-1 text-xs"><summary className="platform-summary">نمایش خطا</summary><p>{gatewayErrorFa(key.syncError)}</p><p dir="ltr" className="platform-muted mt-1 break-all">{key.syncError}</p></details> : null}
                  </td>
                  <td>
                    <V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => { setSelectedBusinessId(business.businessId); setSelectedLocationId(""); }}>مدیریت</V18Button>
                  </td>
                </tr>
              ))}
              {keyRows.length === 0 ? <tr><td colSpan={5} className="platform-muted py-6 text-center">کسب‌وکاری با این فیلتر یافت نشد.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="mt-3 grid gap-3 md:hidden">
          {keyRows.map(({ business, key, readiness }) => (
            <div key={business.businessId} className="platform-row-card text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold">{business.businessName}</p>
                  <p className="platform-muted mt-1 text-xs">دسترسی: {business.aiEntitled ? "فعال" : "غیرفعال"}</p>
                </div>
                <V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => { setSelectedBusinessId(business.businessId); setSelectedLocationId(""); }}>مدیریت</V18Button>
              </div>
              <p className="mt-2">وضعیت کلید: {key?.credentialState === "undecryptable" ? "نیازمند بازیابی" : key?.syncError ? "خطای همگام‌سازی" : key?.hasVirtualKey ? "صادر شده (اعتبار نامشخص)" : "صادر نشده"}</p>
              <p>آمادگی سرویس: {readiness ? FLEET_STATUS_FA[readiness.status] ?? readinessText(readiness) : "—"}</p>
              {key?.keyAlias ? <bdi dir="ltr" className="platform-muted mt-2 block truncate text-xs" title={key.keyAlias}>{key.keyAlias}</bdi> : null}
              {key?.syncError ? <details className="mt-2 text-xs"><summary className="platform-summary platform-danger-text">نمایش خطا</summary><p>{gatewayErrorFa(key.syncError)}</p><p dir="ltr" className="platform-muted mt-1 break-all">{key.syncError}</p></details> : null}
            </div>
          ))}
          {keyRows.length === 0 ? <p className="platform-muted py-6 text-center text-sm">کسب‌وکاری با این فیلتر یافت نشد.</p> : null}
        </div>

        {data?.pagination && data.pagination.totalPages > 1 ? (
          <div className="platform-muted mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              صفحهٔ {formatPersianNumber(data.pagination.page)} از {formatPersianNumber(data.pagination.totalPages)} ({formatPersianNumber(data.pagination.total)} کسب‌وکار)
            </span>
            <div className="flex gap-2">
              <V18Button variant="ghost" className="platform-touch" onClick={() => setPage(Math.max(1, data.pagination.page - 1))} disabled={data.pagination.page <= 1}>قبلی</V18Button>
              <V18Button variant="ghost" className="platform-touch" onClick={() => setPage(Math.min(data.pagination.totalPages, data.pagination.page + 1))} disabled={data.pagination.page >= data.pagination.totalPages}>بعدی</V18Button>
            </div>
          </div>
        ) : null}
      </V18Panel>

      <V18SlideOver
        open={rotateConfirmOpen}
        onClose={() => { if (busy !== "rotate") setRotateConfirmOpen(false); }}
        title="بازسازی کلید مجازی؟"
        description="کلید فعلی باطل می‌شود و کلید تازه‌ای صادر می‌گردد."
        footer={<>
          <V18Button variant="ghost" className="platform-touch" disabled={busy === "rotate"} onClick={() => setRotateConfirmOpen(false)}>انصراف</V18Button>
          <V18Button variant="primary" className="platform-touch" busy={busy === "rotate"} busyLabel="در حال بازسازی…" onClick={() => {
            setRotateConfirmOpen(false);
            void write({ action: "rotate_key", businessId: selectedBusinessId, locationId: selectedLocationId || null }, "rotate");
          }}>بازسازی کلید</V18Button>
        </>}
      >
        <p className="text-sm leading-7">
          کلید فعلی این کسب‌وکار/شعبه باطل می‌شود و کلید تازه‌ای صادر می‌گردد. تا صدور کلید جدید، درخواست‌های هوش مصنوعی این کسب‌وکار ممکن است موقتاً با خطا مواجه شوند. این عملیات را فقط در صورت لزوم (مثلاً افشای احتمالی کلید) انجام دهید.
        </p>
      </V18SlideOver>

      <V18SlideOver
        open={revokeConfirmOpen}
        onClose={() => { if (busy !== "revoke") setRevokeConfirmOpen(false); }}
        title="ابطال کلید مجازی؟"
        description="کلید فعلی باطل می‌شود و دیگر قابل استفاده نخواهد بود."
        footer={<>
          <V18Button variant="ghost" className="platform-touch" disabled={busy === "revoke"} onClick={() => setRevokeConfirmOpen(false)}>انصراف</V18Button>
          <V18Button variant="danger" className="platform-touch" busy={busy === "revoke"} busyLabel="در حال ابطال…" onClick={() => {
            setRevokeConfirmOpen(false);
            void write({ action: "revoke_key", businessId: selectedBusinessId, locationId: selectedLocationId || null }, "revoke");
          }}>ابطال کلید</V18Button>
        </>}
      >
        <p className="text-sm leading-7">
          کلید مجازی فعلی این کسب‌وکار/شعبه در دروازه باطل می‌شود و دیگر قابل استفاده نخواهد بود. تا صدور دستی کلید تازه، این کسب‌وکار به هوش مصنوعی دسترسی نخواهد داشت. این عملیات بازگشت‌ناپذیر است.
        </p>
      </V18SlideOver>

      <V18SlideOver
        open={masterKeyRecoveryConfirmOpen}
        onClose={() => { if (busy !== "config") setMasterKeyRecoveryConfirmOpen(false); }}
        title="جایگزینی کلید مدیر رمزگشایی‌نشدنی؟"
        description="کلید ذخیره‌شده با کلید رمزگشایی این استقرار قابل خواندن نیست."
        footer={<>
          <V18Button variant="ghost" className="platform-touch" disabled={busy === "config"} onClick={() => setMasterKeyRecoveryConfirmOpen(false)}>انصراف</V18Button>
          <V18Button variant="danger" className="platform-touch" busy={busy === "config"} busyLabel="در حال ذخیره…" onClick={() => {
            setMasterKeyRecoveryConfirmOpen(false);
            void submitConfig(true);
          }}>جایگزینی کلید</V18Button>
        </>}
      >
        <p className="text-sm leading-7">
          کلید مدیر ذخیره‌شدهٔ فعلی با کلید رمزگشایی این استقرار قابل خواندن نیست؛ ممکن است همچنان در دروازه معتبر و فعال باشد. اگر مطمئن نیستید، به‌جای ادامه، کلید رمزگشایی استقرار را بازیابی کنید. ادامه این عملیات کلید ذخیره‌شده را با مقدار واردشده جایگزین می‌کند؛ کلید قبلی در دروازه باطل نخواهد شد.
        </p>
      </V18SlideOver>
    </div>
  );
}
