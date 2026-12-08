"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FileUpIcon, XIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { SetupImportsData } from "@/lib/setup-imports";
import { toPersianDigits } from "@/lib/digits";
import { cardClass } from "./page-chrome";
import { V18Skeleton } from "./v18/v18-skeleton";

const DISMISS_PREFIX = "setup-import-notice:";

/**
 * The dashboard's continuation link for unfinished onboarding imports
 * (issue #1535 / ESH-218).
 *
 * Finish never blocks on an optional import, so the four states that still need
 * the owner or the worker — staged, applying, partial and failed — have to be
 * findable after the wizard closes. This notice is that door; it never claims a
 * job succeeded and never re-runs one.
 *
 * Dismissal is keyed to the current unfinished set, so a genuinely new or
 * changed job restores the reminder without a permanent popup.
 */
export function SetupImportNotice({ v18 = false }: { v18?: boolean } = {}) {
  const [data, setData] = useState<SetupImportsData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/setup/imports")
      .then((response) => (response.ok ? response.json() : null))
      .then((loadedData: SetupImportsData | null) => {
        if (cancelled) return;
        if (loadedData) setData(loadedData);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unfinished = (data?.sessions ?? []).filter(
    (session) =>
      session.state === "staged" ||
      session.state === "applying" ||
      session.state === "partial" ||
      session.state === "failed",
  );
  const dismissKey =
    unfinished.length > 0
      ? `${DISMISS_PREFIX}${unfinished.map((session) => session.id).join(",")}`
      : null;

  useEffect(() => {
    if (!dismissKey) return;
    try {
      setHidden(window.localStorage.getItem(dismissKey) === "1");
    } catch {
      setHidden(false);
    }
  }, [dismissKey]);

  if (!loaded) {
    if (v18) {
      return (
        <div
          className="v18-setup-loading"
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="در حال بررسی وضعیت ورود اطلاعات"
        >
          <V18Skeleton style={{ height: 8, width: "100%" }} />
        </div>
      );
    }
    return (
      <div
        className="mx-2 mt-2"
        role="status"
        aria-live="polite"
        aria-busy="true"
        aria-label="در حال بررسی وضعیت ورود اطلاعات"
      >
        <Skeleton className="h-1.5 w-full rounded-full" />
      </div>
    );
  }

  if (!data || unfinished.length === 0 || hidden) return null;

  function dismiss() {
    setHidden(true);
    if (!dismissKey) return;
    try {
      window.localStorage.setItem(dismissKey, "1");
    } catch {
      // A blocked storage area only loses the dismissal.
    }
  }

  const needsOwner = unfinished.filter(
    (session) => session.state !== "applying",
  ).length;

  if (v18) {
    return (
      <section dir="rtl" aria-label="ادامهٔ ورود اطلاعات اولیه" className="v18-setup-notice">
        <span className="v18-setup-icon" aria-hidden="true">
          <FileUpIcon size={15} />
        </span>
        <div className="v18-setup-copy">
          <strong>
            {needsOwner > 0
              ? "ورود اطلاعات اولیه هنوز کامل نشده است."
              : "ورود اطلاعات اولیه در حال اجراست."}
          </strong>
          <p>
            {toPersianDigits(unfinished.length)} جلسه در انتظار تأیید یا تکمیل است؛ ادامه از همین‌جا،
            بدون ثبت دوبارهٔ داده.
          </p>
        </div>
        <div className="v18-setup-actions">
          <Link href="/settings/data-transfer" className="v18-btn is-sm is-primary">
            ادامهٔ ورود اطلاعات
          </Link>
          <button type="button" onClick={dismiss} aria-label="بستن یادآوری" className="v18-icon-btn is-ghost">
            <XIcon size={15} aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      dir="rtl"
      aria-label="ادامهٔ ورود اطلاعات اولیه"
      className={`${cardClass} mx-2 mt-2 flex flex-wrap items-center gap-2 px-3 py-2`}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
        <FileUpIcon className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">
          {needsOwner > 0
            ? "ورود اطلاعات اولیه هنوز کامل نشده است."
            : "ورود اطلاعات اولیه در حال اجراست."}
        </p>
        <p className="truncate text-[10px] leading-5 text-muted-foreground">
          {toPersianDigits(unfinished.length)} جلسه در انتظار تأیید یا تکمیل است؛
          ادامه از همین‌جا، بدون ثبت دوبارهٔ داده.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href="/settings/data-transfer"
          className="rounded-lg bg-primary px-2.5 py-1 text-[10px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
        >
          ادامهٔ ورود اطلاعات
        </Link>
        <button
          type="button"
          onClick={dismiss}
          aria-label="بستن یادآوری ورود اطلاعات"
          className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
