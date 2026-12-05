"use client";

/**
 * The dashboard's AI dock.
 *
 * It is not a second assistant: it reads and writes the one chat instance the
 * root `PersistentTenantAiProvider` already owns, so a conversation started
 * from this dock stays in the same thread when the member opens the assistant
 * beside another app page. The dock only supplies the dashboard presentation
 * (one-line composer, in-flow transcript, full-width view) and the current
 * app focus so the assistant's tools are pointed at the same scope as the
 * cards above it.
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
import {
  DASHBOARD_SCOPE_LABELS,
  isDashboardScope,
  type DashboardScope,
} from "@/lib/dashboard-home-shared";
import styles from "./dashboard-home.module.css";

interface ConversationSummary {
  id: string;
  title?: string | null;
  updatedAt?: string | null;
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

export function GlobalAiDock() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [scope, setScope] = useState<DashboardScope>(() => scopeForPath(pathname));
  const chat = usePersistentTenantAiChat();
  const initialHandled = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ConversationSummary[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const greeted = useRef(false);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const dockInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatRef = useRef(chat);
  chatRef.current = chat;

  useEffect(() => {
    if (!chat || greeted.current) return;
    greeted.current = true;
    chat.ensureGreeting();
  }, [chat]);

  useEffect(() => {
    if (!chat || initialHandled.current) return;
    initialHandled.current = true;
    const ctx = searchParams.get("ctx");
    const conversation = searchParams.get("conversation");
    if (ctx) {
      chat.setInput(ctx);
      setExpanded(true);
      window.requestAnimationFrame(() => dockInputRef.current?.focus());
      return;
    }
    if (conversation) {
      void chat.loadConversation(conversation).then((meta) => {
        if (meta) setExpanded(true);
      });
    }
  }, [chat, searchParams]);

  // Shell controls (top bar search, sidebar history) and the reference's
  // Ctrl/Cmd+K shortcut all open THIS dock — never a second chat surface.
  useEffect(() => {
    const focusDock = () => {
      setExpanded(true);
      window.requestAnimationFrame(() => dockInputRef.current?.focus());
    };
    const openHistory = () => {
      setExpanded(true);
      setHistoryOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      event.preventDefault();
      focusDock();
    };
    window.addEventListener(DASHBOARD_FOCUS_EVENT, focusDock);
    window.addEventListener(DASHBOARD_HISTORY_EVENT, openHistory);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(DASHBOARD_FOCUS_EVENT, focusDock);
      window.removeEventListener(DASHBOARD_HISTORY_EVENT, openHistory);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // The dashboard's scope is the assistant's tool-routing hint. It is reset
  // when the page unmounts so another page does not inherit this filter.
  useEffect(() => {
    if (!chat) return;
    chat.setRequestAppFocus(scope === "all" ? "all" : scope);
  }, [chat, scope]);

  useEffect(() => () => {
    chatRef.current?.setRequestAppFocus("all");
  }, []);

  useEffect(() => {
    setScope(scopeForPath(pathname));
  }, [pathname]);

  useEffect(() => {
    const onScope = (event: Event) => {
      const next = (event as CustomEvent<{ scope?: unknown }>).detail?.scope;
      if (isDashboardScope(next)) setScope(next);
    };
    const onAsk = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof text !== "string" || !text.trim() || !chat) return;
      chat.setRequestAppFocus(scope === "all" ? "all" : scope);
      void chat.sendMessage(text);
      setExpanded(true);
    };
    window.addEventListener(AI_SCOPE_EVENT, onScope);
    window.addEventListener(AI_ASK_EVENT, onAsk);
    return () => {
      window.removeEventListener(AI_SCOPE_EVENT, onScope);
      window.removeEventListener(AI_ASK_EVENT, onAsk);
    };
  }, [chat, scope]);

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
  const greetingOnly =
    !chat?.conversationId && messages.length === 1 && messages[0]?.role === "assistant";
  const visibleMessages = greetingOnly ? [] : messages;
  const mode = chat?.runtimeMode ?? "auto";
  const scopeLabel = DASHBOARD_SCOPE_LABELS[scope];
  const canSend = ready && !busy && Boolean(chat?.input.trim());

  function send() {
    if (!chat || !canSend) return;
    chat.setRequestAppFocus(scope === "all" ? "all" : scope);
    void chat.sendMessage();
    setExpanded(true);
  }

  function openHistory() {
    setHistoryOpen((current) => !current);
    setExpanded(true);
  }

  function openConversation(id: string) {
    if (!chat) return;
    void chat.loadConversation(id).then((meta) => {
      if (!meta) return;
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
  }

  const transcript = (
    <div className={styles.transcript} ref={transcriptRef} aria-live="polite">
      <div className={styles.transcriptHeader}>
        <span>✦ گفتگوی جاری · دستیار بیزامیز</span>
        {full ? (
          <button type="button" onClick={() => setFull(false)} aria-label="بستن نمای تمام‌عرض">
            ×
          </button>
        ) : null}
      </div>
      <div className={styles.messages} role="log" aria-relevant="additions text">
        {visibleMessages.length === 0 ? (
          <div className={styles.startBlock}>
            <strong>از داده‌های همین صفحه بپرسید</strong>
            <p>دستیار، فروش، مشتری، کمپین و کارهای همین داشبورد را می‌بیند.</p>
          </div>
        ) : (
          visibleMessages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              busy={busy}
              onApply={() => void chat?.applyProposal(message)}
              onDismiss={() => chat?.dismissProposal(message)}
              applying={chat?.applyingId === message.id}
            />
          ))
        )}
        {busy ? <span className={styles.streaming}>دستیار در حال پاسخ است…</span> : null}
      </div>
    </div>
  );

  const dockBody = (
    <>
      <div className={styles.dockTitle}>
        <SparklesIcon size={15} aria-hidden="true" />
        <span>دستیار بیزامیز</span>
        <small>· {scopeLabel} · دادهٔ همین صفحه</small>
        <button
          type="button"
          className={styles.dockCollapse}
          onClick={() => {
            setExpanded(false);
            setHistoryOpen(false);
            if (full) setFull(false);
          }}
          aria-label="جمع کردن کادر گفتگو"
        >
          جمع کردن ×
        </button>
      </div>
      <div className={styles.dockRow}>
        <span className={styles.dockLogo} aria-hidden="true">
          <SparklesIcon size={15} />
        </span>
        <textarea
          ref={dockInputRef}
          className={styles.dockTextarea}
          rows={1}
          value={chat?.input ?? ""}
          disabled={!ready}
          aria-label="پیام به دستیار بیزامیز"
          placeholder="دربارهٔ این صفحه بپرسید یا اقدام بعدی بخواهید…"
          onFocus={() => setExpanded(true)}
          onChange={(event) => chat?.setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setExpanded(false);
            }
          }}
        />
        <div className={styles.dockActions}>
          <button
            type="button"
            className={`${styles.dockAction} ${styles.dockSend}`}
            onClick={() => (busy ? chat?.cancelGeneration() : send())}
            disabled={!ready || (!busy && !canSend)}
            title={busy ? "توقف پاسخ" : "ارسال پیام"}
            aria-label={busy ? "توقف پاسخ" : "ارسال پیام"}
          >
            {busy ? <SquareIcon size={14} /> : <ArrowUpIcon size={17} />}
          </button>
          <button
            type="button"
            className={`${styles.dockAction} ${styles.dockFull}`}
            onClick={() => {
              setFull((current) => !current);
              setExpanded(true);
            }}
            title="نمایش گفتگوی تمام‌عرض"
            aria-label="نمایش گفتگوی تمام‌عرض"
          >
            <Maximize2Icon size={16} />
          </button>
          <button
            type="button"
            className={`${styles.dockAction} ${styles.dockMode}`}
            onClick={() => chat?.setRuntimeMode(nextMode(mode))}
            title="حالت پاسخ‌گویی"
            aria-label="حالت پاسخ‌گویی"
            disabled={!ready}
          >
            <ZapIcon size={13} />
            <span>{AI_MODE_LABELS[mode]}</span>
          </button>
          <button
            type="button"
            className={`${styles.dockAction} ${styles.dockHistory}`}
            onClick={openHistory}
            title="گفتگوهای قبلی"
            aria-label="گفتگوهای قبلی"
          >
            <HistoryIcon size={15} />
            <span className={styles.dockActionLabel}>گفتگوها</span>
          </button>
          <button
            type="button"
            className={`${styles.dockAction} ${styles.dockNew}`}
            onClick={newConversation}
            title="گفتگوی جدید"
            aria-label="گفتگوی جدید"
          >
            <PlusIcon size={15} />
            <span className={styles.dockActionLabel}>جدید</span>
          </button>
        </div>
      </div>
    </>
  );

  const historyPanel = historyOpen ? (
    <div className={styles.historyPopover} role="dialog" aria-label="گفتگوهای قبلی">
      <p className={styles.historyTitle}>گفتگوهای این حساب</p>
      {historyError ? <p className={styles.historyEmpty}>بازکردن تاریخچه ممکن نشد.</p> : null}
      {history === null ? <div className={styles.historySkeleton} aria-label="در حال خواندن تاریخچه" /> : null}
      {history && history.length === 0 && !historyError ? (
        <p className={styles.historyEmpty}>هنوز گفتگویی ثبت نشده است.</p>
      ) : null}
      {(history ?? []).map((item) => (
        <button
          key={item.id}
          type="button"
          className={styles.historyItem}
          onClick={() => openConversation(item.id)}
        >
          {item.title?.trim() || "گفتگوی بدون عنوان"}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <div className={styles.dockRoot}>
      {!full ? (
        <div
          className={`${styles.dockLayer} ${expanded ? styles.dockLayerExpanded : ""}`}
          aria-label="دستیار بیزامیز"
          role="region"
        >
          {expanded && visibleMessages.length > 0 ? transcript : null}
          {historyPanel}
          <div className={`${styles.dock} ${expanded ? styles.dockExpanded : ""}`}>{dockBody}</div>
          {!expanded ? <p className={styles.dockHint}>دستیار از داده‌های همین صفحه می‌خواند؛ تغییر بدون تأیید انجام نمی‌شود.</p> : null}
        </div>
      ) : null}

      {full ? (
        <section className={styles.fullOverlay} aria-label="گفتگوی تمام‌عرض دستیار">
          <header className={styles.fullHeader}>
            <div>
              <strong>✦ گفتگوی هوشمند بیزامیز</strong>
              <small>همان گفتگو و همان زمینهٔ صفحه · {scopeLabel}</small>
            </div>
            <button type="button" className={styles.button} onClick={() => setFull(false)}>
              <XIcon size={14} /> بازگشت به داشبورد
            </button>
          </header>
          <div className={styles.fullBody}>
            {historyPanel}
            {transcript}
          </div>
          <div className={styles.fullDock}>
            <div className={`${styles.dock} ${styles.dockExpanded}`}>{dockBody}</div>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function MessageRow({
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
    <article className={`${styles.message} ${isUser ? styles.messageUser : styles.messageAssistant}`}>
      <span className={styles.messageLabel}>{isUser ? "شما" : "✦ دستیار بیزامیز"}</span>
      <div className={styles.messageText}>
        {isUser ? (
          message.content
        ) : (
          <>
            <AiMarkdown content={message.content} />
            {proposal ? (
              <div className={styles.proposal}>
                <strong>{proposal.title}</strong>
                <p>{proposal.summary}</p>
                <div className={styles.proposalActions}>
                  <button
                    type="button"
                    className={`${styles.proposalButton} ${styles.proposalButtonFilled}`}
                    onClick={onApply}
                    disabled={applying || busy}
                  >
                    {applying ? "در حال اجرا…" : "تأیید و اجرا"}
                  </button>
                  <button type="button" className={styles.proposalButton} onClick={onDismiss} disabled={applying}>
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
