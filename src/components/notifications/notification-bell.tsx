"use client";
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
import Link from "next/link";
import { Popover } from "radix-ui";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { CLOUD_EMBED_ATTRIBUTE } from "@/lib/cloud-embed";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_GROUP_LABELS,
  type NotificationGroup,
} from "@/lib/notifications";
import type { InboxEntry } from "@/lib/notifications-service";

/** Keep push privacy binding in each authenticated origin, even when its inbox is hidden. */
export function NotificationPushBinding({ identity }: { identity: string }) {
  useEffect(() => {
    let active = true;
    if ("serviceWorker" in navigator)
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (active) reg?.active?.postMessage({ type: "notification-binding", identity });
        })
        .catch(() => {});
    return () => { active = false; };
  }, [identity]);
  return null;
}

export function NotificationBell({ identity, local }: { identity: string; local?: boolean }) {
  const [ownsInbox, setOwnsInbox] = useState(false);
  useEffect(() => {
    // The root marker survives service-worker navigations whose request lost
    // the embed user agent. An embedded guest never polls or opens a second inbox.
    setOwnsInbox(!document.documentElement.hasAttribute(CLOUD_EMBED_ATTRIBUTE));
  }, []);
  return ownsInbox ? <NotificationInbox key={identity} local={local} /> : null;
}

const loadError = "دریافت اعلان‌ها ناموفق بود؛ دوباره تلاش کنید.";
const offlineError = "اتصال اینترنت برقرار نیست. شمار اعلان‌ها ممکن است به‌روز نباشد.";

const GROUP_ICONS: Record<NotificationGroup, LucideIcon> = {
  operations: ActivityIcon,
  money: WalletIcon,
  inventory: PackageIcon,
  projects: FolderKanbanIcon,
  system: ShieldAlertIcon,
  ai: SparklesIcon,
};

function NotificationInbox({ local }: { local?: boolean }) {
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
    if (document.hidden) return;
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
      if (!res.ok) throw new Error();
      const body = (await res.json()) as {
        entries: InboxEntry[];
        unread: number;
        retentionDays: number;
      };
      if (request.signal.aborted) return;
      if (!Array.isArray(body.entries) || !Number.isSafeInteger(body.unread) || body.unread < 0) {
        throw new Error();
      }
      setEntries(body.entries);
      setUnread(body.unread);
      setStale(false);
      setError("");
    } catch {
      if (request.signal.aborted) return;
      setStale(true);
      setError(navigator.onLine ? loadError : offlineError);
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
      if (!res.ok) throw new Error();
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
  const label = unread === null
    ? `${scope}، شمار خوانده‌نشده نامشخص است`
    : `${scope}، ${toPersianDigits(unread)} خوانده‌نشده${stale ? "، ممکن است به‌روز نباشد" : ""}`;
  const visible = entries.filter((entry) => filter === "unread" ? !entry.readAt : true);
  const loading = unread === null && !error;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Bell aria-hidden="true" className="size-4" />
          {unread !== null && unread > 0 ? (
            <span
              aria-hidden="true"
              className="absolute -top-1 -left-1 min-w-4 rounded-full border-2 border-card bg-rose-500 px-1 dark:bg-rose-400 text-[8px] font-extrabold leading-3 text-white"
            >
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
          className="z-[60] w-[min(92vw,360px)] overflow-hidden rounded-2xl border border-border bg-card p-0 text-foreground shadow-[0_18px_55px_rgb(15_42_30/0.16)]"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border px-4 pb-3 pt-3.5">
            <div>
              <h2 className="text-xs font-black">اعلان‌ها</h2>
              <p className="mt-0.5 text-[9px] text-muted-foreground">
                {unread === null ? "به‌روزرسانی‌های مهم کسب‌وکار" : `${toPersianDigits(unread)} خوانده‌نشده`}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy || !unread}
                onClick={() => void mark()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[9px] font-extrabold text-primary transition-colors hover:bg-muted disabled:opacity-40"
              >
                <CheckCheckIcon className="size-3.5" aria-hidden="true" />
                خواندن همه
              </button>
              <Popover.Close asChild>
                <button
                  type="button"
                  aria-label="بستن اعلان‌ها"
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <XIcon className="size-3.5" aria-hidden="true" />
                </button>
              </Popover.Close>
            </div>
          </div>

          <div className="flex gap-1 px-3 pb-1.5 pt-2" role="tablist" aria-label="فیلتر اعلان‌ها">
            {([["all", "همه"], ["unread", "خوانده‌نشده"]] as const).map(([key, text]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                onClick={() => setFilter(key)}
                className={`rounded-lg px-2.5 py-1 text-[9px] font-bold transition-colors ${
                  filter === key ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/60"
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {error ? (
            <p role="alert" className="mx-3 my-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[10px] text-destructive">
              {error}
            </p>
          ) : null}

          <div className="max-h-[330px] overflow-y-auto px-2 pb-2">
            {loading ? (
              <div className="space-y-2 p-2">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-xl" />)}
              </div>
            ) : visible.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground">
                <span className="grid size-10 place-items-center rounded-xl bg-muted/60 text-primary">
                  <BellRingIcon className="size-5" aria-hidden="true" />
                </span>
                <p className="text-[10px] font-semibold">
                  {entries.length === 0 ? "هنوز اعلانی ندارید." : "اعلان خوانده‌نشده‌ای نیست."}
                </p>
              </div>
            ) : (
              visible.map((entry) => {
                const meta = NOTIFICATION_EVENTS[entry.eventKey];
                const Icon = GROUP_ICONS[meta?.group ?? "system"] ?? BellRingIcon;
                const tone = entry.severity === "critical"
                  ? "bg-destructive/10 text-destructive"
                  : entry.severity === "important"
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "bg-primary/10 text-primary";
                return (
                  <article key={entry.id} className="flex items-start gap-2.5 rounded-xl px-2.5 py-2.5 hover:bg-muted/50">
                    <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${tone}`}>
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <Link
                        href={entry.url}
                        className="block text-[10px] font-extrabold leading-5 hover:underline"
                        onClick={() => {
                          void mark(entry.id);
                          setOpen(false);
                        }}
                      >
                        {entry.title}
                      </Link>
                      <p className="mt-0.5 line-clamp-2 text-[9px] leading-5 text-muted-foreground">{entry.body}</p>
                      <div className="mt-1 flex items-center gap-1.5 text-[8px] text-muted-foreground/80">
                        {!entry.readAt ? <span className="size-1.5 rounded-full bg-primary" aria-label="خوانده‌نشده" /> : null}
                        <time dateTime={entry.createdAt} suppressHydrationWarning>
                          {formatJalali(entry.createdAt, { withMonthName: true, withTime: true })}
                        </time>
                        <span aria-hidden="true">·</span>
                        <span>{meta ? NOTIFICATION_GROUP_LABELS[meta.group] : "سامانه"}</span>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>

          <div className="border-t border-border bg-muted/30 px-4 py-2.5 text-center">
            <Link
              href="/settings/notifications"
              className="text-[9px] font-extrabold text-primary hover:underline"
              onClick={() => setOpen(false)}
            >
              مشاهدهٔ همهٔ اعلان‌ها
            </Link>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
