/**
 * The one way a proposal is applied from the browser: through
 * `/api/ai/proposals/apply` with the proposal's audit id and the approval hash
 * the card displayed (GH #1567 F7); the server claims the audit row, records
 * the human approval and calls the already-role-guarded business route. Shared by the chat widget and the AI
 * hub's autopilot activity list (Phase 31), which surfaces proposals autopilot
 * held back for confirmation — those take exactly this path, unchanged.
 */
import { ACTION_CATALOG, resolveActionEndpoint, type ProposedAction } from "@/lib/ai";
import type { AiActionAuditStatus } from "@/lib/ai-action-audit";

export type ApplyProposalOutcome =
  | { ok: true; endpoint: string; method: string; status: number; auditPersisted?: boolean }
  | {
      ok: false;
      endpoint?: string;
      method?: string;
      error: "unknown_action" | "missing_param" | "request_failed";
      detail: string;
      auditStatus?: AiActionAuditStatus;
    };

function isAuditStatus(value: unknown): value is AiActionAuditStatus {
  return value === "proposed" || value === "processing" || value === "applied" || value === "failed" ||
    value === "dismissed" || value === "reverted";
}

export async function applyProposalRequest(
  proposal: ProposedAction,
  auditId?: string | null,
  approval?: "session" | "standing",
  /** GH #1567 F7 — the approval hash of the payload the card showed; required for gated actions. */
  payloadHash?: string | null,
  /** Plans depend on a verified preceding outcome; legacy single cards keep their response handling. */
  options?: { verifyOutcome: true },
): Promise<ApplyProposalOutcome> {
  const meta = ACTION_CATALOG[proposal.type];
  if (!meta) return { ok: false, error: "unknown_action", detail: "نوع این پیشنهاد شناخته‌شده نیست." };

  // GH #1567 F7 — there is no direct path. A proposal is applied only through
  // the server-owned audit row: the server claims it (so reloads and double
  // clicks cannot run it twice), records the human approval against the hash
  // of the payload this card showed, and only then calls the business route.
  // A card without an audit link (its audit row could not be written) is
  // refused rather than sent straight to the destination, which would bypass
  // the approval record entirely.
  if (!auditId) {
    return {
      ok: false,
      error: "missing_param",
      detail: "این پیشنهاد در گزارش ممیزی ثبت نشده و برای امنیت اجرا نمی‌شود؛ درخواست را دوباره بفرستید.",
    };
  }

  const response = await fetch("/api/ai/proposals/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ auditId, ...(approval ? { approval } : {}), ...(payloadHash ? { payloadHash } : {}) }),
  });
  const payload: unknown = await response.json().catch(() => null);
  const data = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  if (options?.verifyOutcome && (response.redirected || (response.ok && data.ok !== true))) {
    return { ok: false, error: "request_failed", detail: "پاسخ معتبر برای اجرای این گام دریافت نشد." };
  }
  if (!response.ok) {
    // A server-side transport error can follow a committed destination write.
    // Never use a 5xx to conclude that the step is resolved and advance a plan.
    const auditStatus = options?.verifyOutcome && response.status < 500 && isAuditStatus(data.status)
      ? data.status
      : undefined;
    return {
      ok: false,
      error: "request_failed",
      detail: data.error === "standing_consent_required"
        ? "اجازهٔ ماندگار دیگر معتبر نیست. اگر این پیشنهاد همچنان قابل اجراست، گزینهٔ «فقط این بار» را بزنید."
        : typeof data.message === "string" ? data.message : "این پیشنهاد قبلاً اجرا شده یا دیگر قابل اجرا نیست.",
      ...(auditStatus ? { auditStatus } : {}),
    };
  }
  const endpoint = typeof data.endpoint === "string" ? data.endpoint : resolveActionEndpoint(meta, proposal.payload) ?? meta.endpoint;
  return {
    ok: true, endpoint, method: meta.method, status: response.status,
    ...(options?.verifyOutcome ? { auditPersisted: data.auditPersisted === true } : {}),
  };
}
