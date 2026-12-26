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
  processing: "نتیجه هنوز مشخص نیست؛ دوباره اجرا نکنید.",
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

export function AiPlanCard({
  plan, canApply = true, busy = false,
}: { plan: ProposedPlan; canApply?: boolean; busy?: boolean }) {
  const headingId = useId();
  const [results, setResults] = useState<Record<string, StepOutcome | undefined>>({});
  const [running, setRunning] = useState<{ auditId: string; decision: StepDecision } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const lock = useRef(false);
  const outcomes = plan.steps.map((step) => stepOutcome(step, results[step.auditId]));
  const statusesById = new Map(plan.steps.map((step, index) => [step.id, outcomes[index].status]));
  const nextIndex = outcomes.findIndex(({ status }) => !isResolved(status));
  const resuming = nextIndex >= 0 && outcomes.slice(0, nextIndex).some(({ status }) => status === "failed");

  function unmetDependencies(step: PlanStep) {
    return (step.dependsOn ?? []).filter((id) => statusesById.get(id) !== "applied");
  }

  async function decide(index: number, decision: StepDecision, trigger: HTMLButtonElement, fromKeyboard: boolean) {
    const step = plan.steps[index];
    if (!canApply || busy || lock.current || index !== nextIndex || outcomes[index].status !== "proposed" || !step.auditId) return;
    if (decision === "apply" && (unmetDependencies(step).length > 0 || !hasRequiredBinding(step))) return;

    const heading = fromKeyboard ? trigger.closest("li")?.querySelector("h4") : null;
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
    // A disabled button may already have lost focus. Don't pull focus back if
    // the user moved elsewhere while the request was pending.
    if (heading && (document.activeElement === trigger || document.activeElement === document.body)) heading.focus();
    setAnnouncement(`گام ${toPersianDigits(step.id)}: ${STATUS_COPY[confirmed.status]}`);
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
        {!canApply ? "امکان تأیید یا رد این گام‌ها را ندارید."
          : busy ? "در انتظار پایان درخواست فعلی گفتگو هستیم؛ پس از آن می‌توانید گام بعدی را تأیید یا رد کنید."
          : "هر گام را جداگانه بررسی کنید؛ هیچ گامی خودکار اجرا نمی‌شود."}
      </p>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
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
          const failedDeps = deps.filter((id) => statusesById.get(id) === "failed" || statusesById.get(id) === "dismissed");
          const isBlocked = status === "proposed" && (failedDeps.length > 0 || (isNext ? deps.length > 0 : outcomes[nextIndex]?.status !== "proposed"));
          const mustReload = !runningDecision && (status === "uncertain" || status === "unavailable" || status === "applied_unrecorded" || status === "processing");
          const canonicalLabel = actionLabel(proposedAction.type);
          const approveLabel = resuming && isNext ? `تأیید و ادامه با گام ${number}` : `تأیید و اجرای گام ${number}`;
          const skipLabel = `رد گام ${number}`;
          const copy = runningDecision === "skip" ? "در حال رد گام…"
            : runningDecision === "apply" ? "در حال اجرا…"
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
                <h4 tabIndex={-1} className="min-w-0 wrap-anywhere font-semibold text-foreground">
                  گام {number}: {proposedAction.title || canonicalLabel}
                </h4>
                <div className="flex min-w-0 flex-wrap gap-1">
                  <StatusBadge tone={step.riskTier === "high" ? "active" : "neutral"}>
                    {step.riskTier === "high" ? "ریسک بالا · تأیید جداگانه" : "ریسک عادی"}
                  </StatusBadge>
                  <span role="status" aria-live="off">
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
                  {failedDeps.length > 0
                    ? `گام‌های پیش‌نیاز (${failedDeps.map(toPersianDigits).join("، ")}) ناموفق یا رد شده‌اند. برای ادامهٔ برنامه، این گام را وقتی نوبتش رسید رد کنید.`
                    : `تا اجرای گام‌های پیش‌نیاز (${deps.map(toPersianDigits).join("، ")}) نمی‌توانید این گام را تأیید کنید.`}
                </p>
              ) : null}
              {mustReload || detail || (isNext && status === "reverted") ? (
                <p role="alert" className="mt-2 wrap-anywhere text-xs leading-relaxed text-muted-foreground">
                  {detail ? `${detail} ` : null}
                  {mustReload ? RELOAD_COPY : null}
                  {isNext && status === "reverted" ? "این گام برگردانده شده و ادامهٔ برنامه ممکن نیست." : null}
                </p>
              ) : null}
              {status === "proposed" ? <StepTargets action={proposedAction} /> : null}
              {canApprove ? (
                <div className="mt-2 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">داده‌های دقیق برای تأیید</p>
                  {payload}
                </div>
              ) : (
                <details className="mt-2 rounded-lg bg-background/70 px-2 py-1.5 text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none">داده‌های دقیق گام {number}</summary>
                  {payload}
                </details>
              )}
              {canDecide ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {canApprove ? (
                    <Button type="button" size="sm" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={busy || Boolean(running)} onClick={(event) => void decide(index, "apply", event.currentTarget, event.detail === 0)}>
                      <CheckIcon aria-hidden="true" />
                      {runningDecision === "apply" ? "در حال اجرا…" : approveLabel}
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={busy || Boolean(running)} onClick={(event) => void decide(index, "skip", event.currentTarget, event.detail === 0)}>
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

function StepTargets({ action }: { action: PlanStep["proposedAction"] }) {
  const { payload } = action;
  const target = payload.target;
  const candidates = [
    ...Object.entries(payload),
    ...(target && typeof target === "object" && !Array.isArray(target) ? Object.entries(target) : []),
  ];
  const identities = candidates.flatMap(([field, value]) => {
    if (!/^(?:id|ids|name|title|[a-z][A-Za-z0-9]*(?:Ids?|Name|Title))$/.test(field)) return [];
    return (Array.isArray(value) ? value : [value]).flatMap((entry: unknown) =>
      (typeof entry === "string" && entry.trim()) || typeof entry === "number" ? [{ field, value: String(entry) }] : [],
    );
  });
  // Related IDs (branch, account, etc.) do not tell us how many records change.
  const singleTask = (action.type === "task.status" || action.type === "task.update")
    && typeof payload.taskId === "string" && Boolean(payload.taskId.trim());
  return (
    <div className="mt-2 text-xs leading-relaxed text-muted-foreground">
      <p className="font-medium">نام‌ها و شناسه‌های موجود در داده‌های این گام</p>
      {identities.length ? (
        <ul className="list-disc ps-4">
          {identities.map(({ field, value }, index) => (
            <li key={index} className="wrap-anywhere"><bdi dir="ltr">{field}</bdi>: <bdi dir="auto">{value}</bdi></li>
          ))}
        </ul>
      ) : <p>نام یا شناسه‌ای در داده‌های این گام مشخص نشده است.</p>}
      <p>{singleTask ? "تعداد رکوردهای هدف: ۱" : "تعداد رکوردهای تحت تأثیر مشخص نیست."}</p>
    </div>
  );
}

function hasRequiredBinding(step: PlanStep) {
  return /^[0-9a-f]{64}$/.test(step.payloadHash);
}
