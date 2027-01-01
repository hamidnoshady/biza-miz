"use client";

/**
 * Issue #1755 — the Torob merchant workspace for one managed shop.
 *
 * It extends the existing `/growth/torob/[shopId]` screen in place: every
 * existing publication, status, repair, page-toggle and webhook action is kept,
 * and the approved workspace tabs (Overview, Products, Clicks, Capabilities,
 * Insights) present only what the verified #1754/#1756 APIs can support.
 *
 * Nothing here talks to Torob directly. Reads go through the existing routes;
 * the only provider reads are the bounded single-day click pages the analytics
 * hook requests, and every state that lacks data says so instead of showing 0.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { ArrowRightIcon, RefreshCwIcon } from "lucide-react";
import { V18Alert, V18Button, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { api, errorMessageOrRaw } from "@/app/dashboard/ui";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { TOROB_PRODUCT_STATUS_COPY, TOROB_SHOP_STATUS_COPY } from "@/lib/torob/observed-state";
import {
  TOROB_PRODUCT_EVIDENCE_FILTERS,
  buildTorobInsights,
  isTorobClickPeriod,
  latestTorobClickDate,
  productEvidenceFor,
  summarizeTorobPeriod,
  torobAnalyticsErrorCopy,
  type TorobClickPeriod,
  type TorobInsightReport,
  type TorobProductEvidenceKey,
} from "@/lib/torob/workspace";
import { useTorobAnalytics } from "./use-torob-analytics";
import { TorobOverviewTab } from "./torob-overview-tab";
import { TorobProductsTab } from "./torob-products-tab";
import { TorobClicksTab } from "./torob-clicks-tab";
import { TorobCapabilitiesTab } from "./torob-capabilities-tab";
import { TorobInsightsTab } from "./torob-insights-tab";
import { TorobProductDetail } from "./torob-product-detail";
import { StatusResponse, WebhookQueuePanel } from "./torob-status-panels";
import {
  TOROB_WORKSPACE_TABS,
  clicksByProduct,
  isTorobWorkspaceTab,
  priceReportsByProduct,
  type FeedPreview,
  type PublicationResponse,
  type TorobWorkspaceTab,
} from "./torob-workspace-shared";
import styles from "./torob-workspace.module.css";

export function TorobWorkspace({
  shopId,
  canConfigure,
}: {
  shopId: string;
  canConfigure: boolean;
}) {
  const [data, setData] = useState<PublicationResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [feed, setFeed] = useState<FeedPreview | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [statusError, setStatusError] = useState("");
  const [webhookRefreshKey, setWebhookRefreshKey] = useState(0);
  const [tab, setTab] = useState<TorobWorkspaceTab>("overview");
  const [period, setPeriod] = useState<TorobClickPeriod>(7);
  const [filter, setFilter] = useState<TorobProductEvidenceKey>("all");
  const [detailProductId, setDetailProductId] = useState<string | null>(null);
  const productsHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const analytics = useTorobAnalytics({ shopId, period, enabled: !denied });
  const allDenied = denied || analytics.periodDenied || analytics.priceReportsDenied;

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), ...(search ? { search } : {}) });
    const { ok, status: httpStatus, data: body } = await api<PublicationResponse & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/publication?${query.toString()}`,
    );
    if (httpStatus === 403) {
      setDenied(true);
      return;
    }
    if (!ok) {
      setLoadError(errorMessageOrRaw(body.error) ?? "اطلاعات این فروشگاه خوانده نشد.");
      return;
    }
    setLoadError("");
    setData(body);
  }, [shopId, page, search]);

  const loadStatus = useCallback(async () => {
    const { ok, status: httpStatus, data: body } = await api<StatusResponse & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/status`,
    );
    if (httpStatus === 403) {
      setDenied(true);
      return;
    }
    if (!ok) {
      setStatusError(errorMessageOrRaw(body.error) ?? "وضعیت این فروشگاه در ترب خوانده نشد.");
      return;
    }
    setStatusError("");
    setStatus(body);
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Deep links from insights/evidence: `?tab=products&product=…` or `?tab=clicks&period=30`.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab");
    if (isTorobWorkspaceTab(requestedTab)) setTab(requestedTab);
    const requestedPeriod = Number(params.get("period"));
    if (isTorobClickPeriod(requestedPeriod)) setPeriod(requestedPeriod);
    const requestedEvidence = params.get("evidence");
    if (TOROB_PRODUCT_EVIDENCE_FILTERS.some((option) => option.key === requestedEvidence)) {
      setFilter(requestedEvidence as TorobProductEvidenceKey);
      if (!isTorobWorkspaceTab(requestedTab)) setTab("products");
    }
    const requestedProduct = params.get("product");
    if (requestedProduct) {
      setDetailProductId(requestedProduct);
      setTab("products");
    }
  }, []);

  useEffect(() => {
    const activeTab = document.getElementById(`torob-tab-${tab}`);
    activeTab?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [tab]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (period === 7) params.delete("period");
    else params.set("period", String(period));
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [period]);

  function writeUrl(nextTab: TorobWorkspaceTab, options?: { filter?: TorobProductEvidenceKey; productId?: string }) {
    const params = new URLSearchParams(window.location.search);
    if (nextTab === "overview") params.delete("tab");
    else params.set("tab", nextTab);
    if (options?.filter) params.set("evidence", options.filter);
    else params.delete("evidence");
    if (options?.productId) params.set("product", options.productId);
    else params.delete("product");
    if (period === 7) params.delete("period");
    else params.set("period", String(period));
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }

  function chooseTab(
    nextTab: TorobWorkspaceTab,
    options?: { filter?: TorobProductEvidenceKey; productId?: string },
  ) {
    setTab(nextTab);
    if (options?.filter) setFilter(options.filter);
    if (options?.productId) setDetailProductId(options.productId);
    writeUrl(nextTab, options);
  }

  function openProduct(productId: string, options?: { resetFilter?: boolean }) {
    if (options?.resetFilter) setFilter("all");
    chooseTab("products", { productId, filter: options?.resetFilter ? "all" : filter === "all" ? undefined : filter });
  }

  function openFilteredProducts(nextFilter: TorobProductEvidenceKey) {
    setFilter(nextFilter);
    chooseTab("products", { filter: nextFilter });
  }

  function openInsightHref(href: string) {
    try {
      const url = new URL(href, window.location.origin);
      const nextTab = url.searchParams.get("tab");
      const nextPeriod = Number(url.searchParams.get("period"));
      if (isTorobClickPeriod(nextPeriod)) setPeriod(nextPeriod);
      const evidence = url.searchParams.get("evidence");
      const filterValue = TOROB_PRODUCT_EVIDENCE_FILTERS.some((option) => option.key === evidence)
        ? (evidence as TorobProductEvidenceKey)
        : undefined;
      const product = url.searchParams.get("product");
      if (product) {
        setDetailProductId(product);
        setFilter("all");
        chooseTab("products", { productId: product, filter: "all" });
        return;
      }
      chooseTab(isTorobWorkspaceTab(nextTab) ? nextTab : "overview", filterValue ? { filter: filterValue } : undefined);
    } catch {
      chooseTab("overview");
    }
  }

  async function repair() {
    setBusy(true);
    setActionError("");
    const { ok, data: answer } = await api<{ error?: string }>(`/api/growth/torob/shops/${shopId}/repair`, {
      method: "POST",
    });
    setBusy(false);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "تعمیر ناموفق بود.");
      return;
    }
    await Promise.all([load(), loadStatus()]);
    setWebhookRefreshKey((value) => value + 1);
  }

  async function toggleOnTorob(pageUnique: string, active: boolean) {
    setBusy(true);
    setActionError("");
    const { ok, data: answer } = await api<{ error?: string; message?: string; missing?: string[] }>(
      `/api/growth/torob/shops/${shopId}/pages`,
      { method: "POST", body: JSON.stringify({ pageUniques: [pageUnique], active }) },
    );
    setBusy(false);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "این کار انجام نشد.");
      return;
    }
    if (answer.message) setActionError(answer.message);
    else if (answer.missing && answer.missing.length > 0) {
      setActionError("ترب این صفحه را نشناخت، پس چیزی روی ترب عوض نشد. «تعمیر» صفحه را دوباره معرفی می‌کند.");
    }
    await loadStatus();
  }

  async function refreshStatus() {
    setBusy(true);
    setActionError("");
    const { ok, data: answer } = await api<StatusResponse & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/status`,
      { method: "POST" },
    );
    setBusy(false);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "خواندن وضعیت از ترب ناموفق بود.");
      return;
    }
    setStatus(answer);
  }

  async function write(body: Record<string, unknown>, message: string) {
    setBusy(true);
    setActionError("");
    const { ok, data: answer } = await api<{ error?: string }>(`/api/growth/torob/shops/${shopId}/publication`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? message);
      return;
    }
    await load();
  }

  async function buildPreview() {
    setBusy(true);
    setActionError("");
    const { ok, data: answer } = await api<FeedPreview & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/feed`,
      { method: "POST" },
    );
    setBusy(false);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "ساخت پیش‌نمایش فید ناموفق بود.");
      return;
    }
    setFeed(answer);
  }

  async function refreshAll() {
    setRefreshing(true);
    analytics.refreshPeriod();
    analytics.refreshPriceReports();
    await Promise.all([load(), loadStatus()]);
    setWebhookRefreshKey((value) => value + 1);
    setRefreshing(false);
  }

  const reportsRows = useMemo(
    () => analytics.priceReports?.data?.results ?? [],
    [analytics.priceReports],
  );
  const reportsByProduct = useMemo(() => priceReportsByProduct(reportsRows), [reportsRows]);
  const clicksMap = useMemo(
    () => clicksByProduct(analytics.periodSummary?.rows ?? []),
    [analytics.periodSummary],
  );

  const evidenceByProduct = useMemo(() => {
    const map = new Map<string, ReturnType<typeof productEvidenceFor>>();
    for (const product of data?.products ?? []) {
      map.set(product.id, productEvidenceFor(product, {
        clicksByProduct: clicksMap,
        reportsByProduct,
        torobStatusLabel: (torobStatus) => TOROB_PRODUCT_STATUS_COPY[torobStatus],
      }));
    }
    return map;
  }, [data, clicksMap, reportsByProduct]);

  const evidenceFor = useCallback((productId: string) => {
    const existing = evidenceByProduct.get(productId);
    if (existing) return existing;
    return productEvidenceFor({ id: productId, torobStatus: null }, {
      clicksByProduct: clicksMap,
      reportsByProduct,
    });
  }, [evidenceByProduct, clicksMap, reportsByProduct]);

  const detailProduct = detailProductId
    ? (data?.products.find((product) => product.id === detailProductId) ?? null)
    : null;
  const detailEvidence = detailProductId ? evidenceFor(detailProductId) : null;

  const fallbackPeriod = useMemo(
    () => summarizeTorobPeriod({ period, endDate: latestTorobClickDate(), days: [] }),
    [period],
  );
  const insightReport: TorobInsightReport = useMemo(() => buildTorobInsights({
    shopId,
    period: analytics.periodSummary ?? fallbackPeriod,
    priceReports: analytics.priceReports,
    observation: status?.observation
      ? {
          observedAt: status.observation.observedAt,
          shopStatusLabel: TOROB_SHOP_STATUS_COPY[status.observation.shopStatus].label,
          total: status.observation.summary.total,
          withProblem: status.states.withProblem,
        }
      : null,
    priceReportError: analytics.priceReportsRequestError !== null,
    denied: allDenied,
  }), [
    shopId,
    analytics.periodSummary,
    analytics.priceReports,
    analytics.priceReportsRequestError,
    fallbackPeriod,
    status,
    allDenied,
  ]);

  const insightsLoading = !allDenied && (
    (analytics.periodLoading && !analytics.periodSummary) ||
    (analytics.priceReportsLoading && !analytics.priceReports && !analytics.priceReportsDenied)
  );

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    // RTL tablist: Left moves to the next DOM tab (visually left), Right to the previous one.
    if (event.key === "ArrowLeft") nextIndex = (index + 1) % TOROB_WORKSPACE_TABS.length;
    else if (event.key === "ArrowRight") nextIndex = (index - 1 + TOROB_WORKSPACE_TABS.length) % TOROB_WORKSPACE_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TOROB_WORKSPACE_TABS.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextTab = TOROB_WORKSPACE_TABS[nextIndex].key;
    chooseTab(nextTab);
    requestAnimationFrame(() => {
      document.getElementById(`torob-tab-${nextTab}`)?.focus();
    });
  }

  const observation = status?.observation ?? null;
  const periodSummary = analytics.periodSummary;
  const clicksDisabled = analytics.periodDenied;
  const headerSubtitle = data
    ? `${
        observation?.shopStatus
          ? TOROB_SHOP_STATUS_COPY[observation.shopStatus].label
          : "وضعیت ترب خوانده نشده"
      } · ${
        data.shop.authorizationState === "authorized"
          ? data.shop.enabled
            ? "اتصال مجاز و انتشار روشن"
            : "اتصال مجاز، انتشار خاموش"
          : data.shop.authorizationState === "pending_approval"
            ? "در انتظار تأیید ترب"
            : data.shop.authorizationState === "revoked"
              ? "اتصال لغوشده"
              : "هنوز مجاز نشده"
      }`
    : "";

  if (denied) {
    return (
      <div className={styles.pageStack}>
        <V18Alert tone="danger" title="دسترسی مشاهدهٔ این فروشگاه ترب را ندارید">
          برای دیدن اطلاعات این فروشگاه به مجوز مشاهدهٔ ترب نیاز است. هیچ داده‌ای نمایش داده نمی‌شود.
        </V18Alert>
      </div>
    );
  }

  return (
    <div className={styles.pageStack}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.titleGroup}>
            <Link
              href="/growth/torob"
              className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-lg border border-border text-muted-foreground hover:text-foreground"
              aria-label="بازگشت به وب‌سایت‌های ترب"
            >
              <ArrowRightIcon size={18} aria-hidden="true" />
            </Link>
            <h1>
              کارگاه فروشگاه ترب
              {data ? (
                <>
                  {" "}
                  <span className={styles.domain}>{data.shop.domain}</span>
                </>
              ) : null}
            </h1>
            {data ? (
              <V18Pill tone={data.shop.enabled ? "positive" : data.shop.authorizationState === "revoked" ? "danger" : "neutral"}>
                {data.shop.enabled ? "انتشار روشن" : "انتشار خاموش"}
              </V18Pill>
            ) : null}
          </div>
          <div className={styles.headerActions}>
            <V18Button size="sm" variant="ghost" icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال بازخوانی…" onClick={() => void refreshAll()}>
              بازخوانی همه
            </V18Button>
            <Link
              href="/growth/torob"
              className="inline-flex items-center justify-center min-h-11 px-3 rounded-lg text-sm font-medium border border-border hover:bg-[var(--v18-hover)]"
            >
              وب‌سایت‌های ترب
            </Link>
          </div>
        </div>
        <div className={styles.headerMeta}>
          <span>{headerSubtitle || "در حال خواندن اطلاعات فروشگاه…"}</span>
          {observation ? (
            <span>آخرین گزارش ترب: {toPersianDigits(formatJalali(new Date(observation.observedAt), { withTime: true }))}</span>
          ) : (
            <span>هنوز چیزی از ترب خوانده نشده است</span>
          )}
        </div>
      </header>

      <div className={styles.tabsBar}>
        <div className={styles.tabs} role="tablist" aria-label="بخش‌های کارگاه فروشگاه ترب">
          {TOROB_WORKSPACE_TABS.map((item, index) => (
            <button
              key={item.key}
              id={`torob-tab-${item.key}`}
              type="button"
              role="tab"
              className={styles.tab}
              aria-selected={tab === item.key}
              aria-controls={`torob-panel-${item.key}`}
              tabIndex={tab === item.key ? 0 : -1}
              onClick={() => chooseTab(item.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <Link href="/growth/torob" className={`${styles.tab} ${styles.tabLink}`}>
          وب‌سایت‌ها و اتصال
        </Link>
      </div>

      {actionError ? (
        <V18Alert tone="danger" title="این کار انجام نشد">{actionError}</V18Alert>
      ) : null}
      {loadError ? (
        <V18Alert
          tone="danger"
          title="اطلاعات فروشگاه خوانده نشد"
          action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={() => void refreshAll()}>تلاش دوباره</V18Button>}
        >
          {loadError}
        </V18Alert>
      ) : null}

      {!data && !loadError ? (
        <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال خواندن اطلاعات فروشگاه">
          <div className={styles.skeletonStack} aria-hidden="true">
            <div className={styles.skeletonKpis}>
              {[0, 1, 2, 3].map((index) => <V18Skeleton key={index} style={{ height: 118 }} />)}
            </div>
            <V18Skeleton style={{ height: 260 }} />
          </div>
        </div>
      ) : null}

      {data ? (
        <>
          <section
            id={`torob-panel-${tab}`}
            role="tabpanel"
            aria-labelledby={`torob-tab-${tab}`}
            className={styles.pageStack}
          >
            {tab === "overview" ? (
              <TorobOverviewTab
                shop={data.shop}
                counts={data.counts}
                products={data.products}
                status={status}
                statusError={statusError}
                busy={busy}
                onRefreshStatus={() => void refreshStatus()}
                onRepair={canConfigure ? () => void repair() : undefined}
                onTogglePage={canConfigure ? (pageUnique, active) => void toggleOnTorob(pageUnique, active) : undefined}
                period={period}
                onPeriodChange={setPeriod}
                periodSummary={periodSummary}
                periodLoading={analytics.periodLoading}
                periodDenied={analytics.periodDenied}
                periodRequestError={analytics.periodRequestError}
                onRefreshPeriod={analytics.refreshPeriod}
                onOpenProduct={(productId) => openProduct(productId)}
                onOpenClicks={() => chooseTab("clicks")}
              />
            ) : null}

            {tab === "products" ? (
              <TorobProductsTab
                data={data}
                search={search}
                page={page}
                onSearchChange={setSearch}
                onPageChange={setPage}
                filter={filter}
                onFilterChange={setFilter}
                evidenceFor={evidenceFor}
                canConfigure={canConfigure}
                busy={busy}
                onWrite={(body, message) => void write(body, message)}
                onBuildPreview={() => void buildPreview()}
                feed={feed}
                onOpenProduct={(productId) => openProduct(productId)}
                periodDenied={analytics.periodDenied}
                hasObservation={observation !== null}
                headingRef={productsHeadingRef}
              />
            ) : null}

            {tab === "clicks" ? (
              <TorobClicksTab
                period={period}
                onPeriodChange={setPeriod}
                summary={periodSummary}
                loading={analytics.periodLoading}
                denied={clicksDisabled}
                requestError={analytics.periodRequestError}
                dayProgress={analytics.dayProgress}
                onRefresh={analytics.refreshPeriod}
                onOpenProduct={(productId) => openProduct(productId)}
              />
            ) : null}

            {tab === "capabilities" ? (
              <TorobCapabilitiesTab onReview={openFilteredProducts} />
            ) : null}

            {tab === "insights" ? (
              <TorobInsightsTab
                report={insightReport}
                loading={insightsLoading}
                denied={allDenied}
                onOpenFact={openInsightHref}
                onRefresh={() => {
                  analytics.refreshPeriod();
                  analytics.refreshPriceReports();
                  void loadStatus();
                }}
              />
            ) : null}
          </section>

          {tab === "overview" || tab === "products" ? (
            <WebhookQueuePanel shopId={shopId} canConfigure={canConfigure} refreshKey={webhookRefreshKey} />
          ) : null}

          <TorobProductDetail
            open={detailProductId !== null}
            onClose={() => {
              setDetailProductId(null);
              writeUrl(tab);
            }}
            productId={detailProductId}
            product={detailProduct}
            publication={data}
            evidence={detailEvidence}
            periodSummary={periodSummary}
            periodDenied={analytics.periodDenied}
            periodLoading={analytics.periodLoading}
            priceReports={analytics.priceReports}
            priceReportsDenied={analytics.priceReportsDenied}
            priceReportsLoading={analytics.priceReportsLoading}
            priceReportsError={analytics.priceReportsRequestError}
            returnFocusRef={productsHeadingRef}
          />
        </>
      ) : null}
    </div>
  );
}
