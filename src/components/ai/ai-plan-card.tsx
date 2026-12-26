"use client";

import { useId, useRef, useState } from "react";
import { CheckIcon, SparklesIcon, XIcon } from "lucide-react";
import { StatusBadge } from "@/app/dashboard/page-chrome";
import { Button } from "@/components/ui/button";
import { actionLabel } from "@/lib/ai";
import type { AiActionAuditStatus } from "@/lib/ai-action-audit";
import type { ProposedPlan } from "@/lib/ai-plan-shared";
import { toPersianDigits } from "@/lib/digits";
import { applyProposalRequest } from "./apply-proposal";

type PlanStep = ProposedPlan["steps"][number];
type StepStatus = AiActionAuditStatus | "unavailable" | "uncertain" | "applied_unrecorded";
type StepOutcome = { status: StepStatus; detail?: string };
type StepDecision = "apply" | "skip";

const STATUS_COPY: Record<StepStatus, string> = {
  proposed: "در انتظار بررسی",
  processing: "در حال اجرا…",
  applied: "اجرا شد",
  failed: "اجرا ناموفق بود",
  dismissed: "رد شد و اجرا نشد",
  reverted: "برگردانده شد",
  unavailable: "وضعیت در دسترس نیست",
  uncertain: "نتیجه تأیید نشد",
  applied_unrecorded: "اجرا شد؛ ثبت ممیزی تأیید نشد",
};

const RELOAD_COPY = "پیش از ادامه، گفتگو را دوباره بارگیری و وضعیت این گام را بررسی کنید.";

function isResolved(status: StepStatus) {
  return status === "applied" || status === "dismissed" || status === "failed";
}

function stepOutcome(step: PlanStep, local?: StepOutcome): StepOutcome {
  if (step.status === null) return { status: "unavailable" };
  if (step.status && (isResolved(step.status) || step.status === "reverted")) {
    return local?.status === step.status ? local : { status: step.status };
  }
  return local ?? { status: step.status ?? "proposed" };
}

