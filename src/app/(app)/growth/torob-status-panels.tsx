"use client";

/**
 * Torob's own status and the webhook queue, lifted out of the old per-shop
 * screen so the workspace can place them under Overview and Products without
 * changing a single server contract or claim.
 */

import { useCallback, useEffect, useState } from "react";
import { api, errorMessageOrRaw } from "@/app/dashboard/ui";
import { SectionCardSkeleton } from "@/app/dashboard/page-chrome";
import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import {
  TOROB_LISTING_STAGE_COPY,
  TOROB_OBSERVATION_ERROR_COPY,
  TOROB_PRODUCT_STATUS_COPY,
  TOROB_SHOP_STATUS_COPY,
  summaryGroups,
  summaryUnaccounted,
  torobStatusTone,
  type TorobProductStatus,
  type TorobShopStatusView,
} from "@/lib/torob/observed-state";
import { TOROB_WEBHOOK_ERROR_COPY, type TorobWebhookError } from "@/lib/torob/webhook";

export type TorobProblemRow = {
  pageUnique: string;
  productId: string | null;
  mainStatus: TorobProductStatus;
  errorTitle: string | null;
  torobUpdatedAt: string | null;
};

export type StatusResponse = TorobShopStatusView & {
  problems: TorobProblemRow[];
  failure?: { code: string; message: string } | null;
};

const TONE_MAP = {
  positive: "positive",
  neutral: "neutral",
  danger: "danger",
  warn: "warn",
} as const;

