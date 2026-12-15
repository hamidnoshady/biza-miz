"use client";

/**
 * GitHub #1586 — the setup wizard's inline assistant, rendered in the same
 * column BELOW the ordinary step form (never a sidebar/overlay/separate
 * wizard). It asks one missing question at a time, sends the answer to the
 * shared `/api/ai/chat` wizard runtime, and applies the server-sanitized field
 * patch live to the visible form through `onApplyPatch`.
 *
 * Nothing here performs a domain write. Step completion/save stays the form's
 * own canonical submit (`onConfirmedSave`), behind an explicit review + button.
 * Manual entry, Previous/Next and the whole wizard keep working if the AI is
 * unavailable, out of credit or hidden by the user.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronUpIcon, FileUpIcon, SendIcon, SparklesIcon } from "lucide-react";
import { cardClass } from "@/app/dashboard/page-chrome";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage, ErrorBox, inputClass } from "./ui";
import { toPersianDigits } from "@/lib/digits";
import type { WizardStep } from "@/lib/wizard-steps";
import {
  getSetupFieldSchema,
  nextSetupQuestion,
  optionsForField,
  pickPersistableValues,
  schemaField,
  setupStepComplete,
  validateSetupValues,
  type SetupFieldMeta,
  type SetupFieldSchema,
  type SetupSchemaContext,
} from "@/lib/setup-fields";
import {
  MAX_ATTACHMENT_OFFICE_BYTES,
  MAX_ATTACHMENT_PDF_BYTES,
  MAX_ATTACHMENT_TEXT_BYTES,
} from "@/lib/ai-attachment-limits";

interface DraftResponse {
  draft?: {
    step: string;
    revision: number;
    values: Record<string, unknown>;
    fieldMeta: Record<string, SetupFieldMeta>;
  };
  error?: string;
}

interface SetupPatchPayload {
  step: string;
  conflict?: boolean;
  accepted?: Record<string, unknown>;
  rejected?: { field: string; code: string }[];
  needsReview?: string[];
  summary?: string;
  draft?: {
    step: string;
    revision: number;
    values: Record<string, unknown>;
    fieldMeta: Record<string, SetupFieldMeta>;
  };
}

interface SetupStatePayload {
  step: string;
  revision: number;
  complete: boolean;
  nextQuestion: string | null;
  nextField: string | null;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: "streaming" | "complete" | "error";
}

interface PendingAttachment {
  id: string;
  name: string;
  dataUrl: string;
}

const GREETING =
  "سلام! من دستیار راه‌اندازی هستم. یک پرسش در هر نوبت می‌پرسم و پاسخ شما را در همان فیلدهای فرم بالا قرار می‌دهم. هیچ چیزی تا تأیید خودتان ذخیره نمی‌شود.";

const CHAT_ERRORS: Record<string, string> = {
  ai_credit_required: "اعتبار هوش مصنوعی کافی نیست؛ می‌توانید فرم را دستی تکمیل کنید.",
  ai_unavailable: "دستیار هوش مصنوعی در دسترس نیست؛ فرم را دستی تکمیل کنید.",
  feature_disabled: "دستیار هوشمند برای این کسب‌وکار فعال نیست؛ فرم را دستی تکمیل کنید.",
  ai_timeout: "پاسخ دستیار دیر رسید؛ دوباره تلاش کنید یا فرم را دستی پر کنید.",
  ai_network: "ارتباط با دستیار برقرار نشد؛ فرم را دستی تکمیل کنید.",
  ai_provider: "سرویس هوش مصنوعی پاسخ نداد؛ فرم را دستی تکمیل کنید.",
  draft_conflict: "پیش‌نویس از سوی شما یا زبانهٔ دیگری تغییر کرده است؛ ابتدا تعارض را بررسی کنید.",
};

const MAX_DOCUMENT_BYTES_LABEL = "۱۰ مگابایت";

const uid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()));

const EMPTY_SCHEMA_CONTEXT: SetupSchemaContext = {};

function provenanceLabel(source: SetupFieldMeta["source"] | undefined): string {
  if (source === "ai") return "دستیار";
  if (source === "upload") return "فایل";
  return "دستی";
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "بله" : "خیر";
  if (Array.isArray(value)) return value.join("، ");
  return String(value);
}

function displayError(code: string | undefined): string {
  const map: Record<string, string> = {
    unknown_field: "این فیلد در فرم وجود ندارد.",
    ai_not_allowed: "دستیار اجازهٔ پر کردن این فیلد را ندارد.",
    invalid_option: "مقدار انتخاب‌شده در فهرست مجاز نیست.",
    required: "این مقدار خالی است.",
    invalid_number: "عدد واردشده معتبر نیست.",
    out_of_range: "مقدار خارج از بازهٔ مجاز است.",
    invalid_email: "ایمیل معتبر نیست.",
    invalid_phone: "شمارهٔ تلفن معتبر نیست.",
    invalid_time: "ساعت باید به شکل HH:MM باشد.",
    field_too_long: "طول مقدار بیش از حد مجاز است.",
    invalid_patch: "پاسخ دستیار قابل اعمال نبود.",
  };
  return map[code ?? ""] ?? "مقدار پیشنهادی معتبر نبود.";
}

function errorTextFromPayload(payload: Record<string, unknown>): string {
  if (typeof payload.message === "string" && payload.message.trim()) return payload.message;
  const code = typeof payload.error === "string" ? payload.error : "";
  return CHAT_ERRORS[code] ?? "خطا در ارتباط با دستیار.";
}

export interface SetupInlineAssistantProps {
  step: WizardStep;
  values: Record<string, unknown>;
  fieldMeta?: Record<string, SetupFieldMeta>;
  onApplyPatch: (
    fields: Record<string, unknown>,
    fieldMeta: Record<string, SetupFieldMeta>,
  ) => void;
  /** The form's own canonical save+advance; called only after explicit confirm. */
  onConfirmedSave?: () => Promise<boolean>;
  schema?: SetupFieldSchema | null;
  schemaContext?: SetupSchemaContext;
  canSave?: boolean;
  saveLabel?: string;
  disabled?: boolean;
  className?: string;
  /** False for a step whose canonical draft is owned by another endpoint (app_setup). */
  persistDraft?: boolean;
  /** Extra trusted-shape fields merged into the wizard chat request body. */
  extraChatBody?: Record<string, unknown>;
}

