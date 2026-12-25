"use client";

/**
 * V18 global AI dock.
 *
 * The conversation engine is unchanged: `usePersistentTenantAiChat` owns the
 * stream, tools, confirmations and history. This component only supplies the
 * V18 presentation and the reference's WAAPI FLIP morph between the collapsed
 * pill and the expanded composer.
 *
 * The command palette owns Ctrl/Cmd+K; this dock is opened by the dashboard
 * buttons and the `biza:dashboard:focus` / `biza:ai:ask` events, so the two
 * shortcuts cannot fight over the same chord.
 */

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ArrowUpIcon,
  HistoryIcon,
  Maximize2Icon,
  PlusIcon,
  SparklesIcon,
  SquareIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { AiMarkdown } from "@/components/ai/ai-markdown";
import { usePersistentTenantAiChat } from "@/components/ai/persistent-tenant-ai";
import type { AiChatMessage } from "@/components/ai/use-ai-chat";
import {
  AI_CHAT_MODES,
  AI_MODE_LABELS,
  type AiRuntimeMode,
} from "@/lib/ai-runtime-modes-shared";
import {
  AI_ASK_EVENT,
  AI_SCOPE_EVENT,
  DASHBOARD_FOCUS_EVENT,
  DASHBOARD_HISTORY_EVENT,
} from "@/lib/dashboard-events";
import { V18Skeleton } from "./v18-skeleton";
import { isDenseAssistantRoute } from "@/lib/assistant-dock";
import {
  DASHBOARD_SCOPE_LABELS,
  isDashboardScope,
  type DashboardScope,
} from "@/lib/dashboard-home-shared";

interface ConversationSummary {
  id: string;
  title?: string | null;
  updatedAt?: string | null;
  lastMessageAt?: string | null;
}

function nextMode(current: AiRuntimeMode): AiRuntimeMode {
  const index = AI_CHAT_MODES.indexOf(current as (typeof AI_CHAT_MODES)[number]);
  return AI_CHAT_MODES[(index + 1) % AI_CHAT_MODES.length] ?? "auto";
}

function scopeForPath(pathname: string): DashboardScope {
  if (pathname.startsWith("/accounting")) return "accounting";
  if (pathname.startsWith("/crm")) return "crm";
  if (pathname.startsWith("/growth")) return "growth";
  if (pathname.startsWith("/websites")) return "website";
  if (pathname.startsWith("/workspace")) return "workspace";
  return "all";
}

