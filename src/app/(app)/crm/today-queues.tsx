"use client";

/**
 * CRM → «امروز» — the attention feed.
 *
 * ## Why this leads the page
 *
 * A CRM home made of totals answers «چقدر فروختیم؟» — a question the reports
 * answer better. The question a staff member actually arrives with is «الان
 * چه کاری باید انجام دهم؟», and a number cannot answer it. So the home begins
 * with the queues: each one a rule, each row a named person, deal or ticket,
 * each with the sentence that explains why it is there.
 *
 * ## Honesty rules this component keeps
 *
 * - **The count is the count.** It comes from `/api/crm/queues` as a real
 *   `count(*)`, and the preview below it is capped at four. When the two
 *   differ the card says so («۳ مورد دیگر») rather than letting four rows stand
 *   in for nine hundred. A queue labelled with its own page size is the bug the
 *   CRM overview already shipped once.
 * - **Every row says why.** The queue's rule is printed under its heading, not
 *   implied by its name, so «خطر از دست رفتن مهلت» states that waiting time is
 *   excluded rather than leaving the reader to guess whether the number is
 *   wrong.
 * - **Every row goes somewhere that acts on it.** A link into the person's
 *   file, the ticket or the deal — never a dead end.
 * - **An empty queue is not a failure.** It says what would have appeared and
 *   disappears from the top: a home page of empty cards teaches people to stop
 *   reading it.
 *
 * ## Two places it is used
 *
 * The home page shows every queue. A section screen passes its own `section`
 * key and sees only the queues it owns (`queueKeysForSection`), so the deals
 * board opens with «معامله‌های راکد» above it and the service desk opens with
 * «خطر از دست رفتن مهلت». Same component, same rules: the two cannot drift
 * into disagreeing about what «راکد» means, because there is one expression of
 * it — `crm-queues.ts`.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCwIcon } from "lucide-react";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { api } from "@/app/dashboard/ui";
import { V18Alert, V18IconButton, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import styles from "./today-queues.module.css";

interface QueueItem {
  id: string;
  title: string;
  subtitle: string;
  at?: string | null;
  href: string;
}

interface Queue {
  key: string;
  label: string;
  why: string;
  count: number;
  action: string;
  items: QueueItem[];
  /**
   * The same rows as a filter its owning screen can open. `null` for a queue
   * whose rule is not expressible as a stored view — see `crm-queue-views.ts`,
   * which also says why each of those is what it is.
   */
  view?: { href: string; filters: Record<string, string> } | null;
}

