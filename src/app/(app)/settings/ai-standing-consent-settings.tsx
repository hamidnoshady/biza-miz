"use client";

import { useEffect, useRef, useState } from "react";
import { EmptyState, LoadingSkeleton, SectionCard } from "@/app/dashboard/page-chrome";
import { ErrorBox } from "@/app/dashboard/ui";
import { Button } from "@/components/ui/button";
import { actionLabel, isKnownAction } from "@/lib/ai";
import { formatJalali } from "@/lib/jalali";

const CONSENT_URL = "/api/ai/action-consent";

type StandingGrant = {
  id: string;
  action_type: string;
  location_id: string | null;
  expires_at: string | null;
};

export function AiStandingConsentSettings() {
  const region = useRef<HTMLDivElement>(null);
  const returnIndex = useRef<number | null>(null);
  const [grants, setGrants] = useState<StandingGrant[] | null>(null);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (returnIndex.current === null || revokingId !== null) return;
    const buttons = region.current?.querySelectorAll<HTMLButtonElement>("[data-revoke]");
    const index = returnIndex.current;
    returnIndex.current = null;
    (buttons?.[index] ?? buttons?.[index - 1] ?? region.current)?.focus();
  }, [grants, revokingId]);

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

  async function revoke(id: string) {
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
      returnIndex.current = grants?.findIndex((grant) => grant.id === id) ?? 0;
      setGrants((current) => current?.filter((grant) => grant.id !== id) ?? null);
      setNotice("اجازهٔ ماندگار لغو شد.");
    } catch {
      setRevokeError(true);
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div dir="rtl" role="region" aria-label="اجازه‌های ماندگار دستیار" ref={region} tabIndex={-1}>
      <SectionCard
        title="اجازه‌های ماندگار دستیار"
        description="تا زمانی که هر اجازه معتبر است، دستیار برای همان عملیات در محدودهٔ آن دوباره تأیید نمی‌گیرد. می‌توانید هر اجازه را در همین‌جا لغو کنید."
      >
        {loadError ? (
          <div className="space-y-3">
            <ErrorBox>فهرست اجازه‌ها بارگیری نشد.</ErrorBox>
            <Button type="button" size="sm" variant="outline" onClick={() => {
              setGrants(null);
              setLoadError(false);
              setAttempt((value) => value + 1);
            }}>
              تلاش دوباره
            </Button>
          </div>
        ) : !grants ? (
          <LoadingSkeleton rows={2} label="در حال بارگیری اجازه‌های ماندگار" />
        ) : grants.length === 0 ? (
          <EmptyState>هیچ اجازهٔ ماندگار فعالی ندارید.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {grants.map((grant) => {
              const action = isKnownAction(grant.action_type) ? actionLabel(grant.action_type) : "عملیات دستیار";
              const scope = grant.location_id
                ? locations.find((branch) => branch.id === grant.location_id)?.name ?? "شعبهٔ مشخص (نام در دسترس نیست)"
                : "این کسب‌وکار (بدون محدودیت به یک شعبه)";
              return (
                <li key={grant.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-foreground">{action}</p>
                    <p className="mt-1 text-muted-foreground">محدوده: {scope}</p>
                    <p className="mt-1 text-muted-foreground">
                      {grant.expires_at && Number.isFinite(Date.parse(grant.expires_at)) ? (
                        <>انقضا: <time dateTime={grant.expires_at}>{formatJalali(grant.expires_at, { withMonthName: true, withTime: true })}</time></>
                      ) : grant.expires_at === null ? "بدون تاریخ انقضا" : "تاریخ انقضای نامعتبر"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-revoke="true"
                    disabled={revokingId !== null}
                    aria-label={`${revokingId === grant.id ? "در حال لغو اجازه" : "لغو اجازه"}: ${action}، ${scope}`}
                    onClick={() => void revoke(grant.id)}
                  >
                    {revokingId === grant.id ? "در حال لغو…" : "لغو اجازه"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {revokeError ? <div className="mt-3"><ErrorBox>لغو اجازه انجام نشد. دوباره تلاش کنید.</ErrorBox></div> : null}
        <p role="status" className={notice ? "mt-3 text-sm text-muted-foreground" : "sr-only"}>{notice}</p>
      </SectionCard>
    </div>
  );
}