export function SetupInlineAssistant({
  step,
  values,
  fieldMeta = {},
  onApplyPatch,
  onConfirmedSave,
  schema: schemaOverride,
  schemaContext = EMPTY_SCHEMA_CONTEXT,
  canSave = true,
  saveLabel = "تأیید و ذخیره و ادامه",
  disabled = false,
  className = "",
  persistDraft = true,
  extraChatBody,
}: SetupInlineAssistantProps) {
  const schema = useMemo(
    () => schemaOverride ?? getSetupFieldSchema(step),
    [schemaOverride, step],
  );
  const [hydrated, setHydrated] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: uid(), role: "assistant", content: GREETING, status: "complete" },
  ]);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [conflict, setConflict] = useState<DraftResponse["draft"] | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [savedNote, setSavedNote] = useState("");
  const revisionRef = useRef(0);
  const hydratedRef = useRef(false);
  const lastSavedRef = useRef<string>("");
  const skipNextSaveRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Restore the collapsed preference; a hidden assistant never blocks manual use.
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(`setup-assistant:hidden:${step}`) === "1");
    } catch {
      // storage can be unavailable in hardened desktop contexts
    }
  }, [step]);

  function toggleHidden(next: boolean) {
    setHidden(next);
    try {
      window.localStorage.setItem(`setup-assistant:hidden:${step}`, next ? "1" : "0");
    } catch {
      // preference is cosmetic; state still updates
    }
  }

  const persistable = useMemo(
    () => (schema ? pickPersistableValues(schema, values, schemaContext) : {}),
    [schema, values, schemaContext],
  );
  const persistableKey = useMemo(() => JSON.stringify(persistable), [persistable]);

  // Load the persisted draft once the page is ready; overlay its values on the
  // form. The newest revision and provenance are kept server-side.
  useEffect(() => {
    if (!schema) return;
    if (!persistDraft) {
      lastSavedRef.current = JSON.stringify(
        pickPersistableValues(schema, values, schemaContext),
      );
      hydratedRef.current = true;
      setHydrated(true);
      return;
    }
    let cancelled = false;
    hydratedRef.current = false;
    setHydrated(false);
    void api<DraftResponse>(`/api/setup/draft?step=${encodeURIComponent(step)}`)
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok && data.draft) {
          revisionRef.current = data.draft.revision;
          if (Object.keys(data.draft.values).length > 0) {
            skipNextSaveRef.current = true;
            onApplyPatch(data.draft.values, data.draft.fieldMeta ?? {});
          }
          lastSavedRef.current = JSON.stringify(
            schema ? pickPersistableValues(schema, { ...values, ...data.draft.values }, schemaContext) : {},
          );
        } else {
          lastSavedRef.current = JSON.stringify(
            schema ? pickPersistableValues(schema, values, schemaContext) : {},
          );
        }
        hydratedRef.current = true;
        setHydrated(true);
      })
      .catch(() => {
        if (cancelled) return;
        lastSavedRef.current = JSON.stringify(
          schema ? pickPersistableValues(schema, values, schemaContext) : {},
        );
        hydratedRef.current = true;
        setHydrated(true);
      });
    return () => {
      cancelled = true;
    };
    // `values` is deliberately read at hydration only; later changes are saved below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, schema, persistDraft]);

  const flushDraft = useCallback(
    async (patchOverride?: Record<string, unknown>): Promise<boolean> => {
      if (!schema || !persistDraft) return true;
      const patch = patchOverride ?? pickPersistableValues(schema, values, schemaContext);
      const key = JSON.stringify(patch);
      if (!patchOverride && key === lastSavedRef.current) return true;
      try {
        savingRef.current = true;
        const { ok, status, data } = await api<DraftResponse>(
          "/api/setup/draft",
          {
            method: "PUT",
            body: JSON.stringify({
              step,
              expectedRevision: revisionRef.current,
              patch,
              source: "manual",
            }),
          },
        );
        if (ok && data.draft) {
          revisionRef.current = data.draft.revision;
          lastSavedRef.current = key;
          setSyncError("");
          if (data.draft.fieldMeta) onApplyPatch({}, data.draft.fieldMeta);
          return true;
        }
        if (status === 409 && data.draft) {
          setConflict(data.draft);
          setSyncError("پیش‌نویس از زبانهٔ دیگری تغییر کرده است؛ یکی از نسخه‌ها را انتخاب کنید.");
          return false;
        }
        setSyncError("ذخیرهٔ پیش‌نویس ممکن نشد؛ فرم دستی همچنان کار می‌کند.");
        return false;
      } catch {
        setSyncError("ذخیرهٔ پیش‌نویس ممکن نشد؛ فرم دستی همچنان کار می‌کند.");
        return false;
      } finally {
        savingRef.current = false;
        if (pendingSaveRef.current) {
          pendingSaveRef.current = false;
          void flushDraft();
        }
      }
    },
    [schema, schemaContext, step, values, onApplyPatch, persistDraft],
  );

  // Autosave manual edits into the shared draft (debounced). AI and draft-load
  // patches were already persisted server-side, so they are skipped once.
  useEffect(() => {
    if (!schema || !hydrated || !persistDraft) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      lastSavedRef.current = persistableKey;
      return;
    }
    if (persistableKey === lastSavedRef.current) return;
    if (savingRef.current) {
      pendingSaveRef.current = true;
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void flushDraft();
    }, 450);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [persistableKey, hydrated, schema, flushDraft, persistDraft]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const next = useMemo(
    () => (schema ? nextSetupQuestion(schema, values, schemaContext) : null),
    [schema, values, schemaContext],
  );
  const validation = useMemo(
    () => (schema ? validateSetupValues(schema, values, schemaContext) : { ok: true, errors: {}, values: {} }),
    [schema, values, schemaContext],
  );
  const complete = useMemo(
    () => (schema ? setupStepComplete(schema, values, schemaContext) : true),
    [schema, values, schemaContext],
  );
  const manualOnlyMissing = useMemo(() => {
    if (!schema) return [];
    return Object.keys(validation.errors)
      .map((id) => schemaField(schema, id))
      .filter((field): field is NonNullable<typeof field> => Boolean(field))
      .filter((field) => field.aiFillable === false);
  }, [schema, validation.errors]);

  function focusField(fieldId: string) {
    if (typeof document === "undefined") return;
    const target = document.querySelector<HTMLElement>(`[data-setup-field="${fieldId}"]`);
    if (!target) return;
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    const focusable = target.matches("input,select,textarea,button")
      ? target
      : target.querySelector<HTMLElement>("input,select,textarea,button");
    focusable?.focus({ preventScroll: true });
  }

  async function addFiles(files: File[]) {
    setError("");
    const accepted: PendingAttachment[] = [];
    for (const file of files) {
      const ext = file.name.split(".").at(-1)?.toLowerCase() ?? "";
      const isPdf = file.type === "application/pdf" || ext === "pdf";
      const isText = ["text/plain", "text/csv", "text/markdown"].includes(file.type) || ["txt", "csv", "md"].includes(ext);
      const isOffice = ["docx", "xlsx"].includes(ext);
      if (!isPdf && !isText && !isOffice) {
        setError("این نوع فایل پشتیبانی نمی‌شود؛ PDF، Word (docx)، Excel (xlsx)، CSV یا متن UTF-8 انتخاب کنید.");
        continue;
      }
      const limit = isPdf ? MAX_ATTACHMENT_PDF_BYTES : isOffice ? MAX_ATTACHMENT_OFFICE_BYTES : MAX_ATTACHMENT_TEXT_BYTES;
      if (file.size > limit) {
        setError(`حجم فایل «${file.name}» بیش از ${MAX_DOCUMENT_BYTES_LABEL} یا سقف مجاز است.`);
        continue;
      }
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
          reader.readAsDataURL(file);
        });
        accepted.push({ id: uid(), name: file.name, dataUrl });
      } catch {
        setError(`خواندن فایل «${file.name}» ممکن نشد.`);
      }
    }
    if (accepted.length > 0) {
      setAttachments((current) => [...current, ...accepted].slice(0, 3));
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function sendAnswer() {
    const text = answer.trim();
    if ((!text && attachments.length === 0) || busy || !schema || disabled) return;
    setError("");
    setSavedNote("");
    // Flush any debounced manual edit first so the server's draft revision
    // matches what the user is looking at; a conflict stops the AI turn.
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const flushed = await flushDraft();
    if (!flushed) return;

    const userMessage: ChatMessage = {
      id: uid(),
      role: "user",
      content: text || "فایل پیوست بررسی شود.",
      status: "complete",
    };
    const replyId = uid();
    const history = [...messages, userMessage];
    setMessages([...history, { id: replyId, role: "assistant", content: "", status: "streaming" }]);
    setAnswer("");
    const outgoingAttachments = attachments;
    setAttachments([]);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let replyText = "";
    let donePayload: Record<string, unknown> | null = null;

    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        signal: controller.signal,
        body: JSON.stringify({
          mode: "wizard",
          currentStep: step,
          setupRevision: revisionRef.current,
          messages: history.map((message) => ({ role: message.role, content: message.content })),
          ...(outgoingAttachments.length
            ? { attachments: outgoingAttachments.map((item) => ({ dataUrl: item.dataUrl, name: item.name })) }
            : {}),
          allowActions: false,
          ...(extraChatBody ?? {}),
        }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (response.status === 409 && data.error === "draft_conflict" && data.draft) {
          setConflict(data.draft as DraftResponse["draft"]);
          throw new Error("پیش‌نویس از زبانهٔ دیگری تغییر کرده است؛ نسخهٔ درست را انتخاب کنید.");
        }
        throw new Error(errorTextFromPayload(data));
      }
      if (!response.body) throw new Error("پاسخ جریانی دستیار در دسترس نیست.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      const applyEvent = (block: string): boolean => {
        let event = "message";
        let data = "";
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data) return false;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return false;
        }
        if (event === "delta" && typeof payload.content === "string") {
          replyText += payload.content;
          setMessages((current) =>
            current.map((message) =>
              message.id === replyId ? { ...message, content: replyText, status: "streaming" } : message,
            ),
          );
          return false;
        }
        if (event === "reset") {
          replyText = "";
          return false;
        }
        if (event === "error") {
          throw new Error(errorTextFromPayload(payload));
        }
        if (event === "done") {
          donePayload = payload;
          if (typeof payload.content === "string" && payload.content.trim()) {
            replyText = payload.content;
          }
          return true;
        }
        return false;
      };
      try {
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            if (applyEvent(block)) {
              finished = true;
              break;
            }
          }
        }
        if (!finished && buffer) finished = applyEvent(buffer);
      } finally {
        reader.releaseLock();
      }
      if (!donePayload) {
        throw new Error("پاسخ دستیار کامل نشد؛ دوباره تلاش کنید یا فرم را دستی تکمیل کنید.");
      }
      const payload = donePayload as Record<string, unknown>;
      const patch = payload.setupPatch as SetupPatchPayload | null | undefined;
      const setupState = payload.setupState as SetupStatePayload | null | undefined;
      if (patch?.conflict && patch.draft) {
        setConflict(patch.draft);
        setError("این پاسخ قدیمی‌تر از آخرین تغییرات فرم است و اعمال نشد؛ ابتدا تعارض پیش‌نویس را بررسی کنید.");
      } else if (patch && patch.draft) {
        revisionRef.current = patch.draft.revision;
        const accepted = patch.accepted ?? {};
        if (Object.keys(accepted).length > 0) {
          skipNextSaveRef.current = true;
          lastSavedRef.current = JSON.stringify(
            schema ? pickPersistableValues(schema, patch.draft.values, schemaContext) : {},
          );
          onApplyPatch(patch.draft.values, patch.draft.fieldMeta ?? {});
          const firstField = Object.keys(accepted)[0];
          if (firstField) setTimeout(() => focusField(firstField), 60);
        }
        if (patch.rejected && patch.rejected.length > 0) {
          const detail = patch.rejected
            .map((item) => {
              const field = schemaField(schema, item.field);
              return `${field?.label ?? item.field}: ${displayError(item.code)}`;
            })
            .join("؛ ");
          setError(`بعضی بخش‌های پاسخ اعمال نشد — ${detail}`);
        }
      } else if (setupState && Number.isInteger(setupState.revision)) {
        // Keep the server revision if the turn only refreshed state.
        if (setupState.revision === revisionRef.current) {
          // no change
        }
      }
      const fallback =
        replyText.trim() ||
        patch?.summary ||
        (complete
          ? "اطلاعات این مرحله کامل است؛ لطفاً فرم بالا را بررسی و تأیید کنید."
          : "مقدار شما در فرم قرار گرفت.");
      setMessages((current) =>
        current.map((message) =>
          message.id === replyId
            ? { ...message, content: fallback, status: "complete" }
            : message,
        ),
      );
    } catch (caught) {
      const message =
        caught instanceof DOMException && caught.name === "AbortError"
          ? "پاسخ‌گویی متوقف شد."
          : caught instanceof Error
            ? caught.message
            : "ارتباط با دستیار برقرار نشد؛ فرم را دستی تکمیل کنید.";
      setError(message);
      setMessages((current) =>
        current.map((item) =>
          item.id === replyId
            ? { ...item, content: item.content || "⚠️ " + message, status: "error" }
            : item,
        ),
      );
      // Keep the user's answer/attachments so a failed turn can be retried,
      // while the ordinary form remains editable throughout.
      if (text) setAnswer(text);
      if (outgoingAttachments.length > 0) setAttachments(outgoingAttachments);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  }

  async function confirmSave() {
    if (!onConfirmedSave || confirming || busy) return;
    setError("");
    setSavedNote("");
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const flushed = await flushDraft();
    if (!flushed) return;
    setConfirming(true);
    try {
      const saved = await onConfirmedSave();
      if (!saved) return;
      setSavedNote("این مرحله با موفقیت ذخیره شد.");
      // The step is now persisted by its own canonical route; the draft has
      // served its purpose and must not resurrect later.
      if (persistDraft) {
        void fetch(`/api/setup/draft?step=${encodeURIComponent(step)}`, { method: "DELETE" }).catch(() => {});
      }
    } finally {
      setConfirming(false);
    }
  }

  async function loadConflictVersion() {
    if (!conflict) return;
    revisionRef.current = conflict.revision;
    skipNextSaveRef.current = true;
    onApplyPatch(conflict.values, conflict.fieldMeta ?? {});
    lastSavedRef.current = JSON.stringify(
      schema ? pickPersistableValues(schema, conflict.values, schemaContext) : {},
    );
    setConflict(null);
    setSyncError("");
  }

  async function keepMyVersion() {
    if (!conflict) return;
    revisionRef.current = conflict.revision;
    setConflict(null);
    setSyncError("");
    await flushDraft(pickPersistableValues(schema!, values, schemaContext));
  }

  if (!schema) return null;

  if (!hydrated) {
    return (
      <section
        aria-label="دستیار راه‌اندازی"
        aria-busy="true"
        className={`${cardClass} mt-6 p-4 sm:p-5 ${className}`}
        data-setup-assistant="inline"
        data-setup-step={step}
      >
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="در حال بارگذاری دستیار راه‌اندازی"
          className="space-y-3"
        >
          <Skeleton aria-hidden="true" className="h-9 w-44 rounded-xl" />
          <Skeleton aria-hidden="true" className="h-4 w-72 max-w-full" />
          <Skeleton aria-hidden="true" className="h-10 w-full rounded-lg" />
        </div>
      </section>
    );
  }

  if (hidden) {
    return (
      <div className={`mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-4 text-xs text-muted-foreground ${className}`}>
        <span>دستیار راه‌اندازی پنهان است؛ می‌توانید فرم را دستی تکمیل کنید.</span>
        <Button type="button" variant="outline" size="sm" onClick={() => toggleHidden(false)}>
          نمایش دستیار راه‌اندازی
        </Button>
      </div>
    );
  }

  const visibleFields = schema.fields.filter(
    (field) => field.persist !== false && (values[field.id] !== undefined || field.id in persistable),
  );
  const manualOnlyLabels = manualOnlyMissing.map((field) => field.label);

  return (
    <section
      aria-label="دستیار راه‌اندازی"
      className={`${cardClass} mt-6 p-4 sm:p-5 ${className}`}
      data-setup-assistant="inline"
      data-setup-step={step}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-xl bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
            <SparklesIcon className="size-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-semibold text-foreground">دستیار راه‌اندازی</p>
            <p className="text-xs text-muted-foreground">
              پاسخ‌ها فقط در فیلدهای همین فرم قرار می‌گیرند؛ ذخیره با تأیید شما انجام می‌شود.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => toggleHidden(true)}
          aria-label="پنهان‌کردن دستیار راه‌اندازی"
        >
          <ChevronUpIcon className="size-4" aria-hidden="true" />
          پنهان‌کردن
        </Button>
      </div>

      {syncError ? (
        <p role="status" className="mb-3 text-xs text-amber-800 dark:text-amber-200">
          {syncError}
        </p>
      ) : null}

      {conflict ? (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <p className="font-medium text-foreground">پیش‌نویس در زبانهٔ دیگری تغییر کرده است.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            برای جلوگیری از بازنویسی مقدارهای جدیدتر، یکی از دو نسخه را انتخاب کنید.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void loadConflictVersion()}>
              بارگذاری نسخهٔ جدیدتر
            </Button>
            <Button type="button" size="sm" onClick={() => void keepMyVersion()}>
              ذخیرهٔ نسخهٔ من
            </Button>
          </div>
        </div>
      ) : null}

      <div
        className="space-y-3"
        role="log"
        aria-live="polite"
        aria-label="گفت‌وگوی دستیار راه‌اندازی"
      >
        {messages.map((message) => (
          <div
            key={message.id}
            className={
              message.role === "user"
                ? "ms-auto w-fit max-w-[90%] rounded-xl bg-primary px-3 py-2 text-sm text-primary-foreground"
                : "w-fit max-w-[95%] rounded-xl bg-muted/70 px-3 py-2 text-sm leading-6 text-foreground"
            }
          >
            {message.content || "در حال پاسخ…"}
          </div>
        ))}
      </div>

      {error ? <ErrorBox>{error}</ErrorBox> : null}

      {complete ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10">
          <p className="text-sm font-semibold text-foreground">اطلاعات لازم این مرحله کامل است</p>
          <p className="mt-1 text-xs text-muted-foreground">
            پیش از ذخیره، مقدارهای زیر را بررسی کنید. هیچ چیزی تا زدن دکمهٔ تأیید ثبت نمی‌شود.
          </p>
          <ul className="mt-3 space-y-1.5 text-sm">
            {visibleFields.length === 0 ? (
              <li className="text-muted-foreground">مقدار الزامی برای این مرحله ثبت شده است.</li>
            ) : (
              visibleFields.map((field) => {
                const meta = fieldMeta[field.id];
                const fieldValue = values[field.id];
                return (
                  <li key={field.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">{field.label}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-medium text-foreground">
                        {formatValue(fieldValue)}
                      </span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        {provenanceLabel(meta?.source)}
                      </span>
                      {field.sensitive ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
                          حساس — نیازمند بررسی
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })
            )}
          </ul>
          {onConfirmedSave ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                onClick={() => void confirmSave()}
                disabled={!canSave || disabled || confirming || busy}
              >
                {confirming ? "در حال ذخیره…" : saveLabel}
              </Button>
              <span className="text-xs text-muted-foreground">
                همان مسیر ذخیرهٔ فرم دستی؛ با اعتبارسنجی سرور و ثبت پیشرفت مرحله.
              </span>
            </div>
          ) : null}
          {savedNote ? (
            <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
              {savedNote}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {next ? (
            <div className="rounded-xl border border-border bg-muted/30 p-3">
              <p className="text-sm font-medium text-foreground">{next.question}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{next.field.label}</span>
                {next.field.sensitive ? (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
                    حساس
                  </span>
                ) : null}
                {next.field.options || next.field.optionsKey ? (
                  <span>
                    گزینه‌ها:{" "}
                    {optionsForField(next.field, schemaContext)
                      .map((option) => option.label)
                      .join("، ")}
                  </span>
                ) : null}
              </div>
            </div>
          ) : manualOnlyLabels.length > 0 ? (
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
              {manualOnlyLabels.join("، ")} را مستقیم در فرم بالا وارد کنید؛ دستیار رمز یا پین را نمی‌پرسد و ذخیره نمی‌کند.
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
              چند فیلد اختیاری را می‌توانید دستی پر کنید یا درباره‌شان بپرسید.
            </div>
          )}

          {attachments.length > 0 ? (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {attachments.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-2 py-1">
                  <span className="truncate" dir="ltr">
                    {item.name}
                  </span>
                  <button
                    type="button"
                    className="text-destructive underline-offset-4 hover:underline"
                    onClick={() => setAttachments((current) => current.filter((x) => x.id !== item.id))}
                  >
                    حذف
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap items-start gap-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">پاسخ به دستیار راه‌اندازی</span>
              <input
                className={inputClass}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void sendAnswer();
                  }
                }}
                placeholder={next ? "پاسخ خود را این‌جا بنویسید…" : "مقدار یا پرسش خود را بنویسید…"}
                disabled={busy || disabled}
                aria-describedby={error ? "setup-assistant-error" : undefined}
              />
            </label>
            <input
              ref={fileInputRef}
              id={`setup-assistant-file-${step}`}
              type="file"
              className="sr-only"
              accept=".pdf,.txt,.csv,.md,.docx,.xlsx,application/pdf,text/plain,text/csv,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                if (files.length) void addFiles(files);
              }}
              disabled={busy || disabled}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || disabled}
              aria-label="پیوست فایل برای استخراج اطلاعات"
              title="پیوست فایل (PDF، Word، Excel، CSV یا متن)"
            >
              <FileUpIcon className="size-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              onClick={() => void sendAnswer()}
              disabled={busy || disabled || (!answer.trim() && attachments.length === 0)}
            >
              <SendIcon className="size-4" aria-hidden="true" />
              {busy ? "در حال ارسال…" : "ارسال پاسخ"}
            </Button>
          </div>
          <p className="text-[11px] leading-5 text-muted-foreground">
            فایل‌های متنی، PDF، Word و Excel برای پیش‌نمایش استخراج می‌شوند؛ نتیجه فقط در فرم قرار می‌گیرد و وارداتی انجام نمی‌شود.
            اگر دستیار در دسترس نباشد، می‌توانید همین فرم بالا را دستی تکمیل کنید.
          </p>
        </div>
      )}
    </section>
  );
}