export function CrmTodayQueues({
  section,
  title = "امروز",
}: {
  /**
   * The section whose queues to show. Omit on the home page, which shows all of
   * them; the value is matched against `CRM_QUEUE_KEYS` server-side and an
   * unknown one returns nothing rather than everything.
   */
  section?: string;
  title?: string;
}) {
  const [queues, setQueues] = useState<Queue[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const query = section ? `?section=${encodeURIComponent(section)}` : "";
  const load = useCallback((signal?: AbortSignal) => {
    setRefreshing(true);
    return api<{ queues: Queue[] }>(`/api/crm/queues${query}`, { signal }).then(({ ok, data, aborted }) => {
      // A superseded request must not clobber fresher state, and an unmounted
      // component must not flip its own busy flags.
      if (aborted) return;
      if (ok) {
        setQueues(data.queues ?? []);
        setError("");
      } else {
        setError("بارگذاری صف‌های امروز ناموفق بود.");
      }
      setLoading(false);
      setRefreshing(false);
    });
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (loading && !queues) {
    return (
      <div className="v18-surface-root">
        <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری صف‌های امروز">
          <div className="v18-panel" aria-hidden="true">
            <div className="v18-panel-head">
              <V18Skeleton style={{ width: 120, height: 18 }} />
            </div>
            <div className="v18-panel-body">
              <div style={{ display: "grid", gap: 12 }}>
                <V18Skeleton style={{ height: 72 }} />
                <V18Skeleton style={{ height: 72 }} />
                <V18Skeleton style={{ height: 72 }} />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const waiting = (queues ?? []).filter((queue) => queue.count > 0);
  const total = waiting.reduce((sum, queue) => sum + queue.count, 0);

  return (
    <div className="v18-surface-root">
      <V18Panel
        titleLevel="h2"
        title={
          <span className={styles.titleWithBadge}>
            <span>{title}</span>
            {waiting.length > 0 ? (
              <V18Pill tone="warn">{formatPersianNumber(total)} مورد نیازمند توجه</V18Pill>
            ) : null}
          </span>
        }
        description={
          section
            ? "کارهای باز این بخش، بر پایهٔ قاعده: هر ردیف می‌گوید چرا اینجاست و از کدام صفحه رسیدگی می‌شود."
            : "صف‌هایی بر پایهٔ قاعده، نه فهرست دستی: هر ردیف می‌گوید چرا اینجاست و از کدام صفحه رسیدگی می‌شود."
        }
        actions={
          <V18IconButton
            className={styles.phoneTarget}
            label="بازخوانی صف‌ها"
            icon={RefreshCwIcon}
            onClick={() => load()}
            disabled={refreshing}
            aria-busy={refreshing}
          />
        }
      >
        {error ? (
          <div style={{ marginBottom: 16 }}>
            <V18Alert tone="danger" title="صف‌های امروز کامل بارگذاری نشد">
              {error}
            </V18Alert>
          </div>
        ) : null}
        {queues === null ? (
          <div className={styles.empty}>صف‌های امروز دریافت نشد.</div>
        ) : waiting.length === 0 ? (
          <div className={styles.empty}>
            {section
              ? "در این بخش کاری بیرون از قاعده یا عقب‌افتاده نیست؛ وقتی چیزی به توجه نیاز پیدا کند، همین‌جا بالای صفحه می‌آید."
              : "همین حالا کار سرگردانی نیست: نه پیگیری عقب‌افتاده‌ای، نه تیکتی بیرون از مهلت، نه معاملهٔ راکدی. وقتی چیزی به توجه نیاز پیدا کند، همین‌جا بالای صفحه می‌آید."}
          </div>
        ) : (
          <div className={styles.grid}>
            {waiting.map((queue) => (
              <div
                // Anchored so a command-field match can open this screen *at*
                // this queue. `scroll-margin-top` keeps the heading clear of
                // the sticky page header after the jump.
                id={`crm-queue-${queue.key}`}
                key={queue.key}
                className={styles.queueCard}
              >
                <div className={styles.queueHead}>
                  <div className="min-w-0">
                    <p className={styles.queueLabel}>{queue.label}</p>
                    <p className={styles.queueWhy}>{queue.why}</p>
                  </div>
                  <span className={styles.countChip}>{formatPersianNumber(queue.count)}</span>
                </div>
                <ul className={styles.itemList}>
                  {queue.items.map((item) => (
                    <li key={`${queue.key}-${item.id}`} className={styles.item}>
                      <Link href={item.href} className={styles.itemLink}>
                        <span className={styles.itemTitle}>{item.title}</span>
                        <span className={styles.itemSub}>
                          {item.subtitle}
                          {item.at ? ` · ${toPersianDigits(formatJalali(item.at, { withTime: false }))}` : ""}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {queue.count > queue.items.length ? (
                  <p className={styles.moreNote}>
                    {formatPersianNumber(queue.count - queue.items.length)} مورد دیگر در این صف است.
                  </p>
                ) : null}
                {/* The count is a promise about rows; this is the link that keeps
                    it. Without it «۲ مورد دیگر» is a number a person can only
                    trust — the section opens unfiltered, so the two rows they
                    cannot see are unreachable from here. */}
                {queue.view ? (
                  <Link href={queue.view.href} className={styles.viewAllLink}>
                    دیدن همهٔ {formatPersianNumber(queue.count)} مورد در فهرست
                  </Link>
                ) : null}
                <p className={styles.actionText}>{queue.action}</p>
              </div>
            ))}
          </div>
        )}
      </V18Panel>
    </div>
  );
}
