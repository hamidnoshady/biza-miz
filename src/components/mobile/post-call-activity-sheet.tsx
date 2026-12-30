"use client";

/**
 * Post-call CRM activity logger bottom sheet (`PostCallActivitySheet`) for the
 * Android TWA runtime and mobile CRM flows (issue #884).
 *
 * Automatically opens when the Android wrapper emits `crm.callEnded` over the
 * native bridge after a call genuinely finishes (`CALL_STATE_IDLE`), or can be
 * opened manually from CRM customer screens. Logs the call outcome, notes,
 * optional follow-up date, and optional assignee into the canonical
 * `POST /api/crm/activities` endpoint (`subject` / `body`) without recording
 * call audio or creating a parallel call database.
 */
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PhoneIncomingIcon, PhoneOutgoingIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNative } from "@/components/native/native-provider";
import {
  buildPostCallActivityPayload,
  POST_CALL_OUTCOME_LABELS,
  type PostCallOutcome,
} from "@/lib/native/capabilities-client";
import type { NativeCrmCallEndedEvent } from "@/lib/native/bridge-contract";
import { queueOwner, type QueueOwner } from "@/lib/native/queue-owner";
import { AppSheet } from "./app-sheet";

export interface PostCallActivitySheetProps {
  manualCall?: NativeCrmCallEndedEvent | null;
  onManualClose?: () => void;
  onLogged?: () => void;
}

const OUTCOME_KEYS = Object.keys(POST_CALL_OUTCOME_LABELS) as PostCallOutcome[];

