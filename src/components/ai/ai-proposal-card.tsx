"use client";

import { CheckIcon, CircleAlertIcon, Clock3Icon, SparklesIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { ACTION_CATALOG, type ProposedAction } from "@/lib/ai";
import { Button } from "@/components/ui/button";
import { canGrantAiSessionConsent, canGrantStandingConsent } from "@/lib/ai-session-consent-shared";
import { settingsTabHref } from "@/lib/settings-routes";

export type ProposalStatus = "proposed" | "processing" | "applied" | "failed" | "dismissed" | "reverted" | null;

const STATUS_COPY: Record<Exclude<ProposalStatus, null | "proposed">, string> = {
  processing: "در حال اجرا…",
  applied: "اجرا شد",
  failed: "اجرا ناموفق بود",
  dismissed: "رد شد",
  reverted: "برگردانده شد",
};

export function AiProposalCard({
  proposal,
  applied,
  status = null,
  applying,
  onApply,
  onAllowSession,
  standingScope,
  onAllowStanding,
  onRevokeSession,
  onDismiss,
}: {
  proposal: ProposedAction;
  applied?: boolean;
  status?: ProposalStatus;
  applying: boolean;
  onApply: () => void;
  onAllowSession?: () => void;
  standingScope?: { locationId: string | null; name: string | null };
  onAllowStanding?: () => void;
  onRevokeSession?: () => void;
  onDismiss: () => void;
}) {
  const meta = ACTION_CATALOG[proposal.type];
  const effectiveStatus = applied ? "applied" : status;
  const terminal = effectiveStatus && effectiveStatus !== "proposed";
  const disclosureId = useId();
  const standingEligible = standingScope && onAllowStanding && canGrantStandingConsent(proposal.type, proposal.payload);
  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm">
      <div className="mb-1 flex items-center gap-1.5 font-semibold text-primary">
        <SparklesIcon className="size-4" />
        {proposal.title || meta?.label}
      </div>
      {proposal.summary ? <p className="mb-2 text-foreground/90">{proposal.summary}</p> : null}
      <details className="mb-2 rounded-lg bg-background/70 px-2 py-1.5 text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none">جزئیات فنی</summary>
        <pre dir="ltr" className="mt-2 max-h-40 overflow-auto text-left text-[11px]">
          {JSON.stringify(proposal.payload, null, 2)}
        </pre>
      </details>
      {onRevokeSession && canGrantAiSessionConsent(proposal.type) ? (
        <Button size="sm" variant="ghost" disabled={applying} onClick={onRevokeSession}>
          لغو اجازه‌های این نشست
        </Button>
      ) : null}
      {terminal && effectiveStatus ? (
        <p
          className={`flex items-center gap-1 font-medium ${
            effectiveStatus === "applied" || effectiveStatus === "reverted"
              ? "text-emerald-600 dark:text-emerald-400"
              : effectiveStatus === "failed"
                ? "text-red-600 dark:text-red-400"
                : "text-muted-foreground"
          }`}
        >
          {effectiveStatus === "applied" ? <CheckIcon className="size-4" /> : null}
          {effectiveStatus === "failed" ? <CircleAlertIcon className="size-4" /> : null}
          {effectiveStatus === "dismissed" ? <XIcon className="size-4" /> : null}
          {effectiveStatus === "reverted" ? <Clock3Icon className="size-4" /> : null}
          {STATUS_COPY[effectiveStatus as Exclude<ProposalStatus, null | "proposed">]}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onApply} disabled={applying}>
            <CheckIcon aria-hidden="true" />
            {applying ? "در حال اجرا…" : "فقط این بار"}
          </Button>
          {onAllowSession && canGrantAiSessionConsent(proposal.type) ? (
            <Button size="sm" variant="outline" onClick={onAllowSession} disabled={applying}>
              اجازه برای این نشست
            </Button>
          ) : null}
          {standingEligible ? (
            <Button size="sm" variant="outline" aria-describedby={disclosureId} onClick={onAllowStanding} disabled={applying}>
              اجازهٔ ماندگار
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDismiss} disabled={applying}>
            رد
          </Button>
        </div>
      )}
      {standingEligible ? (
        <p dir="rtl" className="mt-2 text-xs leading-6 text-muted-foreground">
          {!terminal ? (
            <span id={disclosureId} className="block break-words">
              با اجازهٔ ماندگار، دستیار همین حالا برای اجرای این پیشنهاد تلاش می‌کند و از این پس
              همهٔ تغییرات مجاز وضعیت همهٔ وظیفه‌ها را برای شما در {standingScope.locationId === null
                ? "کل این کسب‌وکار (همهٔ شعبه‌ها)" : <>شعبهٔ <bdi>{standingScope.name}</bdi></>} بدون تأیید دوباره انجام می‌دهد.
              این اجازه شامل تغییر مسئول یا سایر فیلدها نیست و بدون تاریخ انقضا تا زمان لغو معتبر است.
            </span>
          ) : null}
          <Link className="text-primary underline" href={settingsTabHref("ai-consents")}>
            مشاهده و لغو اجازه‌های ماندگار در تنظیمات
          </Link>
        </p>
      ) : null}
    </div>
  );
}
