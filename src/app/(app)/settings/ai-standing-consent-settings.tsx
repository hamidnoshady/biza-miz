"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { actionLabel, isKnownAction } from "@/lib/ai";
import { formatJalali } from "@/lib/jalali";
import styles from "@/components/ai/ai-v18.module.css";

const CONSENT_URL = "/api/ai/action-consent";

type StandingGrant = {
  id: string;
  action_type: string;
  location_id: string | null;
  expires_at: string | null;
};

/**
 * A setup step that must happen before a grant can be revoked or granted here,
 * with the place to do it. When present the list is view-only.
 */
export interface AiConsentPrerequisite {
  title: string;
  href: string;
  label: string;
}

export function AiStandingConsentSettings({
  canRevoke = true,
  prerequisite = null,
}: {
  /** The member's `ai.use` permission. Without it the list is view-only. */
  canRevoke?: boolean;
  prerequisite?: AiConsentPrerequisite | null;
}) {
  // Both the permission and a setup prerequisite make the list view-only, and
  // every revoke / confirm handler is guarded by the same flag.
  const viewOnly = !canRevoke || prerequisite !== null;
  const region = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnIndex = useRef<number | null>(null);
  const [grants, setGrants] = useState<StandingGrant[] | null>(null);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState(false);
  const [notice, setNotice] = useState("");

  // Restore focus in the same commit that replaces the confirmation controls.
  useLayoutEffect(() => {
    if (revokingId !== null) return;
    if (confirmId !== null) {
      cancelButton.current?.focus();
      return;
    }
    if (returnIndex.current === null) return;
    const buttons = region.current?.querySelectorAll<HTMLButtonElement>("[data-revoke]");
    const index = returnIndex.current;
    returnIndex.current = null;
    (buttons?.[index] ?? buttons?.[index - 1] ?? region.current)?.focus();
  }, [confirmId, grants, revokingId]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store" as const, signal: controller.signal };
    async function load() {
      try {
        const response = await fetch(`${CONSENT_URL}?standing=true`, options);
        if (!response.ok) throw new Error("standing_grants_unavailable");
        const data = (await response.json()) as { grants?: unknown };
        if (!Array.isArray(data.grants) ||
          !data.grants.every((grant: unknown) => {
            if (!grant || typeof grant !== "object") return false;
            const { id, action_type, location_id, expires_at } = grant as Record<string, unknown>;
            return typeof id === "string" && typeof action_type === "string" &&
              (typeof location_id === "string" || location_id === null) &&
              (typeof expires_at === "string" || expires_at === null);
          })) throw new Error("invalid_standing_grants");
        if (controller.signal.aborted) return;
        const loaded: StandingGrant[] = data.grants;
        setGrants(loaded);
        // Branch names are supplemental. An unavailable/inaccessible branch
        // must never prevent revoking its grant by id.
        if (data.grants.some((grant) => grant.location_id)) {
          void fetch("/api/locations/active", options)
            .then(async (result) => {
              if (!result.ok) return;
              const branches = (await result.json()) as { locations?: { id: string; name: string }[] };
              if (!controller.signal.aborted && Array.isArray(branches.locations)) setLocations(branches.locations);
            })
            .catch(() => {});
        }
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  function closeConfirmation(id: string) {
    returnIndex.current = grants?.findIndex((grant) => grant.id === id) ?? 0;
    setConfirmId(null);
  }

  async function revoke(id: string) {
    if (viewOnly || revokingId !== null) return;
    setRevokingId(id);
    setRevokeError(false);
    setNotice("");
    try {
      const response = await fetch(CONSENT_URL, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new Error("standing_revoke_failed");
      setGrants((current) => current?.filter((grant) => grant.id !== id) ?? null);
      setNotice("اجازهٔ ماندگار لغو شد.");
    } catch {
      setRevokeError(true);
    } finally {
      closeConfirmation(id);
      setRevokingId(null);
    }
  }

  return (
    <div
      dir="rtl"
      role="region"
      aria-label="اجازه‌های ماندگار دستیار"
      ref={region}
      tabIndex={-1}
      className={`v18-surface-root ${styles.aiScope} ${styles.surface}`}
    >
      <V18Panel
        title="اجازه‌های ماندگار دستیار"
        description="تا زمانی که هر اجازه معتبر است، دستیار برای همان عملیات در محدودهٔ آن دوباره تأیید نمی‌گیرد. می‌توانید هر اجازه را در همین‌جا لغو کنید."
        actions={grants ? <V18Pill tone={grants.length > 0 ? "info" : "neutral"}>{grants.length.toLocaleString("fa-IR")} اجازه</V18Pill> : null}
      >
        {prerequisite ? (
          <V18Alert
            tone="warn"
            title={prerequisite.title}
            action={<Link className="v18-btn is-sm" href={prerequisite.href}>{prerequisite.label}</Link>}
          >
            تا این مرحله کامل نشود، اجازه‌ها فقط نمایش داده می‌شوند و لغو آن‌ها ممکن نیست.
          </V18Alert>
        ) : !canRevoke ? (
          <V18Alert tone="info" title="فقط مشاهده">
            برای لغو اجازه‌های ماندگار، دسترسی دستیار هوشمند لازم است.
          </V18Alert>
        ) : null}

        {loadError ? (
          <div className={styles.stack}>
            <V18Alert tone="danger" title="فهرست اجازه‌ها بارگیری نشد.">
              <V18Button size="sm" onClick={() => {
                setGrants(null);
                setLoadError(false);
                setAttempt((value) => value + 1);
              }}>
                تلاش دوباره
              </V18Button>
            </V18Alert>
          </div>
        ) : !grants ? (
          <div className={styles.stack} aria-busy="true" aria-live="polite">
            <span className="sr-only">در حال بارگیری اجازه‌های ماندگار</span>
            <V18Skeleton className={styles.skeletonRow} />
            <V18Skeleton className={styles.skeletonRow} />
          </div>
        ) : grants.length === 0 ? (
          <p className={styles.empty}>هیچ اجازهٔ ماندگار فعالی ندارید.</p>
        ) : (
          <ul className={styles.grantList}>
            {grants.map((grant) => {
              const action = isKnownAction(grant.action_type) ? actionLabel(grant.action_type) : "عملیات دستیار";
              const scope = grant.location_id
                ? locations.find((branch) => branch.id === grant.location_id)?.name ?? "شعبهٔ مشخص (نام در دسترس نیست)"
                : "این کسب‌وکار (بدون محدودیت به یک شعبه)";
              const confirming = confirmId === grant.id && !viewOnly;
              return (
                <li key={grant.id} className={styles.grantRow}>
                  <div className={styles.grantCopy}>
                    <p className={styles.grantTitle}>{action}</p>
                    <p className={styles.subtle}>محدوده: {scope}</p>
                    <p className={styles.subtle}>
                      {grant.expires_at && Number.isFinite(Date.parse(grant.expires_at)) ? (
                        <>انقضا: <time dateTime={grant.expires_at}>{formatJalali(grant.expires_at, { withMonthName: true, withTime: true })}</time></>
                      ) : grant.expires_at === null ? "بدون تاریخ انقضا" : "تاریخ انقضای نامعتبر"}
                    </p>
                  </div>
                  {confirming ? (
                    <div className={styles.confirm} role="group" aria-label={`تأیید لغو: ${action}`}>
                      <span>این اجازه لغو شود؟</span>
                      <V18Button
                        size="sm"
                        variant="danger"
                        busy={revokingId === grant.id}
                        busyLabel="در حال لغو…"
                        disabled={revokingId !== null}
                        onClick={() => void revoke(grant.id)}
                      >
                        تأیید لغو
                      </V18Button>
                      <V18Button
                        size="sm"
                        variant="ghost"
                        buttonRef={cancelButton}
                        disabled={revokingId !== null}
                        onClick={() => closeConfirmation(grant.id)}
                      >
                        انصراف
                      </V18Button>
                    </div>
                  ) : (
                    <V18Button
                      size="sm"
                      data-revoke="true"
                      disabled={viewOnly || revokingId !== null}
                      aria-label={`لغو اجازه: ${action}، ${scope}`}
                      onClick={() => setConfirmId(grant.id)}
                    >
                      لغو اجازه
                    </V18Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {revokeError ? (
          <div className={styles.stack}>
            <V18Alert tone="danger" title="لغو اجازه انجام نشد. دوباره تلاش کنید." />
          </div>
        ) : null}
        <p role="status" className={notice ? styles.notice : "sr-only"}>{notice}</p>
      </V18Panel>
    </div>
  );
}
