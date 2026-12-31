"use client";

import { CheckIcon, CircleAlertIcon, Clock3Icon, ShieldCheckIcon, SparklesIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { ACTION_CATALOG, type ProposedAction } from "@/lib/ai";
import { aiApprovalClass } from "@/lib/ai-approval-policy";
import { canGrantAiSessionConsent, canGrantStandingConsent } from "@/lib/ai-session-consent-shared";
import { settingsTabHref } from "@/lib/settings-routes";
import { V18Button, V18Pill } from "@/app/dashboard/v18/v18-ui";
import styles from "@/components/ai/ai-v18.module.css";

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
  // GH #1567 F7: a financial, accounting, payment, pricing or stock write needs
  // a human's approval of this exact request. Only that one-time approval is
  // offered for it, never a session or standing grant (the allowlists below
  // already exclude it; this guard keeps the card honest if they change).
  const humanApproval = aiApprovalClass(proposal.type) !== null;
  const sessionEligible = !humanApproval && canGrantAiSessionConsent(proposal.type);
  const standingEligible =
    !humanApproval && standingScope && onAllowStanding && canGrantStandingConsent(proposal.type, proposal.payload);
  return (
    <div className={`v18-surface-root ${styles.aiScope} ${styles.proposal}`} data-f7-approval={humanApproval ? "required" : undefined}>
      <div className={styles.proposalHead}>
        <span className={styles.proposalTitle}>
          <SparklesIcon className="size-4" aria-hidden="true" />
          {proposal.title || meta?.label}
        </span>
        {humanApproval ? (
          <V18Pill tone="warn" icon={ShieldCheckIcon}>
            تأیید انسانی لازم است
          </V18Pill>
        ) : null}
      </div>
      {proposal.summary ? <p className={styles.proposalSummary}>{proposal.summary}</p> : null}
      {humanApproval && !terminal ? (
        <p className={styles.subtle}>
          این تغییر مالی یا موجودی است؛ فقط با تأیید شما و تنها برای همین درخواست اجرا می‌شود.
        </p>
      ) : null}
      <details className={styles.details}>
        <summary>جزئیات فنی</summary>
        <pre dir="ltr" className={styles.payload}>
          {JSON.stringify(proposal.payload, null, 2)}
        </pre>
      </details>
      {onRevokeSession && sessionEligible ? (
        <V18Button size="sm" variant="ghost" disabled={applying} onClick={onRevokeSession}>
          لغو اجازه‌های این نشست
        </V18Button>
      ) : null}
      {terminal && effectiveStatus ? (
        <p
          className={`${styles.status} ${
            effectiveStatus === "applied" || effectiveStatus === "reverted"
              ? styles.statusOk
              : effectiveStatus === "failed"
                ? styles.statusFail
                : styles.statusMuted
          }`}
        >
          {effectiveStatus === "applied" ? <CheckIcon className="size-4" aria-hidden="true" /> : null}
          {effectiveStatus === "failed" ? <CircleAlertIcon className="size-4" aria-hidden="true" /> : null}
          {effectiveStatus === "dismissed" ? <XIcon className="size-4" aria-hidden="true" /> : null}
          {effectiveStatus === "reverted" ? <Clock3Icon className="size-4" aria-hidden="true" /> : null}
          {STATUS_COPY[effectiveStatus as Exclude<ProposalStatus, null | "proposed">]}
        </p>
      ) : (
        <div className={styles.actions}>
          <V18Button variant="primary" size="sm" icon={CheckIcon} onClick={onApply} disabled={applying}>
            {applying ? "در حال اجرا…" : "فقط این بار"}
          </V18Button>
          {onAllowSession && sessionEligible ? (
            <V18Button size="sm" variant="soft" onClick={onAllowSession} disabled={applying}>
              اجازه برای این نشست
            </V18Button>
          ) : null}
          {standingEligible ? (
            <V18Button size="sm" variant="soft" aria-describedby={disclosureId} onClick={onAllowStanding} disabled={applying}>
              اجازهٔ ماندگار
            </V18Button>
          ) : null}
          <V18Button size="sm" variant="ghost" onClick={onDismiss} disabled={applying}>
            رد
          </V18Button>
        </div>
      )}
      {standingEligible ? (
        <p dir="rtl" className={styles.disclosure}>
          {!terminal ? (
            <span id={disclosureId} className={styles.disclosureText}>
              با اجازهٔ ماندگار، دستیار همین حالا برای اجرای این پیشنهاد تلاش می‌کند و از این پس
              همهٔ تغییرات مجاز وضعیت همهٔ وظیفه‌ها را برای شما در {standingScope.locationId === null
                ? "کل این کسب‌وکار (همهٔ شعبه‌ها)" : <>شعبهٔ <bdi>{standingScope.name}</bdi></>} بدون تأیید دوباره انجام می‌دهد.
              این اجازه شامل تغییر مسئول یا سایر فیلدها نیست و بدون تاریخ انقضا تا زمان لغو معتبر است.
            </span>
          ) : null}
          <Link className={styles.disclosureLink} href={settingsTabHref("ai-consents")}>
            مشاهده و لغو اجازه‌های ماندگار در تنظیمات
          </Link>
        </p>
      ) : null}
    </div>
  );
}