export function PostCallActivitySheet({
  manualCall = null,
  onManualClose,
  onLogged,
}: PostCallActivitySheetProps) {
  const { onEvent, request, app, connection } = useNative();
  const [activeCall, setActiveCall] = useState<NativeCrmCallEndedEvent | null>(manualCall);
  const [callOwner, setCallOwner] = useState<QueueOwner | null>(null);
  const draft = useRef<{ owner: QueueOwner; call: NativeCrmCallEndedEvent } | null>(null);
  const [outcome, setOutcome] = useState<PostCallOutcome>("answered");
  const [note, setNote] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lookup = useRef({ revision: 0 });
  const manualSelection = useRef(manualCall);

  useLayoutEffect(() => {
    manualSelection.current = manualCall;
    if (manualCall) {
      // Invalidate pending native identity checks before displaying this customer.
      lookup.current.revision++;
      draft.current = null;
      setCallOwner(null);
      setNote("");
      setFollowUpDate("");
      setAssignedTo("");
      setOutcome("answered");
      setError(null);
      setActiveCall(manualCall);
    }
  }, [manualCall]);

  useEffect(() => {
    // Registration is checked against the shell's server-rendered membership.
    // Never use a caller ID cache or the incoming event to select the tenant.
    function bind() {
      const owner = queueOwner();
      if (owner && connection === "connected" && app?.capabilities.includes("crm.caller-id")) {
        void request("crm.callerId.status", { businessId: owner.businessId, bindCallEvents: true }).catch(() => undefined);
      }
    }
    function reset() {
      lookup.current.revision++;
      draft.current = null;
      setActiveCall(null);
      setCallOwner(null);
      setNote("");
      setFollowUpDate("");
      setAssignedTo("");
      setError(null);
      bind();
    }
    bind();
    window.addEventListener("biza:queue-owner-changed", reset);
    return () => window.removeEventListener("biza:queue-owner-changed", reset);
  }, [app, connection, request]);

  useEffect(() => {
    const pendingLookup = lookup.current;
    const unsubscribe = onEvent("crm.callEnded", (event) => {
      const owner = queueOwner();
      if (manualSelection.current || !owner || event.businessId !== owner.businessId) return;
      const received = ++lookup.current.revision;
      const pending = draft.current;
      setActiveCall(null);
      setCallOwner(null);
      setError(null);
      // A different tab can replace the cookie without updating this shell. Never
      // send phone details to the identity endpoint, or render on a failed check.
      void (async () => {
        let restored = false;
        try {
          const response = await fetch("/api/auth/me", { cache: "no-store" });
          if (!response.ok) return;
          const { user, session: liveSession } = await response.json();
          // Same-user/same-business cookie replacement must not render the old
          // call: require the live-validated employee session and registration.
          if (received !== lookup.current.revision || owner !== queueOwner() ||
            liveSession?.employeeSessionId !== owner.sessionId ||
            liveSession?.nativeDeviceId !== owner.deviceId ||
            liveSession?.nativeDeviceGeneration !== owner.generation ||
            user?.businessId !== owner.businessId || user?.id !== owner.userId) return;
          setCallOwner(owner);
          // Never attach an unfinished report to a different caller.
          if (pending && pending === draft.current && pending.owner === owner) {
            restored = true;
            setActiveCall(pending.call);
            return;
          }
          setActiveCall(event);
        } catch {
          // Fail closed on disconnect.
        } finally {
          if (received === lookup.current.revision && !restored) {
            draft.current = null;
            setNote("");
            setFollowUpDate("");
            setAssignedTo("");
            setOutcome("answered");
          }
        }
      })();
    });
    return () => { pendingLookup.revision++; unsubscribe(); };
  }, [onEvent]);

  function markDraft() {
    if (activeCall && callOwner) draft.current = { owner: callOwner, call: activeCall };
  }

  function close() {
    draft.current = null;
    setActiveCall(null);
    setError(null);
    onManualClose?.();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeCall) return;
    if (callOwner && (queueOwner() !== callOwner || callOwner.businessId !== activeCall.businessId)) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = buildPostCallActivityPayload({
        customerId: activeCall.customerId,
        customerName: activeCall.customerName,
        phoneNormalized: activeCall.phoneNormalized,
        direction: activeCall.direction,
        durationSeconds: activeCall.durationSeconds,
        outcome,
        note,
        followUpAt: followUpDate ? new Date(followUpDate).toISOString() : null,
        assignedTo: assignedTo.trim() || undefined,
      });

      const res = await fetch("/api/crm/activities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(callOwner ? { ...payload, androidCall: {
          businessId: activeCall.businessId, userId: callOwner.userId, sessionId: callOwner.sessionId,
          deviceId: callOwner.deviceId, generation: callOwner.generation,
        } } : payload),
      });
      if (!res.ok) {
        setError("ثبت گزارش تماس در CRM انجام نشد.");
        return;
      }
      onLogged?.();
      close();
    } catch {
      setError("خطا در ارتباط با سرور.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppSheet
      open={activeCall !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="ثبت گزارش تماس در CRM"
      description={
        activeCall
          ? `${activeCall.customerName ?? "مشتری"} (${activeCall.phoneNormalized})`
          : undefined
      }
    >
      {activeCall ? (
        <form onChange={markDraft} onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div className="flex items-center gap-2.5 rounded-xl border border-border/80 bg-secondary/50 p-3 text-xs">
            {activeCall.direction === "incoming" ? (
              <PhoneIncomingIcon className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <PhoneOutgoingIcon className="size-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-foreground">
                {activeCall.customerName ?? "تماس تلفنی"}
              </div>
              <div dir="ltr" className="text-muted-foreground">
                {activeCall.phoneNormalized}
              </div>
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-medium text-foreground">نتیجهٔ تماس</span>
            <div className="grid grid-cols-2 gap-1.5">
              {OUTCOME_KEYS.map((key) => {
                const selected = outcome === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => { markDraft(); setOutcome(key); }}
                    className={`min-h-10 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                      selected
                        ? "border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-400 dark:bg-amber-950/50 dark:text-amber-200"
                        : "border-border bg-card text-foreground hover:bg-muted"
                    }`}
                  >
                    {POST_CALL_OUTCOME_LABELS[key]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-foreground" htmlFor="post-call-note">
              یادداشت تماس
            </label>
            <textarea
              id="post-call-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="خلاصهٔ گفتگو، توافق‌ها یا موارد مهم…"
              className="w-full rounded-xl border border-border bg-card p-3 text-sm text-foreground outline-none focus-visible:border-amber-500 dark:focus-visible:border-amber-400"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-foreground" htmlFor="post-call-followup">
                زمان پیگیری بعدی (اختیاری)
              </label>
              <input
                id="post-call-followup"
                type="datetime-local"
                dir="ltr"
                value={followUpDate}
                onChange={(e) => setFollowUpDate(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-foreground outline-none focus-visible:border-amber-500 dark:focus-visible:border-amber-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-foreground" htmlFor="post-call-assignee">
                مسئول پیگیری (اختیاری)
              </label>
              <input
                id="post-call-assignee"
                type="text"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                placeholder="نام همکار…"
                className="min-h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-foreground outline-none focus-visible:border-amber-500 dark:focus-visible:border-amber-400"
              />
            </div>
          </div>

          {error ? <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p> : null}

          <div className="flex items-center gap-2 pt-2">
            <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={close}>
              انصراف
            </Button>
            <Button type="submit" disabled={busy} className="min-h-11 flex-1">
              {busy ? "در حال ثبت…" : "ثبت در فعالیت‌های CRM"}
            </Button>
          </div>
        </form>
      ) : null}
    </AppSheet>
  );
}
