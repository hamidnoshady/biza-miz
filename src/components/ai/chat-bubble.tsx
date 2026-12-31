"use client";

/**
 * One chat bubble on the assistant's chat home (`/dashboard`), built from the
 * shared `useAiChat` core so the surface and its state can never drift.
 *
 * ChatGPT-style: the assistant speaks from the start side (the right, in
 * RTL) under a name and avatar, the user answers from the end side in a
 * soft-primary tinted bubble, and each bubble arrives with a GSAP entrance.
 * Radii and colours are the V18 hairline tokens (`--v18-radius-lg`, surface
 * and border variables), so the pair keeps clear contrast in light and dark.
 */
import { useRef } from "react";
import { AlertTriangleIcon, BotIcon, CheckIcon, CopyIcon, SquareIcon } from "lucide-react";
import { toast } from "sonner";
import { useGSAP } from "@gsap/react";
import { cn } from "@/lib/utils";
import { AiMarkdown } from "./ai-markdown";
import { AiProposalCard } from "./ai-proposal-card";
import { AiPlanCard } from "./ai-plan-card";
import { AiInputRequestCard } from "./ai-input-request-card";
import { GenUiBlocks } from "./genui-blocks";
import type { InputResponse } from "@/lib/ai-input-protocol";
import {
  animateBubbleIn,
  animateTypingDots,
  reducedMotion,
} from "./chat-animations";
import { toPersianDigits } from "@/lib/digits";
import type { AiChatMessage, AiMessageStatus } from "./use-ai-chat";

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${toPersianDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) return `${toPersianDigits(Math.round(bytes / 1024))} کیلوبایت`;
  return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(1)).replace(".", "٫")} مگابایت`;
}

/** Three dots, not a sentence — a chat says "typing", it does not narrate. */
export function TypingDots() {
  const ref = useRef<HTMLSpanElement>(null);
  useGSAP(
    () => {
      if (ref.current) animateTypingDots(ref.current);
    },
    { scope: ref },
  );
  return (
    <span
      ref={ref}
      className="inline-flex items-center gap-1 py-1"
      aria-label="در حال نوشتن"
    >
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          data-typing-dot
          className="size-1.5 bg-current opacity-60"
          style={{
            borderRadius: "var(--v18-radius-pill)",
            ...(reducedMotion() ? undefined : { animation: "none" }),
          }}
        />
      ))}
    </span>
  );
}

/**
 * Issue #812 §19 — how an unfinished reply is labelled. A stream that ended
 * without its terminal `done` event, or that the member stopped, keeps whatever
 * text arrived and is visibly marked rather than being passed off as a normal
 * complete answer. `undefined` (an older transcript) reads as complete.
 */
const STATUS_LABELS: Partial<Record<AiMessageStatus, { text: string; color: string; Icon: typeof AlertTriangleIcon }>> = {
  incomplete: {
    text: "پاسخ کامل نشد",
    color: "var(--v18-warn)",
    Icon: AlertTriangleIcon,
  },
  cancelled: {
    text: "پاسخ‌گویی متوقف شد",
    color: "var(--v18-muted)",
    Icon: SquareIcon,
  },
  error: {
    text: "پاسخ با خطا پایان یافت",
    color: "var(--v18-danger)",
    Icon: AlertTriangleIcon,
  },
};

interface ChatBubbleProps {
  message: AiChatMessage;
  busy: boolean;
  planBusy?: boolean;
  canPropose: boolean;
  applyingId?: string | null;
  /** Formats a Rial cost for the footer. Defaults to Toman display. */
  formatCost?: (rial: number) => string;
  applyProposal: (message: AiChatMessage) => void;
  allowSessionProposal?: (message: AiChatMessage) => void;
  allowStandingProposal?: (message: AiChatMessage) => void;
  revokeSessionProposal?: (message: AiChatMessage) => void;
  dismissProposal: (message: AiChatMessage) => void;
  /** Phase E — the structured input protocol's answer + dismiss handlers. */
  submitInputRequest?: (message: AiChatMessage, response: InputResponse) => void;
  dismissInputRequest?: (message: AiChatMessage) => void;
}

export function ChatBubble({
  message,
  busy,
  planBusy = busy,
  canPropose,
  applyingId,
  formatCost,
  applyProposal,
  allowSessionProposal,
  allowStandingProposal,
  revokeSessionProposal,
  dismissProposal,
  submitInputRequest,
  dismissInputRequest,
}: ChatBubbleProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const isUser = message.role === "user";
  const cost =
    formatCost ??
    ((rial: number) =>
      `${Math.round(rial / 10).toLocaleString("fa-IR")} تومان`);
  const time = message.createdAt
    ? new Date(message.createdAt).toLocaleTimeString("fa-IR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  useGSAP(
    () => {
      if (rowRef.current) animateBubbleIn(rowRef.current);
    },
    { scope: rowRef },
  );

  async function copyContent() {
    if (!message.content) return;
    try {
      await navigator.clipboard.writeText(message.content);
      toast.success("پاسخ کپی شد.");
    } catch {
      toast.error("کپی ممکن نشد.");
    }
  }

  return (
    <div
      ref={rowRef}
      className={cn(
        "flex min-w-0 gap-2",
        isUser ? "justify-end" : "justify-start",
      )}
    >
      {!isUser ? (
        <span
          aria-hidden="true"
          className={cn("mt-1 grid shrink-0 place-items-center motion-reduce:animate-none", busy && "animate-pulse")}
          style={{
            width: 34,
            height: 34,
            borderRadius: "var(--v18-radius)",
            background: "var(--v18-primary-soft)",
            color: "var(--v18-primary)",
            border: "1px solid var(--v18-primary-border)",
          }}
        >
          <BotIcon className="size-4" />
        </span>
      ) : null}

      <div
        className={cn(
          "group min-w-0 space-y-1.5",
          isUser ? "max-w-[85%]" : "max-w-[82%]",
        )}
      >
        {!isUser ? (
          <div className="flex items-center gap-2 px-1">
            <span className="text-[11px] font-semibold" style={{ color: "var(--v18-text)" }}>
              دستیار هوشمند
            </span>
            {time ? (
              <span className="text-[10px]" style={{ color: "var(--v18-muted)" }}>{time}</span>
            ) : null}
          </div>
        ) : null}

        <div
          className="min-w-0 overflow-hidden px-4 py-2.5 text-sm leading-7"
          style={
            isUser
              ? {
                  borderRadius: "var(--v18-radius-lg)",
                  background: "var(--v18-primary-soft)",
                  border: "1px solid var(--v18-primary-border)",
                  color: "var(--v18-text)",
                }
              : {
                  borderRadius: "var(--v18-radius-lg)",
                  background: "var(--v18-elevated)",
                  border: "1px solid var(--v18-border)",
                  color: "var(--v18-text)",
                }
          }
        >
          {isUser ? (
            <>
              {message.attachments?.length ? (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {message.attachments.map((attachment) =>
                    attachment.kind === "image" ? (
                      <img
                        key={attachment.id}
                        src={attachment.dataUrl}
                        alt={attachment.name}
                        className="h-20 w-auto max-w-full object-cover"
                        style={{ borderRadius: "var(--v18-radius)", border: "1px solid var(--v18-primary-border)" }}
                      />
                    ) : (
                      <span
                        key={attachment.id}
                        className="flex max-w-full items-center gap-1.5 px-2 py-1 text-[11px]"
                        style={{
                          borderRadius: "var(--v18-radius)",
                          background: "var(--v18-elevated)",
                          border: "1px solid var(--v18-border)",
                          color: "var(--v18-text)",
                        }}
                      >
                        <span className="font-black">{attachment.kind === "pdf" ? "پی‌دی‌اف" : attachment.kind === "office" ? "سند" : "متن"}</span>
                        <span className="truncate">{attachment.name}</span>
                      </span>
                    ),
                  )}
                </div>
              ) : null}
              <span className="whitespace-pre-wrap break-words">
                {message.content}
              </span>
            </>
          ) : message.content ? (
            <AiMarkdown content={message.content} />
          ) : (
            <TypingDots />
          )}
        </div>

        {/* Issue #1546 — while a multi-round turn is working, say what is
            happening. Server-labelled, `role="status"` so a screen reader
            announces each step, and RTL inherits from the page. Never shows an
            argument or a record. */}
        {!isUser && message.toolProgress ? (
          <p
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 px-1 text-[10px]"
            style={{ color: message.toolProgress.status === "failed" ? "var(--v18-warn)" : "var(--v18-muted)" }}
          >
            {message.toolProgress.status === "running" ? (
              // The design system uses a busy indicator, not a spinner: a quiet
              // pulsing dot beside the label.
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 animate-pulse bg-current motion-reduce:animate-none"
                style={{ borderRadius: "var(--v18-radius-pill)" }}
              />
            ) : null}
            <span className="truncate">{message.toolProgress.label}</span>
            <span aria-hidden="true">
              {message.toolProgress.status === "running"
                ? "…"
                : message.toolProgress.status === "completed"
                  ? "✓"
                  : "⚠️"}
            </span>
          </p>
        ) : null}

        {/* The charge, after the fact and in passing — never a gate in front
            of the reply. See sendMessage in use-ai-chat.ts. */}
        {!isUser &&
        typeof message.costRial === "number" &&
        message.costRial > 0 ? (
          <p className="px-1 text-[10px]" style={{ color: "var(--v18-muted)" }}>
            هزینهٔ این پاسخ: {cost(message.costRial)}
          </p>
        ) : null}

        {/* Issue #812 §19 — an unfinished reply says so, right under the text. */}
        {!isUser && message.status && STATUS_LABELS[message.status] ? (
          <p
            className="flex items-center gap-1 px-1 text-[10px]"
            style={{ color: STATUS_LABELS[message.status]!.color }}
          >
            {(() => {
              const { Icon } = STATUS_LABELS[message.status]!;
              return <Icon className="size-3" aria-hidden />;
            })()}
            {STATUS_LABELS[message.status]!.text}
          </p>
        ) : null}

        {!isUser && message.content && !busy ? (
          <div className="flex items-center gap-1 px-1 opacity-100 transition-opacity group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none sm:opacity-0">
            <button
              type="button"
              onClick={() => void copyContent()}
              aria-label="کپی پاسخ"
              title="کپی پاسخ"
              className="grid size-11 place-items-center transition-colors outline-none hover:bg-[var(--v18-hover)] focus-visible:ring-2 motion-reduce:transition-none"
              style={{ borderRadius: "var(--v18-radius)", color: "var(--v18-muted)" }}
            >
              <CopyIcon className="size-4" />
            </button>
            {message.applied ? (
              <span className="flex items-center gap-1 text-[10px]" style={{ color: "var(--v18-primary)" }}>
                <CheckIcon className="size-3" /> انجام شد
              </span>
            ) : null}
          </div>
        ) : null}

        {isUser && time ? (
          <p className="px-1 text-start text-[10px]" style={{ color: "var(--v18-muted)" }}>
            {time}
          </p>
        ) : null}

        {!isUser && message.genUi?.length ? <GenUiBlocks blocks={message.genUi} /> : null}

        {!isUser && canPropose && message.proposedPlan ? <AiPlanCard plan={message.proposedPlan} busy={planBusy} /> : null}

        {canPropose && message.proposal ? (
          <AiProposalCard
            proposal={message.proposal}
            applied={message.applied}
            status={message.proposalStatus}
            applying={applyingId === message.id}
            onApply={() => void applyProposal(message)}
            onAllowSession={allowSessionProposal ? () => allowSessionProposal(message) : undefined}
            standingScope={message.standingScope}
            onAllowStanding={message.auditId && allowStandingProposal ? () => allowStandingProposal(message) : undefined}
            onRevokeSession={revokeSessionProposal ? () => revokeSessionProposal(message) : undefined}
            onDismiss={() => dismissProposal(message)}
          />
        ) : null}

        {!isUser && message.inputRequest ? (
          <AiInputRequestCard
            spec={message.inputRequest.spec}
            answered={message.inputRequest.answered}
            dismissed={message.inputRequest.dismissed}
            busy={busy}
            onSubmit={(response) => submitInputRequest?.(message, response)}
            onDismiss={() => dismissInputRequest?.(message)}
          />
        ) : null}
      </div>
    </div>
  );
}
