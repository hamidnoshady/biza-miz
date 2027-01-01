"use client";

/**
 * Growth → «وب‌سایت‌های ترب» (issues #894, #1755).
 *
 * The screen lists the websites Website Management already runs and says, one
 * card each, whether Torob can publish from it. It stays a channel inside the
 * app: no "add your site" field, only websites the platform already knows.
 *
 * Wave 5 (#1755) moves this screen onto the shared V18 skin: a command header
 * with search and an at-a-glance summary, compact site cards, and a left-side
 * connection detail sheet that holds every existing action (connect, authorize,
 * token, enable/disable, feed preview, revoke, repair link). Search changes the
 * results but not the aggregate summary, and on a phone an active search takes
 * the summary out of the flow so the matching sites come first.
 *
 * What it may honestly say: «متصل» means Torob authorized the shop, never that a
 * product is listed. Listing comes only from Torob's own observation, shown
 * beside the connection facts and never inferred from them.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  PowerIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  V18Alert,
  V18Button,
  V18Panel,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { api, errorMessageOrRaw, inputClass } from "@/app/dashboard/ui";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { cmsSectionHref, wpSectionHref } from "@/app/(app)/websites/website-routes";
import type { TorobWebsiteKind, TorobWebsiteRow, TorobWebsiteState } from "@/lib/torob/eligibility";
import type { TorobShopView } from "@/app/api/growth/torob/shops/route";
import type { TorobV3Response } from "@/lib/torob/contract";
import type { TorobFeedSkipReason } from "@/lib/torob/feed";
import { TOROB_FEED_SKIP_COPY } from "@/lib/torob/feed";
import { TOROB_PARTNER_FAILURE_COPY } from "@/lib/torob/shop-generator";
import {
  TOROB_OBSERVATION_ERROR_COPY,
  TOROB_SHOP_STATUS_COPY,
  type TorobObservationBrief,
} from "@/lib/torob/observed-state";
import { formatPersianNumber, normalizeDomainQuery } from "@/lib/torob/workspace";
import styles from "./torob-workspace.module.css";

type TorobRow = Omit<TorobWebsiteRow, "shop"> & { shop: TorobShopView | null };

interface ShopsResponse {
  websites: TorobRow[];
  observations?: TorobObservationBrief[];
  capabilities: { authorization: boolean; feed: boolean; listing: boolean; attribution: boolean };
}

const STATE_COPY: Record<
  TorobWebsiteState,
  { label: string; tone: "positive" | "warn" | "neutral" | "danger"; help: string }
> = {
  eligible: {
    label: "آمادهٔ اتصال",
    tone: "positive",
    help: "این وب‌سایت فعال است و کاتالوگش آماده؛ می‌توانید آن را به ترب وصل کنید.",
  },
  needs_attention: {
    label: "نیاز به رسیدگی",
    tone: "danger",
    help: "پیش از اتصال به ترب باید این وب‌سایت درست شود؛ دلیلش پایین نوشته شده است.",
  },
  connected: {
    label: "متصل و مجاز",
    tone: "positive",
    help: "اجازهٔ انتشار برای این وب‌سایت صادر شده است.",
  },
  pending_approval: {
    label: "در انتظار تأیید ترب",
    tone: "warn",
    help: "درخواست به ترب فرستاده شده و منتظر تأیید آن است؛ تا تأیید نشود چیزی منتشر نمی‌شود.",
  },
  inactive: {
    label: "اتصال غیرفعال",
    tone: "neutral",
    help: "اتصال این وب‌سایت فعال نیست؛ تا وصل نشود ترب چیزی از آن نمی‌گیرد.",
  },
  disconnected: {
    label: "قطع‌شده",
    tone: "neutral",
    help: "اجازهٔ انتشار لغو شده است. ثبت‌نام فروشگاه در ترب حذف نشده و می‌توانید دوباره وصل کنید.",
  },
};

const REASON_COPY: Record<string, string> = {
  product_sync_disabled: "همگام‌سازی محصولات این اتصال خاموش است.",
  catalogue_unavailable: "کاتالوگ محصولات این وب‌سایت در دسترس نیست.",
  connection_inactive: "اتصال وب‌سایت فعال نیست.",
  revoked_by_merchant: "اجازهٔ انتشار پیش‌تر لغو شده است.",
  domain_already_enrolled: "این دامنه پیش‌تر به یک فروشگاه ترب دیگر وصل شده است.",
  token_expired: "اعتبارنامهٔ ترب منقضی شده است.",
};

const FIX_HREF: Record<TorobWebsiteKind, string> = {
  woocommerce: wpSectionHref("overview"),
  eshobe_cms: cmsSectionHref("overview"),
};

type Shop = TorobShopView;

interface FeedPreview {
  status: "built" | "blocked";
  builtAt: string;
  blocked: { reason: string; message: string } | null;
  summary: {
    total: number;
    pageCount: number;
    inStock: number;
    outOfStock: number;
    skippedTotal: number;
    skippedByReason: { reason: TorobFeedSkipReason; count: number; copy: string }[];
  } | null;
  page: TorobV3Response | null;
  skipped: { productId: string; variantId: string | null; name: string; url: string | null; reason: TorobFeedSkipReason }[];
  capabilities?: { feed: boolean; sent: boolean; listing: boolean };
}

const AUTHORIZATION_OUTCOME_COPY: Readonly<Record<string, string>> = {
  connected: "اتصال این فروشگاه به ترب تأیید شد. برای انتشار، کلید انتشار را روشن کنید.",
  denied: "شما درخواست اتصال را در ترب رد کردید؛ هر زمان خواستید می‌توانید دوباره بفرستید.",
  expired: "مهلت ۱۵ دقیقه‌ای تأیید در ترب تمام شد؛ درخواست تازه بفرستید.",
  ...TOROB_PARTNER_FAILURE_COPY,
};

function partnerFailureCopy(value: string | undefined): string | null {
  if (!value) return null;
  return AUTHORIZATION_OUTCOME_COPY[value] ?? null;
}

function authorizationFailureCopy(value: string | null): string | null {
  return value ? (AUTHORIZATION_OUTCOME_COPY[value] ?? null) : null;
}

function StateBadge({ state }: { state: TorobWebsiteState }) {
  const copy = STATE_COPY[state];
  return (
    <span className="inline-flex items-center gap-1">
      {state === "connected" ? <CheckCircle2Icon className="h-3.5 w-3.5 text-primary" aria-hidden /> : null}
      {state === "needs_attention" ? <AlertTriangleIcon className="h-3.5 w-3.5 text-destructive" aria-hidden /> : null}
      <V18Pill tone={copy.tone}>{copy.label}</V18Pill>
    </span>
  );
}

export function TorobSection({ canManage, canConfigure }: { canManage: boolean; canConfigure: boolean }) {
  const [data, setData] = useState<ShopsResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [actionError, setActionError] = useState("");
  const [feedFor, setFeedFor] = useState<string | null>(null);
  const [feed, setFeed] = useState<FeedPreview | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const load = useCallback(async () => {
    const { ok, data: body, status } = await api<Partial<ShopsResponse> & { error?: string }>(
      "/api/growth/torob/shops",
    );
    if (!ok || !body.websites) {
      setLoadError(errorMessageOrRaw(body.error) ?? `دریافت وضعیت ترب ناموفق بود (${status}).`);
      return;
    }
    setData(body as ShopsResponse);
    setLoadError("");
  }, []);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("torob");
    if (value) {
      setOutcome(value);
      const url = new URL(window.location.href);
      url.searchParams.delete("torob");
      window.history.replaceState(null, "", url.toString());
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function act(key: string, body: Record<string, unknown>, field: string) {
    setBusy(`${key}:${field}`);
    setActionError("");
    const { ok, data: answer } = await api<{ error?: string }>("/api/growth/torob/shops", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setBusy(null);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "این کار انجام نشد.");
      return;
    }
    setTokenFor(null);
    setToken("");
    await load();
  }

  async function authorize(key: string, shopId: string) {
    setBusy(`${key}:authorize`);
    setActionError("");
    const { ok, data: answer } = await api<{ approveUrl?: string | null; error?: string }>(
      "/api/growth/torob/shops",
      { method: "POST", body: JSON.stringify({ action: "authorize", shopId }) },
    );
    if (!ok) {
      setBusy(null);
      setActionError(partnerFailureCopy(answer.error) ?? "درخواست اتصال به ترب فرستاده نشد.");
      return;
    }
    if (answer.approveUrl) {
      window.location.assign(answer.approveUrl);
      return;
    }
    setBusy(null);
    await load();
  }

  async function buildFeed(key: string, shopId: string) {
    setBusy(`${key}:feed`);
    setActionError("");
    setFeed(null);
    const { ok, data: answer } = await api<FeedPreview & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/feed`,
      { method: "POST" },
    );
    setBusy(null);
    if (!ok) {
      setActionError(errorMessageOrRaw(answer.error) ?? "ساخت فید ناموفق بود.");
      return;
    }
    setFeedFor(key);
    setFeed(answer);
  }

  const observations = useMemo(
    () => new Map((data?.observations ?? []).map((brief) => [brief.shopId, brief])),
    [data],
  );
  const websites = useMemo(() => data?.websites ?? [], [data]);
  const query = normalizeDomainQuery(search);
  const visible = query
    ? websites.filter((row) => normalizeDomainQuery(row.domain).includes(query))
    : websites;
  const summary = useMemo(() => {
    const counts = { connected: 0, pending: 0, ready: 0, attention: 0 };
    for (const row of websites) {
      if (row.state === "connected") counts.connected += 1;
      else if (row.state === "pending_approval") counts.pending += 1;
      else if (row.state === "eligible") counts.ready += 1;
      else if (row.state === "needs_attention") counts.attention += 1;
    }
    return counts;
  }, [websites]);

  const detailRow = detailKey ? websites.find((row) => `${row.kind}:${row.connectionId}` === detailKey) ?? null : null;
  const working = (key: string, field: string) => busy === `${key}:${field}`;
  const searching = query.length > 0;

  return (
    <div className={`v18-surface-root ${styles.pageStack}`}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.titleGroup}>
            <h1>وب‌سایت‌های ترب</h1>
            <V18Pill tone="neutral">{toPersianDigits(websites.length)} وب‌سایت</V18Pill>
          </div>
          <div className={styles.headerActions}>
            <V18Button size="sm" variant="ghost" icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال بازخوانی…" onClick={() => void refresh()}>
              بازخوانی
            </V18Button>
          </div>
        </div>
        <div className={styles.headerMeta}>
          <span>
            هر وب‌سایتی که در بیزامیز مدیریت می‌کنید، یک فروشگاه مستقل و جدا در ترب دارد.
          </span>
          <span>
            «متصل» یعنی ترب اجازهٔ انتشار داده است — نه اینکه محصولی در ترب دیده می‌شود.
          </span>
        </div>
      </header>

      <div className={searching ? "contents" : styles.summaryWrap}>
        <div className={styles.searchRow}>
          <div className={styles.searchBox}>
            <label className={styles.visuallyHidden} htmlFor="torob-site-search">
              جست‌وجوی دامنهٔ وب‌سایت
            </label>
            <input
              id="torob-site-search"
              className={styles.searchInput}
              placeholder="جست‌وجوی دامنه"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
            />
            {search ? (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="پاک کردن جست‌وجو"
                onClick={() => setSearch("")}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            ) : (
              <span className={`${styles.searchClear} pointer-events-none`} aria-hidden="true">
                <SearchIcon size={16} />
              </span>
            )}
          </div>
          <span className={styles.resultCount} aria-live="polite">
            {searching
              ? `${formatPersianNumber(visible.length)} از ${formatPersianNumber(websites.length)} وب‌سایت`
              : `${formatPersianNumber(websites.length)} وب‌سایت`}
          </span>
        </div>

        {!data ? null : (
          <div className={searching ? `${styles.kpiGrid} ${styles.summaryDuringSearch}` : styles.kpiGrid} aria-label="خلاصهٔ وب‌سایت‌ها">
            <SummaryTile label="متصل و مجاز" value={summary.connected} hint="اجازهٔ انتشار صادر شده؛ نمایش را ترب تأیید می‌کند" />
            <SummaryTile label="در انتظار تأیید" value={summary.pending} hint="درخواست به ترب فرستاده شده است" />
            <SummaryTile label="آمادهٔ اتصال" value={summary.ready} hint="وب‌سایت فعال است و می‌توانید وصل کنید" />
            <SummaryTile label="نیاز به رسیدگی" value={summary.attention} hint="پیش از اتصال باید در بخش وب‌سایت درست شود" />
          </div>
        )}
      </div>

      {outcome ? <AuthorizationOutcome outcome={outcome} /> : null}

      {loadError ? (
        <V18Alert
          tone="danger"
          title="وضعیت وب‌سایت‌های ترب خوانده نشد"
          action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={() => void refresh()}>تلاش دوباره</V18Button>}
        >
          {loadError}
        </V18Alert>
      ) : null}

      {actionError ? (
        <V18Alert tone="danger" title="این کار انجام نشد">{actionError}</V18Alert>
      ) : null}

      {!data && !loadError ? (
        <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال خواندن وب‌سایت‌های ترب">
          <div className={styles.skeletonStack} aria-hidden="true">
            <div className={styles.skeletonKpis}>
              {[0, 1, 2, 3].map((index) => <V18Skeleton key={index} style={{ height: 96 }} />)}
            </div>
            <div className={styles.siteGrid}>
              {[0, 1].map((index) => <V18Skeleton key={index} style={{ height: 180 }} />)}
            </div>
          </div>
        </div>
      ) : null}

      {data && websites.length === 0 ? (
        <V18Panel title="وب‌سایتی برای اتصال نیست">
          <p className="text-sm text-muted-foreground leading-7">
            ترب فقط از وب‌سایت‌هایی منتشر می‌کند که در بیزامیز ساخته و به‌طور فعال متصل شده باشند. برای
            شروع، یک فروشگاه ووکامرس یا یک سایت را در بخش وب‌سایت وصل کنید.
          </p>
          <div className="mt-3 text-sm">
            <Link className="font-medium text-primary hover:underline" href="/websites/overview">
              رفتن به مدیریت وب‌سایت
            </Link>
          </div>
        </V18Panel>
      ) : null}

      {data && websites.length > 0 && visible.length === 0 ? (
        <div className={styles.emptyBox}>
          <strong>وب‌سایتی با این دامنه پیدا نشد</strong>
          جست‌وجو با هیچ‌یک از {toPersianDigits(websites.length)} وب‌سایت این کسب‌وکار نخواند. این نتیجه با
          نداشتنِ وب‌سایت فرق دارد.
          <div className="mt-3">
            <V18Button size="sm" variant="soft" onClick={() => setSearch("")}>پاک کردن جست‌وجو</V18Button>
          </div>
        </div>
      ) : null}

      <h2 ref={detailHeadingRef} tabIndex={-1} className={styles.visuallyHidden}>فهرست وب‌سایت‌های ترب</h2>
      {data && visible.length > 0 ? (
        <div className={styles.siteGrid}>
          {visible.map((row) => {
            const key = `${row.kind}:${row.connectionId}`;
            const copy = STATE_COPY[row.state];
            const shop = row.shop;
            const brief = shop ? (observations.get(shop.id) ?? null) : null;
            return (
              <article key={key} className={styles.siteCard}>
                <div className={styles.siteTitleRow}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        <span className={styles.domain}>{row.domain}</span>
                      </h3>
                      <StateBadge state={row.state} />
                      <span className="text-xs text-muted-foreground">
                        {row.kind === "woocommerce" ? "ووکامرس" : "سایت"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground leading-6">{copy.help}</p>
                  </div>
                </div>

                {row.reason ? (
                  <p className={styles.warnText}>{REASON_COPY[row.reason] ?? row.reason}</p>
                ) : null}
                {shop ? <ShopLine shop={shop} /> : null}
                {brief ? <TorobStatusLine brief={brief} /> : null}

                <div className={styles.siteActions}>
                  {shop ? (
                    <Link
                      href={`/growth/torob/${shop.id}`}
                      className="v18-btn is-primary min-h-11"
                    >
                      کارگاه فروشگاه
                    </Link>
                  ) : null}
                  <V18Button size="sm" onClick={() => setDetailKey(key)}>
                    جزئیات اتصال
                  </V18Button>
                  {canManage && (row.state === "eligible" || row.state === "disconnected") ? (
                    <V18Button
                      size="sm"
                      variant="soft"
                      disabled={busy !== null}
                      busy={working(key, "connect")}
                      busyLabel="در حال اتصال…"
                      onClick={() =>
                        void act(key, { action: "connect", kind: row.kind, connectionId: row.connectionId }, "connect")
                      }
                    >
                      {row.state === "disconnected" ? "اتصال دوباره" : "اتصال به ترب"}
                    </V18Button>
                  ) : null}
                  {row.state === "needs_attention" || row.state === "inactive" ? (
                    <Link
                      className="inline-flex items-center gap-1 min-h-11 px-2 text-xs font-medium text-primary hover:underline"
                      href={FIX_HREF[row.kind]}
                    >
                      رسیدگی در بخش وب‌سایت
                      <ExternalLinkIcon className="h-3 w-3" aria-hidden />
                    </Link>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {data && data.capabilities.feed ? null : (
        <p className="text-xs text-muted-foreground">
          گزارش فید و ایندکس محصولات در ترب در نسخهٔ بعدی این بخش اضافه می‌شود.
        </p>
      )}

      <V18SlideOver
        open={detailRow !== null}
        onClose={() => setDetailKey(null)}
        width="md"
        eyebrow="جزئیات اتصال"
        title={detailRow ? detailRow.domain : ""}
        description={
          detailRow
            ? `${STATE_COPY[detailRow.state].label} · ${detailRow.kind === "woocommerce" ? "ووکامرس" : "سایت"}`
            : undefined
        }
        returnFocusRef={detailHeadingRef}
        initialFocus="body"
      >
        {detailRow ? (
          <ConnectionDetail
            row={detailRow}
            brief={detailRow.shop ? (observations.get(detailRow.shop.id) ?? null) : null}
            canManage={canManage}
            canConfigure={canConfigure}
            busy={busy}
            working={working}
            tokenFor={tokenFor}
            token={token}
            setToken={setToken}
            setTokenFor={setTokenFor}
            feed={feedFor === `${detailRow.kind}:${detailRow.connectionId}` ? feed : null}
            onConnect={(key) =>
              void act(key, { action: "connect", kind: detailRow.kind, connectionId: detailRow.connectionId }, "connect")
            }
            onAuthorize={(key, shopId) => void authorize(key, shopId)}
            onSwitch={(key, shop) =>
              void act(key, { action: shop.enabled ? "disable" : "enable", shopId: shop.id }, "switch")
            }
            onFeed={(key, shopId) => void buildFeed(key, shopId)}
            onRevoke={(key, shopId) => void act(key, { action: "revoke", shopId }, "revoke")}
            onToken={(key, shopId) => void act(key, { action: "token", shopId, token }, "token")}
          />
        ) : null}
      </V18SlideOver>
    </div>
  );
}

function SummaryTile({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="v18-kpi">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-2xl font-bold text-foreground ${styles.numeric}`}>{toPersianDigits(value)}</p>
      <p className="text-xs text-muted-foreground leading-6">{hint}</p>
    </div>
  );
}

function ConnectionDetail({
  row,
  brief,
  canManage,
  canConfigure,
  busy,
  working,
  tokenFor,
  token,
  setToken,
  setTokenFor,
  feed,
  onConnect,
  onAuthorize,
  onSwitch,
  onFeed,
  onRevoke,
  onToken,
}: {
  row: TorobRow;
  brief: TorobObservationBrief | null;
  canManage: boolean;
  canConfigure: boolean;
  busy: string | null;
  working: (key: string, field: string) => boolean;
  tokenFor: string | null;
  token: string;
  setToken: (value: string) => void;
  setTokenFor: (value: string | null) => void;
  feed: FeedPreview | null;
  onConnect: (key: string) => void;
  onAuthorize: (key: string, shopId: string) => void;
  onSwitch: (key: string, shop: Shop) => void;
  onFeed: (key: string, shopId: string) => void;
  onRevoke: (key: string, shopId: string) => void;
  onToken: (key: string, shopId: string) => void;
}) {
  const key = `${row.kind}:${row.connectionId}`;
  const copy = STATE_COPY[row.state];
  const shop = row.shop;
  const fixable = row.state === "needs_attention" || row.state === "inactive";
  const canConnect = canManage && (row.state === "eligible" || row.state === "disconnected");

  return (
    <div className={styles.drawerStack}>
      <section className={styles.drawerSection} aria-label="وضعیت اتصال">
        <h4>وضعیت اتصال</h4>
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge state={row.state} />
          <span className="text-xs text-muted-foreground">
            {row.kind === "woocommerce" ? "ووکامرس" : "سایت"}
          </span>
        </div>
        <p className="mt-2">{copy.help}</p>
        {row.reason ? (
          <V18Alert tone="warn" title="دلیل نیاز به رسیدگی">
            {REASON_COPY[row.reason] ?? row.reason}
          </V18Alert>
        ) : null}
        {fixable ? (
          <p className="mt-2">
            <Link className="inline-flex items-center gap-1 font-medium text-primary hover:underline" href={FIX_HREF[row.kind]}>
              رسیدگی در بخش وب‌سایت
              <ExternalLinkIcon className="h-3 w-3" aria-hidden />
            </Link>
          </p>
        ) : null}
      </section>

      {shop ? (
        <section className={styles.drawerSection} aria-label="مشخصات فروشگاه">
          <h4>فروشگاه در بیزامیز</h4>
          <ShopLine shop={shop} />
          {brief ? <TorobStatusLine brief={brief} /> : (
            <p className="mt-1 text-xs text-muted-foreground">هنوز از ترب خوانده نشده است.</p>
          )}
          {shop.authorizationState === "authorized" ? (
            <ProductApiLine domain={row.domain} shopId={shop.id} enabled={shop.enabled} />
          ) : null}
        </section>
      ) : null}

      <section className={styles.drawerSection} aria-label="کارهای اتصال">
        <h4>کارهای اتصال</h4>
        <div className={styles.siteActions}>
          {canConnect ? (
            <V18Button
              disabled={busy !== null}
              busy={working(key, "connect")}
              busyLabel="در حال اتصال…"
              onClick={() => onConnect(key)}
            >
              {row.state === "disconnected" ? "اتصال دوباره" : "اتصال به ترب"}
            </V18Button>
          ) : null}

          {canManage && shop && shop.authMode === "partner" && shop.authorizationState === "pending_approval" && shop.approveUrl ? (
            <V18Button disabled={busy !== null} onClick={() => window.location.assign(shop.approveUrl!)}>
              ادامهٔ تأیید در ترب
              <ExternalLinkIcon className="h-4 w-4" aria-hidden />
            </V18Button>
          ) : null}

          {canManage && shop && shop.authMode === "partner" && (shop.authorizationState === "not_authorized" || shop.authorizationState === "revoked") ? (
            <V18Button disabled={busy !== null} busy={working(key, "authorize")} busyLabel="در حال ارسال درخواست…" onClick={() => onAuthorize(key, shop.id)}>
              درخواست اتصال به ترب
            </V18Button>
          ) : null}

          {canConfigure && shop && shop.authorizationState !== "revoked" ? (
            <V18Button
              variant="soft"
              disabled={busy !== null}
              onClick={() => {
                setTokenFor(tokenFor === key ? null : key);
                setToken("");
              }}
            >
              ثبت توکن ترب
            </V18Button>
          ) : null}

          {canManage && shop && shop.authorizationState === "authorized" ? (
            <V18Button
              variant="soft"
              disabled={busy !== null}
              onClick={() => onSwitch(key, shop)}
            >
              <PowerIcon className="h-4 w-4" aria-hidden />
              {shop.enabled ? "خاموش کردن انتشار" : "روشن کردن انتشار"}
            </V18Button>
          ) : null}

          {shop && shop.authorizationState === "authorized" ? (
            <V18Button
              variant="soft"
              disabled={busy !== null}
              busy={working(key, "feed")}
              busyLabel="در حال ساخت…"
              onClick={() => onFeed(key, shop.id)}
            >
              پیش‌نمایش فید
            </V18Button>
          ) : null}

          {shop ? (
            <Link
              className="v18-btn min-h-11"
              href={`/growth/torob/${shop.id}`}
            >
              مدیریت انتشار
            </Link>
          ) : null}

          {canManage && shop && shop.authorizationState === "authorized" ? (
            <V18Button
              variant="danger"
              disabled={busy !== null}
              busy={working(key, "revoke")}
              busyLabel="در حال قطع…"
              onClick={() => onRevoke(key, shop.id)}
            >
              قطع اتصال
            </V18Button>
          ) : null}
        </div>
        {!canManage && !canConfigure ? (
          <p className="mt-2 text-xs text-muted-foreground">
            دسترسی شما فقط خواندنی است؛ برای اتصال یا تغییر تنظیمات به مجوز مدیریت یا تنظیم ترب نیاز است.
          </p>
        ) : null}
      </section>

      {canConfigure && tokenFor === key && shop ? (
        <section className={styles.drawerSection} aria-label="ثبت توکن ترب">
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              onToken(key, shop.id);
            }}
          >
            <label className="block text-sm font-medium text-foreground" htmlFor={`torob-token-${key}`}>
              توکن فروشگاهی ترب
            </label>
            <p className="text-xs text-muted-foreground">
              اگر فروشگاه شما در ترب تأیید شده است، توکن خود را از پنل ترب بردارید. توکن رمزگذاری
              می‌شود و دیگر نمایش داده نمی‌شود.
            </p>
            <input
              id={`torob-token-${key}`}
              className={inputClass}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
            />
            <div className="flex flex-wrap gap-2">
              <V18Button type="submit" disabled={busy !== null || token.trim().length === 0} busy={working(key, "token")}>
                ثبت توکن
              </V18Button>
              <V18Button type="button" variant="soft" onClick={() => setTokenFor(null)}>
                انصراف
              </V18Button>
            </div>
          </form>
        </section>
      ) : null}

      {feed ? <FeedPreviewPanel feed={feed} /> : null}
    </div>
  );
}

function FeedPreviewPanel({ feed }: { feed: FeedPreview }) {
  if (feed.status === "blocked") {
    return (
      <section className={styles.drawerSection} aria-label="پیش‌نمایش فید">
        <h4>فید ساخته نشد</h4>
        <p>{feed.blocked?.message ?? "دلیل نامشخص"}</p>
      </section>
    );
  }

  const summary = feed.summary;
  if (!summary) return null;

  return (
    <section className={styles.drawerSection} aria-label="پیش‌نمایش فید">
      <h4>پیش‌نمایش فید</h4>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="font-medium text-foreground">آمادهٔ ارسال: {toPersianDigits(summary.total)} صفحه</span>
        <span className="text-muted-foreground">
          موجود {toPersianDigits(summary.inStock)} · ناموجود {toPersianDigits(summary.outOfStock)}
        </span>
        <span className="text-muted-foreground">
          {toPersianDigits(summary.pageCount)} صفحهٔ فید (هر صفحه ۱۰۰ محصول)
        </span>
        <span className="text-muted-foreground">
          ساخته‌شده {toPersianDigits(formatJalali(new Date(feed.builtAt)))}
        </span>
      </div>
      <p className="mt-2">
        این فهرست چیزی است که برای ترب آماده می‌شود؛ ارسال آن مرحلهٔ بعد است و دیده‌شدن در ترب را
        فقط خود ترب تأیید می‌کند.
      </p>
      {summary.skippedTotal > 0 ? (
        <div className="mt-2 space-y-1">
          <p className="text-xs font-medium text-foreground">
            {toPersianDigits(summary.skippedTotal)} محصول منتشر نمی‌شود:
          </p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {summary.skippedByReason.map((entry) => (
              <li key={entry.reason}>{entry.copy} ({toPersianDigits(entry.count)})</li>
            ))}
          </ul>
          {feed.skipped.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {feed.skipped.slice(0, 5).map((entry) => (
                <li key={`${entry.productId}:${entry.variantId ?? ""}`}>
                  {entry.name} — {TOROB_FEED_SKIP_COPY[entry.reason]}
                </li>
              ))}
              {feed.skipped.length > 5 ? <li>و {toPersianDigits(feed.skipped.length - 5)} مورد دیگر…</li> : null}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ProductApiLine({ domain, shopId, enabled }: { domain: string; shopId: string; enabled: boolean }) {
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      نشانی دریافت محصول برای ترب:{" "}
      <span dir="ltr" className="break-all text-foreground">
        {`https://${domain}/api/v1/torob/products/${shopId}`}
      </span>
      {enabled ? null : <span> (با انتشار خاموش، این نشانی پاسخ نمی‌دهد.)</span>}
    </p>
  );
}

function ShopLine({ shop }: { shop: Shop }) {
  const parts = [
    shop.authMode === "manual_token"
      ? `اعتبارنامهٔ دستی${shop.tokenHint ? ` (پایان: ${shop.tokenHint})` : ""}`
      : "تأییدشده از سوی ترب",
    shop.publicationRule === "all" ? "همهٔ محصولات" : "محصولات انتخابی",
    shop.enabled ? "انتشار روشن" : "انتشار خاموش",
  ];
  if (shop.lastCheckedAt) {
    parts.push(`آخرین بررسی: ${toPersianDigits(formatJalali(new Date(shop.lastCheckedAt)))}`);
  }
  const error = authorizationFailureCopy(shop.authorizationError);
  return (
    <>
      <p className="mt-1 text-xs text-muted-foreground">{parts.join(" · ")}</p>
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
    </>
  );
}

function TorobStatusLine({ brief }: { brief: TorobObservationBrief }) {
  if (!brief.shopStatus) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        از ترب خوانده نشده است؛ در کارگاه همین فروشگاه «خواندن از ترب» را بزنید.
      </p>
    );
  }

  const copy = TOROB_SHOP_STATUS_COPY[brief.shopStatus];
  const parts = [
    `${toPersianDigits(brief.pages)} محصول در ترب`,
    brief.withProblem > 0 ? `${toPersianDigits(brief.withProblem)} با ایراد` : "بدون ایراد",
  ];
  if (brief.observedAt) parts.push(`آخرین خواندن: ${toPersianDigits(formatJalali(new Date(brief.observedAt)))}`);

  return (
    <div className="mt-1 space-y-0.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <V18Pill tone={copy.tone}>{copy.label}</V18Pill>
        <span>{parts.join(" · ")}</span>
      </div>
      {brief.error ? (
        <p className="text-xs text-destructive">
          آخرین تلاش ناموفق بود: {TOROB_OBSERVATION_ERROR_COPY[brief.error]}
        </p>
      ) : null}
    </div>
  );
}

function AuthorizationOutcome({ outcome }: { outcome: string }) {
  const copy = partnerFailureCopy(outcome);
  if (!copy) return null;
  return (
    <V18Alert tone={outcome === "connected" ? "info" : "danger"} title={outcome === "connected" ? "اتصال ترب" : "تأیید اتصال کامل نشد"}>
      {copy}
    </V18Alert>
  );
}