export function V18AiDock() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [scope, setScope] = useState<DashboardScope>(() => scopeForPath(pathname));
  const chat = usePersistentTenantAiChat();
  const handledLink = useRef<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [denseMinimized, setDenseMinimized] = useState(true);
  const denseRoute = isDenseAssistantRoute(pathname);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ConversationSummary[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const greeted = useRef(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLFormElement | null>(null);
  const dockInputRef = useRef<HTMLTextAreaElement | null>(null);
  const flipAnimation = useRef<Animation | null>(null);
  const chatRef = useRef(chat);
  chatRef.current = chat;

  useEffect(() => {
    if (!chat || greeted.current) return;
    greeted.current = true;
    chat.ensureGreeting();
  }, [chat]);

  // Reset before handling links so an explicit Ask Assistant navigation wins.
  useEffect(() => {
    setScope(scopeForPath(pathname));
    setDenseMinimized(true);
    handledLink.current = null;
  }, [pathname]);

  useEffect(() => {
    if (!chat) return;
    const ctx = searchParams.get("ctx");
    const conversation = searchParams.get("conversation");
    const key = ctx ? `ctx:${ctx}` : conversation ? `conversation:${conversation}` : null;
    if (!key) {
      handledLink.current = null;
      return;
    }
    if (handledLink.current === key) return;
    handledLink.current = key;
    if (ctx) {
      setDenseMinimized(false);
      chat.setInput(ctx);
      setExpanded(true);
      window.requestAnimationFrame(() => dockInputRef.current?.focus());
      return;
    }
    if (conversation) {
      void chat.loadConversation(conversation).then((meta) => {
        if (meta) {
          setDenseMinimized(false);
          setExpanded(true);
          setFull(true);
        }
      });
    }
  }, [chat, pathname, searchParams]);

  useEffect(() => {
    const focusDock = () => {
      setDenseMinimized(false);
      setExpanded(true);
      window.requestAnimationFrame(() => dockInputRef.current?.focus());
    };
    const openHistory = () => {
      setDenseMinimized(false);
      setExpanded(true);
      setHistoryOpen(true);
    };
    const onScope = (event: Event) => {
      const next = (event as CustomEvent<{ scope?: unknown }>).detail?.scope;
      if (isDashboardScope(next)) setScope(next);
    };
    const onAsk = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof text !== "string" || !text.trim() || !chat) return;
      chat.setRequestAppFocus(scope === "all" ? "all" : scope);
      setDenseMinimized(false);
      void chat.sendMessage(text);
      setExpanded(true);
    };
    window.addEventListener(DASHBOARD_FOCUS_EVENT, focusDock);
    window.addEventListener(DASHBOARD_HISTORY_EVENT, openHistory);
    window.addEventListener(AI_SCOPE_EVENT, onScope);
    window.addEventListener(AI_ASK_EVENT, onAsk);
    return () => {
      window.removeEventListener(DASHBOARD_FOCUS_EVENT, focusDock);
      window.removeEventListener(DASHBOARD_HISTORY_EVENT, openHistory);
      window.removeEventListener(AI_SCOPE_EVENT, onScope);
      window.removeEventListener(AI_ASK_EVENT, onAsk);
    };
  }, [chat, scope]);

  useEffect(() => {
    if (!chat) return;
    chat.setRequestAppFocus(scope === "all" ? "all" : scope);
  }, [chat, scope]);

  useEffect(
    () => () => {
      flipAnimation.current?.cancel();
      if (dockRef.current) {
        dockRef.current.style.overflow = "";
        dockRef.current.style.willChange = "";
      }
    },
    [],
  );

  useEffect(
    () => () => {
      chatRef.current?.setRequestAppFocus("all");
    },
    [],
  );

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1366px)");
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const node = transcriptRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [chat?.messages, full, expanded]);

  useEffect(() => {
    if (!historyOpen) return;
    const controller = new AbortController();
    setHistoryError("");
    fetch("/api/ai/conversations?limit=20&mode=dashboard", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as {
          conversations?: ConversationSummary[];
          message?: string;
        };
        if (!response.ok) throw new Error(data.message ?? "history_failed");
        setHistory(Array.isArray(data.conversations) ? data.conversations : []);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setHistory([]);
        setHistoryError(error instanceof Error ? error.message : "history_failed");
      });
    return () => controller.abort();
  }, [historyOpen]);

  const ready = Boolean(chat);
  const busy = chat?.busy ?? false;
  const messages = chat?.messages ?? [];
  const greetingOnly = !chat?.conversationId && messages.length === 1 && messages[0]?.role === "assistant";
  const visibleMessages = greetingOnly ? [] : messages;
  const mode = chat?.runtimeMode ?? "auto";
  const scopeLabel = DASHBOARD_SCOPE_LABELS[scope];
  const canSend = ready && !busy && Boolean(chat?.input.trim());
  const transcriptShown = !full && (expanded ? visibleMessages.length > 0 || historyOpen : false);

  function send() {
    if (!chat || !canSend) return;
    chat.setRequestAppFocus(scope === "all" ? "all" : scope);
    void chat.sendMessage();
    setExpanded(true);
    window.requestAnimationFrame(() => setAiDockOpen(true));
  }

  function setAiDockOpen(next: boolean) {
    if (!next && denseRoute && narrow) {
      setExpanded(false);
      setDenseMinimized(true);
      return;
    }
    const dock = dockRef.current;
    if (!dock) {
      setExpanded(next);
      return;
    }
    if (dock.classList.contains("is-open") === next) {
      setExpanded(next);
      return;
    }
    const reduced =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof dock.animate !== "function") {
      setExpanded(next);
      return;
    }

    const before = dock.getBoundingClientRect();
    const beforeStyle = getComputedStyle(dock);
    const fromRadius = beforeStyle.borderRadius;
    const fromPadding = beforeStyle.padding;
    flipAnimation.current?.cancel();
    // Clip for the whole morph, not only once the after-box is measured: the
    // collapsed row and the expanded composer have different content, and an
    // unclipped intermediate frame is what paints a second textarea/actions
    // row over the page.
    dock.style.overflow = "hidden";
    dock.style.willChange = "width, height, border-radius, padding";

    setExpanded(next);
    requestAnimationFrame(() => {
      const after = dock.getBoundingClientRect();
      const afterStyle = getComputedStyle(dock);
      const toRadius = afterStyle.borderRadius;
      const toPadding = afterStyle.padding;
      const animation = dock.animate(
        [
          {
            width: `${before.width}px`,
            height: `${before.height}px`,
            borderRadius: fromRadius,
            padding: fromPadding,
          },
          {
            width: `${after.width}px`,
            height: `${after.height}px`,
            borderRadius: toRadius,
            padding: toPadding,
          },
        ],
        { duration: next ? 300 : 230, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
      flipAnimation.current = animation;
      const cleanup = () => {
        dock.style.overflow = "";
        dock.style.willChange = "";
        flipAnimation.current = null;
      };
      animation.onfinish = cleanup;
      animation.oncancel = cleanup;
    });
  }

  function openHistory() {
    setHistoryOpen((current) => !current);
    setExpanded(true);
  }

  function openConversation(id: string) {
    if (!chat) return;
    void chat.loadConversation(id).then((meta) => {
      if (!meta) return;
      setDenseMinimized(false);
      setHistoryOpen(false);
      setExpanded(true);
      setFull(true);
    });
  }

  function newConversation() {
    if (!chat) return;
    chat.startNewConversation();
    setHistoryOpen(false);
    setExpanded(false);
    setFull(false);
    if (denseRoute && narrow) setDenseMinimized(true);
  }

  const historyPanel =
    historyOpen ? (
      <div className="v18-ai-history" aria-label="گفتگوهای قبلی">
        <p>گفتگوهای این حساب</p>
        {historyError ? (
          <p style={{ color: "var(--v18-danger)" }}>بازکردن تاریخچه ممکن نشد.</p>
        ) : null}
        {history === null ? <V18Skeleton style={{ height: 36, margin: 8 }} /> : null}
        {history && history.length === 0 && !historyError ? <p>هنوز گفتگویی ثبت نشده است.</p> : null}
        {(history ?? []).map((item) => (
          <button key={item.id} type="button" onClick={() => openConversation(item.id)}>
            {item.title?.trim() || "گفتگوی بدون عنوان"}
          </button>
        ))}
      </div>
    ) : null;

  const messagesView = (
    <div className="v18-ai-messages" ref={transcriptRef} role="log" aria-relevant="additions text">
      {historyPanel}
      {visibleMessages.length === 0 ? (
        <div className="v18-state-box" style={{ padding: "20px 12px" }}>
          <span className="v18-state-icon">
            <SparklesIcon size={18} aria-hidden="true" />
          </span>
          <strong>از داده‌های همین صفحه بپرسید</strong>
          <p>دستیار فروش، مشتری، کمپین و کارهای همین داشبورد را می‌بیند.</p>
        </div>
      ) : (
        visibleMessages.map((message) => (
          <V18Message
            key={message.id}
            message={message}
            busy={busy}
            onApply={() => void chat?.applyProposal(message)}
            onDismiss={() => chat?.dismissProposal(message)}
            applying={chat?.applyingId === message.id}
          />
        ))
      )}
      {busy ? <span className="v18-muted" style={{ fontSize: 11 }}>دستیار در حال پاسخ است…</span> : null}
    </div>
  );

  const composer = (
    <>
      <div className="v18-ai-top-wrap">
        <div className="v18-ai-top">
          <strong>
            ✦ دستیار هوشمند بیزامیز <span>· {scopeLabel}</span>
          </strong>
          <button
            type="button"
            className="v18-icon-btn is-ghost"
            onClick={() => setAiDockOpen(false)}
            aria-label="جمع کردن کادر گفتگو"
          >
            <XIcon size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="v18-ai-body">
        <span className="v18-ai-mark" aria-hidden="true">
          <SparklesIcon size={15} />
        </span>
        <textarea
          ref={dockInputRef}
          rows={1}
          value={chat?.input ?? ""}
          disabled={!ready}
          aria-label="پیام به دستیار"
          placeholder="از دستیار بپرسید یا اقدام بخواهید..."
          onFocus={() => {
            if (!expanded) setAiDockOpen(true);
          }}
          onChange={(event) => chat?.setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setAiDockOpen(false);
            }
          }}
        />
        <div className="v18-ai-actions">
          <button
            type="button"
            className="v18-ai-send"
            onClick={() => (busy ? chat?.cancelGeneration() : send())}
            disabled={!ready || (!busy && !canSend)}
            title={busy ? "توقف پاسخ" : "ارسال"}
            aria-label={busy ? "توقف پاسخ" : "ارسال پیام"}
          >
            {busy ? <SquareIcon size={14} /> : <ArrowUpIcon size={16} />}
          </button>
          <button
            type="button"
            className="v18-icon-btn is-ghost"
            onClick={() => {
              setFull((current) => !current);
              setExpanded(true);
            }}
            title="نمای تمام‌عرض"
            aria-label="نمای تمام‌عرض"
          >
            <Maximize2Icon size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="v18-icon-btn is-ghost v18-ai-open-only"
            onClick={newConversation}
            title="گفتگوی جدید"
            aria-label="گفتگوی جدید"
          >
            <PlusIcon size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="v18-ai-mode"
            onClick={() => chat?.setRuntimeMode(nextMode(mode))}
            title="حالت پاسخ‌گویی"
            aria-label="حالت پاسخ‌گویی"
            disabled={!ready}
          >
            <ZapIcon size={13} aria-hidden="true" />
            <span>{AI_MODE_LABELS[mode]}</span>
          </button>
          <button
            type="button"
            className="v18-ai-mode v18-ai-open-only"
            onClick={openHistory}
            title="تاریخچه گفتگو"
            aria-label="تاریخچه گفتگو"
          >
            <HistoryIcon size={13} aria-hidden="true" />
            <span>گفتگوها</span>
          </button>
        </div>
      </div>
    </>
  );

  if (denseRoute && narrow && denseMinimized && !full) {
    // A floating trigger still sits on top of the chart/search/settlement
    // surface at laptop width. Keep the engine mounted (for requests and the
    // sidebar history action) but contribute no floating element to the page.
    return null;
  }

  return (
    <>
      {!full ? (
        <div className={`v18-ai-transcript ${transcriptShown ? "is-shown" : ""} ${expanded ? "is-dock-open" : ""}`}>
          <header>
            <span>✦ گفتگوی جاری</span>
            <button
              type="button"
              className="v18-icon-btn is-ghost"
              onClick={() => {
                setHistoryOpen(false);
                setExpanded(false);
              }}
              aria-label="بستن رونوشت"
            >
              <XIcon size={15} aria-hidden="true" />
            </button>
          </header>
          {messagesView}
        </div>
      ) : null}

      <form
        ref={dockRef}
        className={`v18-ai-dock ${expanded ? "is-open" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {composer}
      </form>

      <section className={`v18-ai-full ${full ? "is-shown" : ""}`} aria-label="گفتگوی تمام‌عرض">
        <div className="v18-ai-full-inner">
          <header className="v18-ai-full-header">
            <div>
              <strong>✦ گفتگوی یکپارچه بیزامیز</strong>
              <p className="v18-muted" style={{ fontSize: 12.5 }}>
                تحلیل زنده و اقدام مرحله‌به‌مرحله · {scopeLabel}
              </p>
            </div>
            <button type="button" className="v18-btn" onClick={() => setFull(false)}>
              <ArrowUpIcon size={14} style={{ transform: "rotate(90deg)" }} aria-hidden="true" />
              بازگشت به صفحه
            </button>
          </header>
          {messagesView}
        </div>
      </section>
    </>
  );
}

function V18Message({
  message,
  busy,
  applying,
  onApply,
  onDismiss,
}: {
  message: AiChatMessage;
  busy: boolean;
  applying: boolean;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const isUser = message.role === "user";
  const proposal = message.proposal && (message.proposalStatus ?? "proposed") === "proposed" ? message.proposal : null;
  return (
    <article className={`v18-msg ${isUser ? "is-user" : "is-assistant"}`}>
      <div className="v18-msg-label">{isUser ? "شما" : "✦ دستیار بیزامیز"}</div>
      <div className="v18-msg-text">
        {isUser ? (
          message.content
        ) : (
          <>
            <AiMarkdown content={message.content} />
            {proposal ? (
              <div className="v18-proposal">
                <strong>{proposal.title}</strong>
                <p>{proposal.summary}</p>
                <div className="v18-proposal-actions">
                  <button
                    type="button"
                    className="v18-proposal-btn is-primary"
                    onClick={onApply}
                    disabled={applying || busy}
                  >
                    {applying ? "در حال اجرا…" : "تأیید و اجرا"}
                  </button>
                  <button type="button" className="v18-proposal-btn" onClick={onDismiss} disabled={applying}>
                    رد کردن
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </article>
  );
}