export function AiPlanCard({ plan, canApply = true }: { plan: ProposedPlan; canApply?: boolean }) {
  const headingId = useId();
  const [results, setResults] = useState<Record<string, StepOutcome | undefined>>({});
  const [running, setRunning] = useState<{ auditId: string; decision: StepDecision } | null>(null);
  const lock = useRef(false);
  const outcomes = plan.steps.map((step) => stepOutcome(step, results[step.auditId]));
  const statusesById = new Map(plan.steps.map((step, index) => [step.id, outcomes[index].status]));
  const nextIndex = outcomes.findIndex(({ status }) => !isResolved(status));
  const resuming = nextIndex >= 0 && outcomes.slice(0, nextIndex).some(({ status }) => status === "failed");

  function unmetDependencies(step: PlanStep) {
    return (step.dependsOn ?? []).filter((id) => statusesById.get(id) !== "applied");
  }

  async function decide(index: number, decision: StepDecision) {
    const step = plan.steps[index];
    if (!canApply || lock.current || index !== nextIndex || outcomes[index].status !== "proposed" || !step.auditId) return;
    if (decision === "apply" && (unmetDependencies(step).length > 0 || !hasRequiredBinding(step))) return;

    lock.current = true;
    setRunning({ auditId: step.auditId, decision });
    let confirmed: StepOutcome;
    try {
      if (decision === "skip") {
        const response = await fetch("/api/ai/action-audit", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: step.auditId, status: "dismissed" }),
        });
        const data = await response.json().catch(() => null) as { ok?: unknown } | null;
        confirmed = response.ok && !response.redirected && data?.ok === true
          ? { status: "dismissed" }
          : { status: "uncertain", detail: "رد این گام تأیید نشد." };
      } else {
        // Omitting session/standing approval is the existing explicit one-time approval path.
        const result = await applyProposalRequest(step.proposedAction, step.auditId, undefined, step.payloadHash, { verifyOutcome: true });
        confirmed = result.ok
          ? { status: result.auditPersisted ? "applied" : "applied_unrecorded" }
          : { status: result.auditStatus && result.auditStatus !== "proposed" ? result.auditStatus : "uncertain", detail: result.detail };
      }
    } catch {
      confirmed = { status: "uncertain", detail: "در ارتباط با سرور مشکلی پیش آمد." };
    }
    setResults((current) => ({ ...current, [step.auditId]: confirmed }));
    setRunning(null);
    lock.current = false;
  }

  return (
    <section dir="rtl" aria-labelledby={headingId} className="w-full min-w-0 max-w-full rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm">
      <h3 id={headingId} className="flex items-start gap-1.5 font-semibold text-primary">
        <SparklesIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{plan.title}</span>
      </h3>
      {plan.summary ? <p className="mt-1 wrap-anywhere text-foreground/90">{plan.summary}</p> : null}
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        {canApply ? "هر گام را جداگانه بررسی کنید؛ هیچ گامی خودکار اجرا نمی‌شود." : "امکان تأیید یا رد این گام‌ها را ندارید."}
      </p>
      <ol role="list" aria-label="گام‌های برنامه" className="mt-3 space-y-2">
        {plan.steps.map((step, index) => {
          const { proposedAction } = step;
          const { status, detail } = outcomes[index];
          const number = toPersianDigits(step.id);
          const runningDecision = running?.auditId === step.auditId ? running.decision : null;
          const deps = unmetDependencies(step);
          const isNext = index === nextIndex;
          const canDecide = canApply && isNext && status === "proposed" && Boolean(step.auditId);
          const canApprove = canDecide && deps.length === 0 && hasRequiredBinding(step);
          const isBlocked = status === "proposed" && (isNext ? deps.length > 0 : outcomes[nextIndex]?.status !== "proposed");
          const mustReload = status === "uncertain" || status === "unavailable" || status === "applied_unrecorded" || status === "processing";
          const canonicalLabel = actionLabel(proposedAction.type);
          const approveLabel = resuming && isNext ? `تأیید و ادامه با گام ${number}` : `تأیید و اجرای گام ${number}`;
          const skipLabel = `رد گام ${number}`;
          const copy = runningDecision === "skip" ? "در حال رد گام…"
            : runningDecision === "apply" ? STATUS_COPY.processing
            : isBlocked ? "مسدود" : status === "proposed" && !isNext ? "در انتظار گام قبلی" : STATUS_COPY[status];
          const payload = (
            <pre dir="ltr" tabIndex={0} role="region" aria-label={`داده‌های گام ${number}`}
              className="min-w-0 max-h-40 overflow-y-auto rounded-lg bg-background/70 p-2 text-left text-xs whitespace-pre-wrap wrap-anywhere">
              {JSON.stringify(proposedAction.payload, null, 2)}
            </pre>
          );
          return (
            <li key={step.auditId} className="min-w-0 rounded-lg border border-border bg-background/70 p-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h4 className="min-w-0 wrap-anywhere font-semibold text-foreground">
                  گام {number}: {proposedAction.title || canonicalLabel}
                </h4>
                <div className="flex min-w-0 flex-wrap gap-1">
                  <StatusBadge tone={step.riskTier === "high" ? "active" : "neutral"}>
                    {step.riskTier === "high" ? "ریسک بالا · تأیید جداگانه" : "ریسک عادی"}
                  </StatusBadge>
                  <span role="status">
                    <StatusBadge tone={status === "applied" ? "positive" : status === "failed" || status === "uncertain" ? "danger" : "neutral"}>
                      {copy}
                    </StatusBadge>
                  </span>
                </div>
              </div>
              {proposedAction.title && proposedAction.title !== canonicalLabel ? (
                <p className="mt-1 wrap-anywhere text-xs text-muted-foreground">عملیات: {canonicalLabel}</p>
              ) : null}
              {proposedAction.summary ? <p className="mt-1 wrap-anywhere text-foreground/90">{proposedAction.summary}</p> : null}
              {step.evidence?.length ? (
                <div className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  <p className="font-medium">شواهد</p>
                  <ul className="list-disc ps-4">
                    {step.evidence.map(({ label }, evidenceIndex) => <li key={evidenceIndex} className="wrap-anywhere">{label}</li>)}
                  </ul>
                </div>
              ) : null}
              {deps.length > 0 && status === "proposed" ? (
                <p className="mt-2 wrap-anywhere text-xs text-muted-foreground">
                  تا اجرای گام‌های پیش‌نیاز ({deps.map(toPersianDigits).join("، ")}) نمی‌توانید این گام را تأیید کنید.
                </p>
              ) : null}
              {mustReload || detail || (isNext && status === "reverted") ? (
                <p role="alert" className="mt-2 wrap-anywhere text-xs leading-relaxed text-muted-foreground">
                  {detail ? `${detail} ` : null}
                  {mustReload ? RELOAD_COPY : null}
                  {isNext && status === "reverted" ? "این گام برگردانده شده و ادامهٔ برنامه ممکن نیست." : null}
                </p>
              ) : null}
              {canApprove ? (
                <div className="mt-2 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">داده‌های دقیق برای تأیید</p>
                  {payload}
                </div>
              ) : (
                <details className="mt-2 rounded-lg bg-background/70 px-2 py-1.5 text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none">داده‌های دقیق این گام</summary>
                  {payload}
                </details>
              )}
              {canDecide ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {canApprove ? (
                    <Button type="button" size="sm" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={Boolean(running)} onClick={() => void decide(index, "apply")}>
                      <CheckIcon aria-hidden="true" />
                      {runningDecision === "apply" ? "در حال اجرا…" : approveLabel}
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={Boolean(running)} onClick={() => void decide(index, "skip")}>
                    <XIcon aria-hidden="true" />
                    {runningDecision === "skip" ? "در حال رد گام…" : skipLabel}
                  </Button>
                </div>
              ) : null}
              {canApply && isNext && status === "proposed" && (!step.auditId || !hasRequiredBinding(step)) ? (
                <p role="alert" className="mt-2 wrap-anywhere text-xs text-muted-foreground">
                  اطلاعات لازم برای تأیید امن این گام در دسترس نیست. {RELOAD_COPY}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function hasRequiredBinding(step: PlanStep) {
  return /^[0-9a-f]{64}$/.test(step.payloadHash);
}
