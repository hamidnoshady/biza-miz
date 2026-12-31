"use client";

/**
 * Issue #1343 — «مدیریت دمو» in the Superadmin console.
 *
 * The Demo stack is an isolated deployment/database (see deploy/demo and
 * migrations/0297_demo_session_foundation.sql). Today the schema exposes one
 * safe operational slice: the session inventory recorded in
 * `platform_demo_sessions` and ending a live session (`revoked_at`), both
 * guarded server-side by the Demo deployment marker and `demo.read` /
 * `demo.manage` + recent auth.
 *
 * The rest of the issue's controls — per-industry enable/disable, the global
 * kill switch, template integrity/reset, cross-deployment release controls —
 * need schema and a control plane from #1341/#1342/#1353. This page states
 * those gaps honestly instead of showing disabled buttons that pretend to work.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PlatformConfirmDialog } from "@/components/platform/dialogs";
import { INDUSTRIES, INDUSTRY_LABELS, type Industry } from "@/lib/industries";
import { fmtDateTime, formatPersianNumber } from "@/lib/platform-format";
import {
  Button,
  Card,
  EmptyState,
  ErrorBox,
  Field,
  InfoBox,
  SkeletonRows,
  StatCard,
  api,
  errorMessage,
  inputClass,
  selectClass,
  useCan,
} from "../ui";

type DemoStatus = "active" | "provisioning" | "cleanup" | "expired" | "revoked";

interface DemoSession {
  id: string;
  businessId: string;
  businessName: string | null;
  businessSubdomain: string;
  industry: string;
  templateVersion: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  provisioningState: string;
  cleanupState: string;
  status: DemoStatus;
}

interface DemoHealth {
  total: number;
  active: number;
  provisioning: number;
  cleanup: number;
  expired: number;
  revoked: number;
  cleanupFailed: number;
  cleanupOutstanding: number;
}

interface DemoIndustrySummary {
  industry: string;
  total: number;
  active: number;
  provisioning: number;
  templateVersions: string[];
  latestCreatedAt: string | null;
  latestExpiresAt: string | null;
}

interface DemoListResponse {
  sessions: DemoSession[];
  total: number;
  limit: number;
  offset: number;
  query: string;
  status: string;
  industry: string;
  health: DemoHealth;
  industries: DemoIndustrySummary[];
  deployment: { profile: "demo"; databaseVerified: true };
  generatedAt: string;
  error?: string;
}

const PAGE_LIMIT = 25;

const STATUS_META: Record<DemoStatus, { label: string; cls: string }> = {
  active: {
    label: "فعال",
    cls: "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  provisioning: {
    label: "در حال آماده‌سازی",
    cls: "border-sky-500/30 bg-sky-500/15 text-sky-700 dark:text-sky-300",
  },
  cleanup: {
    label: "در حال پاک‌سازی",
    cls: "border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  expired: {
    label: "منقضی",
    cls: "border-border bg-muted text-muted-foreground",
  },
  revoked: {
    label: "پایان‌یافته",
    cls: "border-red-500/30 bg-red-500/15 text-red-700 dark:text-red-300",
  },
};

function industryLabel(value: string): string {
  return INDUSTRY_LABELS[value as Industry] ?? value;
}

function statusBadge(status: DemoStatus) {
  const meta = STATUS_META[status] ?? { label: status, cls: "border-border bg-muted text-muted-foreground" };
  return (
    <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.cls}`}>
      {meta.label}
    </span>
  );
}

function DemoStatusBadge({ status }: { status: DemoStatus }) {
  return statusBadge(status);
}

function demoErrorText(code: string | undefined): string {
  return errorMessage(code);
}

export default function PlatformDemoPage() {
  const can = useCan();
  const canManage = can("demo.manage");

  const [data, setData] = useState<DemoListResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState("");
  const [industryFilter, setIndustryFilter] = useState("");
  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  const [terminateTarget, setTerminateTarget] = useState<DemoSession | null>(null);
  const [terminateReason, setTerminateReason] = useState("");
  const [terminateBusy, setTerminateBusy] = useState(false);
  const [terminateError, setTerminateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRefreshing(true);
    const params = new URLSearchParams();
    params.set("limit", String(PAGE_LIMIT));
    params.set("offset", String(offset));
    if (statusFilter) params.set("status", statusFilter);
    if (industryFilter) params.set("industry", industryFilter);
    if (appliedQuery) params.set("q", appliedQuery);
    const result = await api<DemoListResponse & { error?: string }>(
      `/api/platform/demo/sessions?${params.toString()}`,
    );
    setRefreshing(false);
    if (!result.ok) {
      setLoadError(demoErrorText(result.data.error));
      return;
    }
    setLoadError(null);
    setData(result.data);
  }, [statusFilter, industryFilter, appliedQuery, offset]);

  useEffect(() => {
    void load();
  }, [load, reloadTick]);

  const refresh = useCallback(() => {
    setReloadTick((value) => value + 1);
  }, []);

  function submitFilters(event: FormEvent) {
    event.preventDefault();
    setAppliedQuery(queryInput.trim());
    setOffset(0);
    refresh();
  }

  function clearFilters() {
    setStatusFilter("");
    setIndustryFilter("");
    setQueryInput("");
    setAppliedQuery("");
    setOffset(0);
    refresh();
  }

  function openTerminate(session: DemoSession) {
    setTerminateTarget(session);
    setTerminateReason("");
    setTerminateError(null);
    setNotice(null);
  }

  async function confirmTerminate() {
    if (!terminateTarget) return;
    setTerminateBusy(true);
    setTerminateError(null);
    const result = await api<{ session?: DemoSession; error?: string }>(
      "/api/platform/demo/sessions",
      {
        method: "POST",
        body: JSON.stringify({
          action: "terminate",
          id: terminateTarget.id,
          reason: terminateReason.trim() || null,
        }),
      },
    );
    setTerminateBusy(false);
    if (!result.ok) {
      const code = result.data.error;
      setTerminateError(demoErrorText(code));
      if (code === "demo_session_not_active" || code === "demo_session_not_found") {
        refresh();
      }
      return;
    }
    const target = terminateTarget;
    setTerminateTarget(null);
    setTerminateReason("");
    setNotice(
      `نشست دمو «${target.businessName ?? target.businessSubdomain}» پایان یافت و در تاریخچهٔ رویدادها ثبت شد.`,
    );
    refresh();
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-lg font-bold text-foreground">مدیریت دمو</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
            فهرست نشست‌های استک جداگانهٔ دمو و پایان‌دادن نشست‌های فعال.
          </p>
        </header>
        {loadError ? (
          <>
            <ErrorBox>{loadError}</ErrorBox>
            <div>
              <Button variant="ghost" onClick={refresh} disabled={refreshing}>
                {refreshing ? "در حال تلاش…" : "تلاش دوباره"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((item) => (
                <Card key={item}>
                  <SkeletonRows rows={1} />
                </Card>
              ))}
            </div>
            <Card title="نشست‌های دمو">
              <SkeletonRows rows={5} />
            </Card>
          </>
        )}
      </div>
    );
  }

  const health = data.health;
  const filtered = Boolean(statusFilter || industryFilter || appliedQuery);
  const from = data.total === 0 ? 0 : data.offset + 1;
  const to = Math.min(data.offset + data.sessions.length, data.total);
  const hasPrev = data.offset > 0;
  const hasNext = data.offset + data.limit < data.total;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-foreground">مدیریت دمو</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
            فهرست نشست‌های استک جداگانهٔ دمو، نسخه‌های قالب مشاهده‌شده به‌ازای هر صنعت و پایان‌دادن
            نشست‌های فعال. این مسیر فقط روی پایگاه‌دادهٔ دمو با نشانهٔ معتبر اجرا می‌شود و روی
            استقرار تولید اثری ندارد.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            آخرین به‌روزرسانی: {fmtDateTime(data.generatedAt)}
          </span>
          <Button variant="ghost" onClick={refresh} disabled={refreshing}>
            {refreshing ? "در حال به‌روزرسانی…" : "به‌روزرسانی"}
          </Button>
        </div>
      </header>

      <ErrorBox>{loadError}</ErrorBox>
      <InfoBox>{notice}</InfoBox>

      <InfoBox>
        بخش‌های دیگر مدیریت دمو — کلید سراسری توقف، فعال/غیرفعال‌سازی هر صنعت، یکپارچگی و بازنشانی
        قالب و کنترل انتشار استک دمو — پس از تکمیل #1341، #1342 و #1353 اضافه می‌شوند. این صفحه
        فقط قابلیت‌های پشتیبانی‌شده توسط طرحوارهٔ فعلی را نمایش می‌دهد.
      </InfoBox>

      {!canManage ? (
        <InfoBox>
          سطح دسترسی شما فقط مشاهده است؛ پایان‌دادن نشست‌های دمو به دسترسی «مدیریت دمو» و ورود
          تازه نیاز دارد.
        </InfoBox>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="نشست‌های فعال"
          value={formatPersianNumber(health.active)}
          tone="ok"
          hint="آماده و بدون پایان یا انقضا"
        />
        <StatCard
          label="در حال آماده‌سازی"
          value={formatPersianNumber(health.provisioning)}
          tone="warn"
          hint="هنوز آمادهٔ ورود نیستند"
        />
        <StatCard
          label="پاک‌سازی معلق"
          value={formatPersianNumber(health.cleanupOutstanding)}
          tone={health.cleanupFailed > 0 ? "bad" : "warn"}
          hint={
            health.cleanupFailed > 0
              ? `${formatPersianNumber(health.cleanupFailed)} مورد ناموفق`
              : "در انتظار پاک‌سازی"
          }
        />
        <StatCard
          label="منقضی‌شده"
          value={formatPersianNumber(health.expired)}
          tone="neutral"
          hint="بدون پایان دستی"
        />
        <StatCard
          label="پایان‌یافته"
          value={formatPersianNumber(health.revoked)}
          tone="neutral"
          hint={`از مجموع ${formatPersianNumber(health.total)} نشست`}
        />
      </div>

      <Card title="نسخه‌های قالب مشاهده‌شده به‌ازای صنعت">
        {data.industries.length === 0 ? (
          <EmptyState
            title="هنوز نشست دمویی برای گزارش صنعت‌ها ثبت نشده است."
            hint="پس از ساخت نخستین نشست در استک دمو، صنعت‌ها و نسخه‌های قالب مشاهده‌شده اینجا نمایش داده می‌شوند."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead>
                <tr className="border-b border-border text-start text-xs text-muted-foreground">
                  <th className="px-2 py-2 text-start font-medium">صنعت</th>
                  <th className="px-2 py-2 text-start font-medium">کل</th>
                  <th className="px-2 py-2 text-start font-medium">فعال</th>
                  <th className="px-2 py-2 text-start font-medium">در حال آماده‌سازی</th>
                  <th className="px-2 py-2 text-start font-medium">نسخه‌های قالب مشاهده‌شده</th>
                  <th className="px-2 py-2 text-start font-medium">آخرین انقضا</th>
                </tr>
              </thead>
              <tbody>
                {data.industries.map((row) => (
                  <tr key={row.industry} className="border-b border-border/60 last:border-0">
                    <td className="px-2 py-2 font-medium text-foreground">
                      {industryLabel(row.industry)}
                    </td>
                    <td className="px-2 py-2">{formatPersianNumber(row.total)}</td>
                    <td className="px-2 py-2">{formatPersianNumber(row.active)}</td>
                    <td className="px-2 py-2">{formatPersianNumber(row.provisioning)}</td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1">
                        {row.templateVersions.length === 0 ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          row.templateVersions.map((version) => (
                            <span
                              key={version}
                              dir="ltr"
                              className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs"
                            >
                              {version}
                            </span>
                          ))
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-muted-foreground">
                      {fmtDateTime(row.latestExpiresAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          این جدول فقط نسخه‌های قالبی را که در نشست‌های ثبت‌شده دیده شده‌اند نشان می‌دهد؛ بررسی
          یکپارچگی قالب و بازنشانی آن نیازمند سرویس قالب #1342 است.
        </p>
      </Card>

      <Card title="نشست‌های دمو">
        <form onSubmit={submitFilters} className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="جست‌وجو">
            <input
              className={inputClass}
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="زیردامنه، صنعت یا نسخهٔ قالب"
              maxLength={100}
              aria-label="جست‌وجو در نشست‌های دمو"
            />
          </Field>
          <Field label="وضعیت">
            <select
              className={selectClass}
              value={statusFilter}
              aria-label="فیلتر وضعیت نشست دمو"
              onChange={(event) => {
                setStatusFilter(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">همه</option>
              {(["active", "provisioning", "cleanup", "expired", "revoked"] as const).map((value) => (
                <option key={value} value={value}>
                  {STATUS_META[value].label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="صنعت">
            <select
              className={selectClass}
              value={industryFilter}
              aria-label="فیلتر صنعت نشست دمو"
              onChange={(event) => {
                setIndustryFilter(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">همه</option>
              {INDUSTRIES.map((value) => (
                <option key={value} value={value}>
                  {INDUSTRY_LABELS[value]}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap items-end gap-2 pb-4">
            <Button type="submit" disabled={refreshing}>
              اعمال فیلتر
            </Button>
            {filtered || queryInput ? (
              <Button variant="ghost" onClick={clearFilters} disabled={refreshing}>
                پاک‌کردن فیلترها
              </Button>
            ) : null}
          </div>
        </form>

        {data.sessions.length === 0 ? (
          <EmptyState
            title={filtered ? "نشست دمویی با این فیلترها پیدا نشد." : "هنوز نشست دمویی ثبت نشده است."}
            hint={
              filtered
                ? "فیلترها را پاک کنید یا عبارت جست‌وجوی دیگری امتحان کنید."
                : "نشست‌های ساخته‌شده در استک دمو اینجا با وضعیت، صنعت و زمان انقضا نمایش داده می‌شوند."
            }
            action={
              filtered ? (
                <Button variant="ghost" onClick={clearFilters} disabled={refreshing}>
                  پاک‌کردن فیلترها
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[64rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    <th className="px-2 py-2 text-start font-medium">کسب‌وکار</th>
                    <th className="px-2 py-2 text-start font-medium">صنعت</th>
                    <th className="px-2 py-2 text-start font-medium">نسخهٔ قالب</th>
                    <th className="px-2 py-2 text-start font-medium">وضعیت</th>
                    <th className="px-2 py-2 text-start font-medium">ایجاد</th>
                    <th className="px-2 py-2 text-start font-medium">انقضا</th>
                    <th className="px-2 py-2 text-start font-medium">پایان دستی</th>
                    <th className="px-2 py-2 text-start font-medium">اقدام</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((session) => {
                    const terminable =
                      session.status === "active" || session.status === "provisioning";
                    return (
                      <tr key={session.id} className="border-b border-border/60 last:border-0">
                        <td className="px-2 py-2">
                          <div className="font-medium text-foreground">
                            {session.businessName ?? "بدون نام"}
                          </div>
                          <div className="text-xs text-muted-foreground" dir="ltr">
                            {session.businessSubdomain}
                          </div>
                        </td>
                        <td className="px-2 py-2">{industryLabel(session.industry)}</td>
                        <td className="px-2 py-2">
                          <span
                            dir="ltr"
                            className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs"
                          >
                            {session.templateVersion}
                          </span>
                        </td>
                        <td className="px-2 py-2">
                          <DemoStatusBadge status={session.status} />
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">
                          {fmtDateTime(session.createdAt)}
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">
                          {fmtDateTime(session.expiresAt)}
                        </td>
                        <td className="px-2 py-2 text-muted-foreground">
                          {fmtDateTime(session.revokedAt)}
                        </td>
                        <td className="px-2 py-2">
                          {canManage && terminable ? (
                            <Button
                              variant="danger"
                              onClick={() => openTerminate(session)}
                              title={`پایان نشست ${session.businessSubdomain}`}
                            >
                              پایان نشست
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                نمایش {formatPersianNumber(from)} تا {formatPersianNumber(to)} از{" "}
                {formatPersianNumber(data.total)} نشست
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  disabled={!hasPrev || refreshing}
                  onClick={() => setOffset(Math.max(0, data.offset - data.limit))}
                >
                  قبلی
                </Button>
                <Button
                  variant="ghost"
                  disabled={!hasNext || refreshing}
                  onClick={() => setOffset(data.offset + data.limit)}
                >
                  بعدی
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <PlatformConfirmDialog
        open={terminateTarget !== null}
        onOpenChange={(open) => {
          if (!open && !terminateBusy) {
            setTerminateTarget(null);
            setTerminateReason("");
            setTerminateError(null);
          }
        }}
        title="پایان‌دادن نشست دمو"
        description={
          terminateTarget
            ? `نشست «${terminateTarget.businessName ?? terminateTarget.businessSubdomain}» (${terminateTarget.businessSubdomain}) بلافاصله پایان می‌یابد و ورود دموی این نشست دیگر کار نمی‌کند. این عملیات در تاریخچهٔ رویدادها ثبت می‌شود.`
            : undefined
        }
        confirmLabel="پایان نشست"
        cancelLabel="انصراف"
        onConfirm={confirmTerminate}
        busy={terminateBusy}
        error={terminateError}
        variant="destructive"
      >
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-foreground">
            دلیل (اختیاری، حداکثر ۳۰۰ نویسه)
          </span>
          <input
            className={inputClass}
            value={terminateReason}
            onChange={(event) => setTerminateReason(event.target.value)}
            maxLength={300}
            disabled={terminateBusy}
            aria-label="دلیل پایان نشست دمو"
          />
        </label>
      </PlatformConfirmDialog>
    </div>
  );
}
