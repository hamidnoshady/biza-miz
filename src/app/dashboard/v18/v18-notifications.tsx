"use client";

/**
 * V18 notifications popover.
 *
 * Same real inbox as the V16 bell (`/api/notifications/inbox`), same polling,
 * same mark-one / mark-all contract. Only the skin is new: the V18 token set
 * and the reference's header + همه/خوانده‌نشده filter. No notification is
 * invented; an unavailable read says so instead of showing a fake zero.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Popover } from "radix-ui";
import {
  ActivityIcon,
  Bell,
  BellRingIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  FolderKanbanIcon,
  PackageIcon,
  ShieldAlertIcon,
  SparklesIcon,
  WalletIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_GROUP_LABELS,
  type NotificationGroup,
} from "@/lib/notifications";
import type { InboxEntry } from "@/lib/notifications-service";
import { V18Skeleton } from "./v18-skeleton";

const GROUP_ICONS: Record<NotificationGroup, LucideIcon> = {
  operations: ActivityIcon,
  money: WalletIcon,
  inventory: PackageIcon,
  projects: FolderKanbanIcon,
  system: ShieldAlertIcon,
  ai: SparklesIcon,
};

const LOAD_ERROR = "دریافت اعلان‌ها ناموفق بود؛ دوباره تلاش کنید.";
const OFFLINE_ERROR = "اتصال اینترنت برقرار نیست. شمار اعلان‌ها ممکن است به‌روز نباشد.";

interface InboxResponse {
  entries?: InboxEntry[];
  unread?: number;
  retentionDays?: number;
}

export function V18Notifications({ local = false }: { local?: boolean }) {
  const pathname = usePathname();
  const [entries, setEntries] = useState<InboxEntry[]>([]);
  const [unread, setUnread] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const refreshAgain = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (inFlight.current) {
      refreshAgain.current = true;
      return;
    }
    const request = new AbortController();
    inFlight.current = request;
    try {
      const res = await fetch("/api/notifications/inbox?limit=200", {
        cache: "no-store",
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        setEntries([]);
        setUnread(null);
        setStale(false);
        setError(res.status === 401 ? "برای دیدن اعلان‌ها دوباره وارد شوید." : "دسترسی به اعلان‌ها برقرار نیست.");
        return;
      }
      if (!res.ok) throw new Error("inbox_failed");
      const body = (await res.json()) as InboxResponse;
      if (request.signal.aborted) return;
      if (!Array.isArray(body.entries) || !Number.isSafeInteger(body.unread) || (body.unread ?? -1) < 0) {
        throw new Error("inbox_contract");
      }
      setEntries(body.entries);
      setUnread(body.unread ?? 0);
      setStale(false);
      setError("");
    } catch {
      if (request.signal.aborted) return;
      setStale(true);
      setError(navigator.onLine ? LOAD_ERROR : OFFLINE_ERROR);
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        if (refreshAgain.current) {
          refreshAgain.current = false;
          void refresh();
        }
      }
    }
  }, []);

  useEffect(() => {
    const openFromLink = new URLSearchParams(window.location.search).get("inbox") === "1";
    setOpen(openFromLink);
  }, [pathname]);

  useEffect(() => {
    const onRefresh = () => void refresh();
    void refresh();
    const timer = setInterval(onRefresh, 30_000);
    window.addEventListener("focus", onRefresh);
    window.addEventListener("online", onRefresh);
    window.addEventListener("offline", onRefresh);
    document.addEventListener("visibilitychange", onRefresh);
    return () => {
      clearInterval(timer);
      inFlight.current?.abort();
      inFlight.current = null;
      write.current?.abort();
      refreshAgain.current = false;
      window.removeEventListener("focus", onRefresh);
      window.removeEventListener("online", onRefresh);
      window.removeEventListener("offline", onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  async function mark(id?: string) {
    if (write.current) return;
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    try {
      const res = await fetch("/api/notifications/inbox", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (!res.ok) throw new Error("mark_failed");
      await refresh();
    } catch {
      if (!request.signal.aborted) setError("ثبت خواندن ناموفق بود؛ دوباره تلاش کنید.");
    } finally {
      if (write.current === request) {
        write.current = null;
        if (!request.signal.aborted) setBusy(false);
      }
    }
  }

  const scope = local ? "اعلان‌های این دستگاه" : "اعلان‌ها";
  const label =
    unread === null
      ? `${scope}، شمار خوانده‌نشده نامشخص است`
      : `${scope}، ${toPersianDigits(unread)} خوانده‌نشده${stale ? "، ممکن است به‌روز نباشد" : ""}`;
  const visible = entries.filter((entry) => (filter === "unread" ? !entry.readAt : true));
  const loading = unread === null && !error;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="v18-icon-btn v18-notif-trigger" aria-label={label} title={label}>
          <Bell aria-hidden="true" size={16} />
          {unread !== null && unread > 0 ? (
            <span className="v18-notif-badge" aria-hidden="true">
              {toPersianDigits(unread)}
              {stale ? "؟" : ""}
            </span>
          ) : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          dir="rtl"
          aria-label="اعلان‌ها"
          side="bottom"
          align="center"
          sideOffset={10}
          collisionPadding={12}
          className="v18-popover v18-notif-content"
        >
          <div className="v18-notif-head">
            <div>
              <h2>اعلان‌ها</h2>
              <p>{unread === null ? "به‌روزرسانی‌های مهم کسب‌وکار" : `${toPersianDigits(unread)} خوانده‌نشده`}</p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="v18-btn is-sm"
                disabled={busy || !unread}
                onClick={() => void mark()}
              >
                <CheckCheckIcon size={14} aria-hidden="true" />
                خواندن همه
              </button>
              <Popover.Close asChild>
                <button type="button" className="v18-icon-btn is-ghost" aria-label="بستن اعلان‌ها">
                  <XIcon size={14} aria-hidden="true" />
                </button>
              </Popover.Close>
            </div>
          </div>

          <div className="v18-notif-tabs" role="tablist" aria-label="فیلتر اعلان‌ها">
            {([
              ["all", "همه"],
              ["unread", "خوانده‌نشده"],
            ] as const).map(([key, text]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? "v18-btn is-sm is-soft" : "v18-btn is-sm"}
                onClick={() => setFilter(key)}
              >
                {text}
              </button>
            ))}
          </div>

          {error ? (
            <p
              role="alert"
              style={{
                margin: "8px 12px",
                padding: "8px 10px",
                borderRadius: 6,
                border: "1px solid var(--v18-danger-border)",
                background: "var(--v18-danger-soft)",
                color: "var(--v18-danger)",
                fontSize: 11,
              }}
            >
              {error}
            </p>
          ) : null}

          <div className="v18-notif-list">
            {loading ? (
              <>
                {[0, 1, 2].map((index) => (
                  <V18Skeleton key={index} style={{ height: 52, width: "100%" }} />
                ))}
              </>
            ) : visible.length === 0 ? (
              <div className="v18-state-box" style={{ padding: "32px 16px" }}>
                <span className="v18-state-icon">
                  <BellRingIcon size={18} aria-hidden="true" />
                </span>
                <strong>{entries.length === 0 ? "هنوز اعلانی ندارید." : "اعلان خوانده‌نشده‌ای نیست."}</strong>
                <p>اعلان‌های جدید همین‌جا نمایش داده می‌شوند.</p>
              </div>
            ) : (
              visible.map((entry) => {
                const meta = NOTIFICATION_EVENTS[entry.eventKey];
                const Icon = GROUP_ICONS[meta?.group ?? "system"] ?? BellRingIcon;
                const tone =
                  entry.severity === "critical"
                    ? "is-danger"
                    : entry.severity === "important"
                      ? "is-warn"
                      : "is-success";
                return (
                  <article key={entry.id} className="v18-notif-item">
                    <span className={`v18-notif-icon ${tone}`}>
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <div className="v18-notif-copy">
                      <Link
                        href={entry.url}
                        onClick={() => {
                          void mark(entry.id);
                          setOpen(false);
                        }}
                      >
                        <strong>{entry.title}</strong>
                      </Link>
                      <p>{entry.body}</p>
                      <div className="v18-notif-meta">
                        {!entry.readAt ? <span className="v18-notif-unread-dot" aria-label="خوانده‌نشده" /> : null}
                        <time dateTime={entry.createdAt} suppressHydrationWarning>
                          {formatJalali(entry.createdAt, { withMonthName: true, withTime: true })}
                        </time>
                        <span aria-hidden="true">·</span>
                        <span>{meta ? NOTIFICATION_GROUP_LABELS[meta.group] : "سامانه"}</span>
                      </div>
                    </div>
                    {!entry.readAt ? (
                      <button
                        type="button"
                        className="v18-icon-btn is-ghost v18-notif-read"
                        onClick={() => void mark(entry.id)}
                        disabled={busy}
                        aria-label="علامت‌گذاری به‌عنوان خوانده‌شده"
                        title="خوانده شد"
                      >
                        <CheckCheckIcon size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>

          <div className="v18-notif-foot">
            <Link href="/settings/notifications" onClick={() => setOpen(false)}>
              مشاهدهٔ همهٔ اعلان‌ها
            </Link>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