export function TorobStatusPanel({
  view,
  busy,
  onRefresh,
  onRepair,
  onTogglePage,
}: {
  view: StatusResponse;
  busy: boolean;
  onRefresh: () => void;
  onRepair?: () => void;
  onTogglePage?: (pageUnique: string, active: boolean) => void;
}) {
  const { observation, states, latestRun, problems, failure } = view;

  if (!observation) {
    return (
      <V18Panel
        title="وضعیت در ترب"
        description="آنچه ترب دربارهٔ این فروشگاه می‌گوید — نه آنچه ما برایش فرستاده‌ایم."
        actions={
          <V18Button size="sm" disabled={busy} onClick={onRefresh}>
            خواندن از ترب
          </V18Button>
        }
      >
        {latestRun?.outcome === "failed" ? (
          <V18Alert tone="danger" title="خواندن از ترب ناموفق بود">
            {latestRun.error ? TOROB_OBSERVATION_ERROR_COPY[latestRun.error] : "خواندن از ترب ناموفق بود."}
          </V18Alert>
        ) : (
          <p className="text-sm text-muted-foreground">
            هنوز چیزی از ترب خوانده نشده است؛ با «خواندن از ترب» وضعیت این فروشگاه و محصولاتش را از خود ترب
            می‌پرسیم.
          </p>
        )}
      </V18Panel>
    );
  }

  const copy = TOROB_SHOP_STATUS_COPY[observation.shopStatus];
  const groups = summaryGroups(observation.summary);
  const unaccounted = summaryUnaccounted(observation.summary);
  const errorRows = problems.filter((row) => row.errorTitle).slice(0, 5);

  return (
    <V18Panel
      title="وضعیت در ترب"
      description="آنچه ترب دربارهٔ این فروشگاه می‌گوید — نه آنچه ما برایش فرستاده‌ایم."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <V18Button size="sm" disabled={busy} onClick={onRefresh}>
            خواندن دوباره از ترب
          </V18Button>
          {onRepair ? (
            <V18Button size="sm" disabled={busy} onClick={onRepair}>
              تعمیر
            </V18Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <V18Pill tone={TONE_MAP[copy.tone]}>{copy.label}</V18Pill>
          <span className="text-muted-foreground">{copy.summary}</span>
        </div>

        {failure ? (
          <V18Alert tone="danger" title="خواندن تازه از ترب کامل نشد">
            {failure.message} — آخرین آمار موفق ترب ({toPersianDigits(formatJalali(new Date(observation.observedAt), { withTime: true }))}) همچنان
            نمایش داده می‌شود.
          </V18Alert>
        ) : null}
        {!failure && latestRun?.outcome === "failed" && latestRun.error ? (
          <V18Alert tone="warn" title="آخرین تلاش برای خواندن از ترب ناموفق بود">
            {TOROB_OBSERVATION_ERROR_COPY[latestRun.error]}؛ اعداد زیر از آخرین آمار موفق ترب است.
          </V18Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium text-foreground">
            {toPersianDigits(observation.summary.total)} محصول در ترب
          </span>
          {groups.map((group) => (
            <span key={group.key} className="text-muted-foreground">
              {group.label} {toPersianDigits(group.value)}
            </span>
          ))}
        </div>

        {unaccounted !== 0 ? (
          <p className="text-xs text-muted-foreground">
            {toPersianDigits(Math.abs(unaccounted))} محصول در این گروه‌ها جا نگرفته است؛ ترب اعدادی فرستاده که با
            جمعشان نمی‌خواند و این صفحه آن‌ها را جای دیگری نمی‌گذارد.
          </p>
        ) : null}

        {observation.summary.notAccessibleErrors.length > 0 ? (
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">دلیل در دسترس نبودن صفحات</p>
            {observation.summary.notAccessibleErrors.slice(0, 3).map((entry) => (
              <p key={entry.errorTitle}>
                {entry.errorTitle} — {toPersianDigits(entry.count)} محصول
              </p>
            ))}
          </div>
        ) : null}

        {errorRows.length > 0 ? (
          <div className="space-y-1 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">آخرین خطای خواندن ترب</p>
            {errorRows.map((row) => {
              const activate = row.mainStatus === "page_not_active";
              return (
                <div key={row.pageUnique} className="flex flex-wrap items-center gap-2">
                  <span>
                    {row.errorTitle} — {TOROB_PRODUCT_STATUS_COPY[row.mainStatus]}
                  </span>
                  {onTogglePage ? (
                    <V18Button size="sm" disabled={busy} onClick={() => onTogglePage(row.pageUnique, activate)}>
                      {activate ? "روشن کردن در ترب" : "خاموش کردن در ترب"}
                    </V18Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
          <p>
            {observation.summary.calculatedAt
              ? `این آمار را ترب در ${toPersianDigits(formatJalali(new Date(observation.summary.calculatedAt), { withTime: true }))} محاسبه کرده است.`
              : "ترب هنوز این آمار را محاسبه نکرده است؛ عددهای صفر یعنی «محاسبه نشده»، نه «بدون محصول»."}
          </p>
          <p>
            اعداد ترب زنده نیستند: ترب آن‌ها را دست‌کم هر دو روز یک بار و دلیل خطاها را روزی یک بار بازمحاسبه
            می‌کند. برای همین کنار هر محصول وضعیت خود ترب هم آمده است.
          </p>
          <p>
            {toPersianDigits(states.withProblem)} صفحه از {toPersianDigits(states.total)} صفحه‌ای که ترب گزارش
            می‌کند، دست‌کم یک وضعیت دارد.
          </p>
          {latestRun ? (
            <p>
              آخرین خواندن: {latestRun.outcome === "observed" ? "موفق" : "ناموفق"} —{" "}
              {toPersianDigits(formatJalali(new Date(latestRun.finishedAt), { withTime: true }))}
              {latestRun.truncated
                ? "؛ این خواندن همهٔ صفحه‌های ترب را نخواند، پس نبودن یک محصول در آن به معنای حذف آن نیست."
                : ""}
            </p>
          ) : null}
        </div>

        <div className="grid gap-2 border-t border-border pt-3 text-xs text-muted-foreground sm:grid-cols-3">
          {(["feed", "sent", "listing"] as const).map((stage) => {
            const known = view.capabilities[stage];
            return (
              <div key={stage} className="space-y-0.5">
                <p className={known ? "font-medium text-foreground" : "font-medium"}>
                  {known ? "✓ " : "— "}
                  {TOROB_LISTING_STAGE_COPY[stage].label}
                </p>
                <p>{TOROB_LISTING_STAGE_COPY[stage].summary}</p>
              </div>
            );
          })}
        </div>
      </div>
    </V18Panel>
  );
}

type WebhookBatchRow = {
  items: number;
  outcome: "accepted" | "failed";
  error: string | null;
  finishedAt: string;
};

export type WebhookQueue = {
  counts: { pending: number; sent: number; dead: number };
  oldestPendingAt: string | null;
  dead: { pageUnique: string; pageUrl: string; error: string | null; attempts: number }[];
  batches: WebhookBatchRow[];
  errorCopy?: Record<string, string>;
};

export function WebhookQueuePanel({
  shopId,
  canConfigure,
  refreshKey = 0,
}: {
  shopId: string;
  canConfigure: boolean;
  refreshKey?: number;
}) {
  const [queue, setQueue] = useState<WebhookQueue | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const { ok, data: body } = await api<WebhookQueue & { error?: string }>(
      `/api/growth/torob/shops/${shopId}/webhook`,
    );
    if (!ok) {
      setError(errorMessageOrRaw(body.error) ?? "صف اطلاع‌دادن خوانده نشد.");
      return;
    }
    setError("");
    setQueue(body);
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function act(action: "drain" | "retry") {
    setBusy(true);
    setError("");
    setNotice("");
    const { ok, data: answer } = await api<
      WebhookQueue & { error?: string; accepted?: number; sentPages?: number; stoppedCopy?: string | null; retried?: number }
    >(`/api/growth/torob/shops/${shopId}/webhook`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    setBusy(false);
    if (!ok) {
      setError(errorMessageOrRaw(answer.error) ?? "این کار انجام نشد.");
      return;
    }
    setQueue(answer);
    if (action === "retry") {
      setNotice(`${toPersianDigits(answer.retried ?? 0)} صفحه دوباره در صف قرار گرفت.`);
    } else if (answer.stoppedCopy) {
      setNotice(answer.stoppedCopy);
    } else {
      setNotice(
        `${toPersianDigits(answer.accepted ?? 0)} درخواست پذیرفته شد و ${toPersianDigits(answer.sentPages ?? 0)} صفحه برای بازخوانی در صف ترب قرار گرفت.`,
      );
    }
    void load();
  }

  if (error) return <V18Alert tone="danger" title="صف اطلاع‌دادن خوانده نشد">{error}</V18Alert>;
  if (!queue) return <SectionCardSkeleton rows={3} label="در حال بارگذاری صف اطلاع‌دادن" />;

  const { counts, dead, batches } = queue;
  const copy = (code: string | null) =>
    code ? (queue.errorCopy?.[code] ?? TOROB_WEBHOOK_ERROR_COPY[code as TorobWebhookError] ?? code) : "";

  return (
    <V18Panel
      title="اطلاع‌دادن به ترب"
      description="ترب خودش از فروشگاه می‌خواند؛ این صف به آن می‌گوید کدام صفحه‌ها عوض شده‌اند تا زودتر بخواند."
      actions={
        canConfigure ? (
          <div className="flex flex-wrap items-center gap-2">
            <V18Button size="sm" disabled={busy} onClick={() => void act("drain")}>
              {busy ? "در حال ارسال…" : "ارسال آنچه در صف است"}
            </V18Button>
            {counts.dead > 0 ? (
              <V18Button size="sm" disabled={busy} onClick={() => void act("retry")}>
                تلاش دوباره برای متوقف‌شده‌ها
              </V18Button>
            ) : null}
          </div>
        ) : null
      }
    >
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium text-foreground">{toPersianDigits(counts.pending)} در صف</span>
          <span className="text-muted-foreground">{toPersianDigits(counts.sent)} اطلاع‌داده‌شده</span>
          {counts.dead > 0 ? (
            <span className="text-destructive">{toPersianDigits(counts.dead)} متوقف</span>
          ) : null}
          {queue.oldestPendingAt ? (
            <span className="text-xs text-muted-foreground">
              قدیمی‌ترین مورد در صف: {toPersianDigits(formatJalali(new Date(queue.oldestPendingAt), { withTime: true }))}
            </span>
          ) : null}
        </div>

        <V18Alert tone="info" title="پذیرش در ترب به معنای نمایش نیست">
          «اطلاع‌داده‌شده» یعنی ترب درخواست را در صف بازخوانی خودش گذاشت — نه اینکه محصول را نمایش
          می‌دهد. نمایش را فقط خود ترب گزارش می‌کند و در بخش «وضعیت در ترب» دیده می‌شود.
        </V18Alert>

        {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}

        {dead.length > 0 ? (
          <div className="space-y-1 text-xs">
            <p className="font-medium text-foreground">صفحه‌هایی که ارسالشان متوقف شده است</p>
            {dead.slice(0, 5).map((row) => (
              <p key={row.pageUnique} className="text-muted-foreground">
                <span dir="ltr">{row.pageUrl}</span> — {copy(row.error) || "دلیل نامشخص"}
              </p>
            ))}
          </div>
        ) : null}

        {batches.length > 0 ? (
          <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">آخرین درخواست‌ها به ترب</p>
            {batches.slice(0, 5).map((batch) => (
              <p key={`${batch.finishedAt}-${batch.items}`}>
                {batch.outcome === "accepted"
                  ? `${toPersianDigits(batch.items)} صفحه پذیرفته شد`
                  : `ناموفق — ${copy(batch.error) || "دلیل نامشخص"}`}
                {" · "}
                {toPersianDigits(formatJalali(new Date(batch.finishedAt), { withTime: true }))}
              </p>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            هنوز چیزی به ترب فرستاده نشده است. صف در هر دقیقه یک بار خودکار پر و خالی می‌شود؛ تغییرات
            انتشار (بخش محصولات) همان چیزی است که در آن قرار می‌گیرد.
          </p>
        )}
      </div>
    </V18Panel>
  );
}
