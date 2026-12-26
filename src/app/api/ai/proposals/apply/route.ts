import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { aiActionPermission } from "@/lib/ai-capabilities";
import { isKnownAction, resolveActionEndpoint, ACTION_CATALOG } from "@/lib/ai";
import { CONFIRMED_EXECUTORS } from "@/lib/ai-confirmed-executors";
import {
  claimAiActionAudit,
  finishAiActionAudit,
  getAiActionAuditStatus,
  releaseAiActionAudit,
} from "@/lib/ai-action-audit";
import { HUMAN_APPROVAL_REFUSAL_FA, recordHumanApproval } from "@/lib/ai-human-approval";
import { PERMISSIONS } from "@/lib/permissions";
import { aiConsentSessionKey, hasAiSessionConsent } from "@/lib/ai-session-consent";
import { authorizeStandingConsentUse, standingConsentScope } from "@/lib/ai-standing-consent";
import { workspaceOwner } from "@/app/api/workspace/guard";

/**
 * The only current confirmation endpoint for dashboard proposals.
 *
 * The audit row is claimed with a single SQL update before the existing
 * business route is called. A retry can therefore observe `processing` or a
 * terminal state but can never invoke a non-idempotent destination twice.
 * Destination routes remain the final domain authorization boundary.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  const session = guard.session;
  const body = (await request.json().catch(() => null)) as { auditId?: unknown; approval?: unknown; payloadHash?: unknown } | null;
  const standing = body?.approval === "standing";
  const canManage = !standing && guard.membership.permissions.has(PERMISSIONS.aiManage);
  const auditId = typeof body?.auditId === "string" ? body.auditId.trim() : "";
  if (!auditId || auditId.length > 100) {
    return NextResponse.json({ error: "bad_request", message: "شناسهٔ پیشنهاد معتبر نیست." }, { status: 400 });
  }

  if (body?.approval === "session" && !await hasAiSessionConsent({
    businessId: session.businessId, actorUserId: session.sub,
    sessionId: aiConsentSessionKey(session), auditId, permissions: guard.membership.permissions,
  })) {
    return NextResponse.json({ error: "session_consent_required", message: "اجازهٔ نشست معتبر نیست؛ این عملیات را دوباره تأیید کنید." }, { status: 403 });
  }

  const claimed = await claimAiActionAudit({
    businessId: session.businessId,
    id: auditId,
    actorUserId: session.sub,
    canManage,
  });
  if (!claimed) {
    const status = await getAiActionAuditStatus(session.businessId, auditId, session.sub, canManage);
    if (!status) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(
      { error: "proposal_terminal", status, message: status === "processing" ? "این پیشنهاد در حال اجراست." : "این پیشنهاد قبلاً تعیین‌تکلیف شده و دوباره اجرا نمی‌شود." },
      { status: 409 },
    );
  }

  const actionType = claimed.actionType;
  const meta = isKnownAction(actionType) ? ACTION_CATALOG[actionType] : null;
  const required = isKnownAction(actionType) ? aiActionPermission(actionType) : null;
  if (!meta || !required || !guard.membership.permissions.has(required)) {
    await finishAiActionAudit({
      businessId: session.businessId,
      id: auditId,
      status: "failed",
      result: { reason: "permission_denied" },
    });
    return NextResponse.json({ error: "forbidden", message: "دسترسی لازم برای اجرای این پیشنهاد را ندارید." }, { status: 403 });
  }

  // GH #1567 F7 — this click IS the human approval of a financial/stock
  // proposal (including ones an autopilot, automation or coworker job held
  // back). Record it against the stored payload, refuse an expired proposal
  // or a row whose payload no longer matches its stamp, and refuse an
  // approval that does not present the hash of the payload the card showed:
  // missing (`approval_binding_required`) or different (`approval_stale`)
  // fails closed. Ungated actions are unaffected (recordHumanApproval returns
  // before the hash check for them).
  // Standing consent never records a human click. Its own explicit allowlist
  // and F7 check run immediately before dispatch below.
  const approval = standing ? { ok: true, gated: false } as const : await recordHumanApproval({
    businessId: session.businessId,
    auditId,
    approverUserId: session.sub,
    presentedPayloadHash:
      typeof body?.payloadHash === "string" && /^[0-9a-f]{64}$/.test(body.payloadHash) ? body.payloadHash : null,
    requirePresentedHash: true,
  });
  if (!approval.ok) {
    if (approval.error === "approval_stale" || approval.error === "approval_binding_required") {
      await releaseAiActionAudit(session.businessId, auditId);
    } else {
      await finishAiActionAudit({
        businessId: session.businessId,
        id: auditId,
        status: "failed",
        result: { reason: approval.error },
      });
    }
    return NextResponse.json(
      { error: approval.error, message: HUMAN_APPROVAL_REFUSAL_FA[approval.error] },
      { status: 409 },
    );
  }

  // Confirmed route adapters are for non-F7 operations only. Any future
  // financial/stock executor must spend its approval at the F7 boundary, not
  // use a session adapter that can reshape the approved payload.
  if (meta.confirmedExecutor && approval.gated) {
    await finishAiActionAudit({ businessId: session.businessId, id: auditId, status: "failed", result: { reason: "approval_executor_required" } });
    return NextResponse.json({ error: "approval_executor_required", message: "اجرای امن این پیشنهاد در دسترس نیست." }, { status: 409 });
  }

  const payload = claimed.payload && typeof claimed.payload === "object" && !Array.isArray(claimed.payload)
    ? claimed.payload
    : {};
  const endpoint = resolveActionEndpoint(meta, payload);
  if (!endpoint) {
    await finishAiActionAudit({ businessId: session.businessId, id: auditId, status: "failed", result: { reason: "missing_param" } });
    return NextResponse.json({ error: "missing_param", message: "اطلاعات لازم برای اجرای پیشنهاد کامل نیست." }, { status: 400 });
  }

  const outbound: Record<string, unknown> = { ...payload };
  // Destinations that require a client idempotency key get a stable one
  // derived from the proposal — never model-invented — so a transport retry
  // replays the original mutation instead of doubling it.
  if (meta.needsIdempotencyKey && typeof outbound.idempotencyKey !== "string") {
    outbound.idempotencyKey = `ai-proposal:${auditId}`;
  }

  try {
    if (standing) {
      // Reuse the same app/service write gate as the destination PATCH. Its
      // project membership check at dispatch remains authoritative.
      const scope = await standingConsentScope(session, guard.membership);
      const workspace = scope && await workspaceOwner(PERMISSIONS.workspaceManage, request);
      if (!scope || !workspace || workspace.error || !await authorizeStandingConsentUse(scope, claimed, guard.membership.permissions)) {
        await releaseAiActionAudit(session.businessId, auditId);
        return NextResponse.json({ error: "standing_consent_required", message: "اجازهٔ دائمی معتبر نیست؛ این پیشنهاد را جداگانه بررسی کنید." }, { status: 403 });
      }
    }
    const destination = new URL(endpoint, request.url);
    const dispatch = (body: Record<string, unknown>) => fetch(destination, {
      method: meta.method,
      headers: {
        "Content-Type": "application/json",
        ...(request.headers.get("cookie") ? { cookie: request.headers.get("cookie")! } : {}),
        "X-AI-Proposal-Audit": auditId,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      ...(meta.confirmedExecutor ? { redirect: "error" as const } : {}),
    });
    const execution = meta.confirmedExecutor
      ? CONFIRMED_EXECUTORS[meta.confirmedExecutor](outbound, dispatch)
      : dispatch(outbound);
    if (!execution) {
      await finishAiActionAudit({ businessId: session.businessId, id: auditId, status: "failed", result: { reason: "invalid_payload" } });
      return NextResponse.json({ error: "invalid_payload", message: "محتوای پیشنهاد برای این عملیات معتبر نیست." }, { status: 400 });
    }
    const response = await execution;
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      await finishAiActionAudit({
        businessId: session.businessId,
        id: auditId,
        status: "failed",
        result: { endpoint, status: response.status, error: data.error ?? "destination_failed" },
      });
      return NextResponse.json(
        { error: "destination_failed", message: typeof data.message === "string" ? data.message : "ثبت پیشنهاد انجام نشد.", endpoint },
        { status: 422 },
      );
    }

    const auditPersisted = await finishAiActionAudit({
      businessId: session.businessId,
      id: auditId,
      status: "applied",
      result: { endpoint, status: response.status },
    });
    if (!auditPersisted) {
      // The business mutation already succeeded. Never turn it into a retryable
      // error: processing remains a hard no-retry barrier and operators can
      // reconcile the audit row from logs.
      console.error("ai proposal applied but audit finalization failed", { auditId, endpoint });
    }
    return NextResponse.json({ ok: true, endpoint, auditPersisted });
  } catch (error) {
    await finishAiActionAudit({
      businessId: session.businessId,
      id: auditId,
      status: "failed",
      result: { endpoint, reason: error instanceof Error ? error.message : "network_error" },
    }).catch(() => {});
    return NextResponse.json({ error: "destination_failed", message: "ارتباط با مسیر ثبت پیشنهاد برقرار نشد." }, { status: 502 });
  }
});
