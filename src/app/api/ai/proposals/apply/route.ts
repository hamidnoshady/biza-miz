import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { aiActionPermission } from "@/lib/ai-capabilities";
import { aiProductWritePermission, hasUnsupportedProductFields, isAiProductAction, parseAiProductWriteEnvelope } from "@/lib/ai-product-actions";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { isKnownAction, resolveActionEndpoint, ACTION_CATALOG } from "@/lib/ai";
import { CONFIRMED_EXECUTORS } from "@/lib/ai-confirmed-executors";
import {
  claimAiActionAudit,
  claimAiPlanActionAudit,
  consumeAiPlanHumanApproval,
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
 * One audit CAS wins before the business route is called. Standalone proposals
 * retain legacy claim recovery; plan steps never reclaim `processing`, even
 * after a crash. Destination routes remain the final domain authority.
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

  const presentedPayloadHash = typeof body?.payloadHash === "string" && /^[0-9a-f]{64}$/.test(body.payloadHash)
    ? body.payloadHash : null;
  let claimed = await claimAiActionAudit({
    businessId: session.businessId,
    id: auditId,
    actorUserId: session.sub,
    canManage,
  });
  let planHash: string | null = null;
  if (!claimed) {
    // Legacy claims exclude the DB-owned marker, even for an AI manager. No
    // client-supplied plan id, dependency, action, or risk flag is authoritative.
    const plan = await claimAiPlanActionAudit({
      businessId: session.businessId, id: auditId, actorUserId: session.sub,
      payloadHash: presentedPayloadHash, automaticApproval: standing || body?.approval === "session",
    });
    if (plan.kind === "refused") {
      const message = plan.error === "plan_dependency_blocked" ? "پیش‌نیاز این گام هنوز با موفقیت انجام نشده است."
        : plan.error === "plan_order_blocked" ? "ابتدا گام‌های قبلی را تعیین‌تکلیف کنید."
        : plan.error === "plan_individual_approval_required" ? "این گام را جداگانه بررسی و تأیید کنید."
        : plan.error === "proposal_terminal" ? "این گام در حال اجراست یا قبلاً تعیین‌تکلیف شده است."
        : "اطلاعات گام معتبر نیست؛ گفتگو را تازه کنید و دوباره بررسی کنید.";
      return NextResponse.json({ error: plan.error, status: plan.status, message },
        { status: plan.error === "plan_individual_approval_required" ? 403 : 409 });
    }
    if (plan.kind === "claimed") {
      claimed = plan.claim;
      planHash = plan.payloadHash;
    }
  }
  if (!claimed) {
    const status = await getAiActionAuditStatus(session.businessId, auditId, session.sub, canManage);
    if (!status) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(
      { error: "proposal_terminal", status, message: status === "processing" ? "این پیشنهاد در حال اجراست." : "این پیشنهاد قبلاً تعیین‌تکلیف شده و دوباره اجرا نمی‌شود." },
      { status: 409 },
    );
  }

  async function unconfirmedPlanResult() {
    const status = await getAiActionAuditStatus(session.businessId, auditId, session.sub).catch(() => null);
    return NextResponse.json({ error: "proposal_unconfirmed", status: status ?? undefined,
      message: "نتیجهٔ اجرای گام مشخص نیست؛ تا بررسی وضعیت دوباره اجرا نکنید." }, { status: 502 });
  }

  // Never synthesize a failed status when the audit CAS did not persist it.
  async function failClaim(result: Record<string, unknown>) {
    const persisted = await finishAiActionAudit({ businessId: session.businessId, id: auditId, status: "failed", result });
    if (!planHash) return {};
    if (persisted) return { status: "failed" as const };
    const status = await getAiActionAuditStatus(session.businessId, auditId, session.sub).catch(() => null);
    return status ? { status } : {};
  }

  const actionType = claimed.actionType;
  // Connector proposals must pass the live connection/grant recheck in MCP's
  // decision service, never the session's separate confirmation path.
  if (claimed.source === "mcp" && isAiProductAction(actionType)) {
    await releaseAiActionAudit(session.businessId, auditId);
    return NextResponse.json({ error: "mcp_approval_required" }, { status: 409 });
  }
  const meta = isKnownAction(actionType) ? ACTION_CATALOG[actionType] : null;
  const required = isKnownAction(actionType) ? aiActionPermission(actionType) : null;
  if (!meta || !required || !guard.membership.permissions.has(required)) {
    const state = await failClaim({ reason: "permission_denied" });
    return NextResponse.json({ error: "forbidden", message: "دسترسی لازم برای اجرای این پیشنهاد را ندارید.", ...state }, { status: 403 });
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
    presentedPayloadHash,
    requirePresentedHash: true,
  });
  if (!approval.ok) {
    const stale = approval.error === "approval_stale" || approval.error === "approval_binding_required";
    const state = stale
      ? (await releaseAiActionAudit(session.businessId, auditId) && planHash ? { status: "proposed" } : {})
      : await failClaim({ reason: approval.error });
    return NextResponse.json(
      { error: approval.error, message: HUMAN_APPROVAL_REFUSAL_FA[approval.error], ...state },
      { status: 409 },
    );
  }

  // Confirmed route adapters are for non-F7 operations only. Any future
  // financial/stock executor must spend its approval at the F7 boundary, not
  // use a session adapter that can reshape the approved payload.
  if (meta.confirmedExecutor && approval.gated) {
    const state = await failClaim({ reason: "approval_executor_required" });
    return NextResponse.json({ error: "approval_executor_required", message: "اجرای امن این پیشنهاد در دسترس نیست.", ...state }, { status: 409 });
  }

  const payload = claimed.payload && typeof claimed.payload === "object" && !Array.isArray(claimed.payload)
    ? claimed.payload
    : {};
  const endpoint = resolveActionEndpoint(meta, payload);
  if (!endpoint) {
    const state = await failClaim({ reason: "missing_param" });
    return NextResponse.json({ error: "missing_param", message: "اطلاعات لازم برای اجرای پیشنهاد کامل نیست.", ...state }, { status: 400 });
  }

  let outbound: Record<string, unknown> = { ...payload };
  let productLocationId: string | null = null;
  if (isAiProductAction(actionType)) {
    const parsed = parseAiProductWriteEnvelope(actionType, payload);
    const [active, industry] = await Promise.all([resolveActiveLocation(session), getBusinessIndustry(session.businessId)]);
    const permission = aiProductWritePermission(actionType, industry);
    if (!parsed || !active || parsed.locationId !== active.id || !industry || !permission ||
        !guard.membership.permissions.has(permission) || hasUnsupportedProductFields(industry, parsed.fields) ||
        (actionType.startsWith("product.service.") && !guard.membership.permissions.has(PERMISSIONS.ordersView))) {
      const state = await failClaim({ reason: "invalid_product_scope" });
      return NextResponse.json({ error: "invalid_product_scope", message: "شعبه یا اطلاعات محصول تغییر کرده است. دوباره پیشنهاد بگیرید.", ...state }, { status: 409 });
    }
    productLocationId = active.id;
    outbound = parsed.fields;
  }
  // Destinations that require a client idempotency key get a stable one
  // derived from the proposal — never model-invented — so a transport retry
  // replays the original mutation instead of doubling it.
  if (meta.needsIdempotencyKey && typeof outbound.idempotencyKey !== "string") {
    outbound.idempotencyKey = `ai-proposal:${auditId}`;
  }

  let dispatchStarted = false;
  try {
    // Dashboard destinations are guarded HTTP handlers, not runAiExecutor.
    // Spend F7 plan approval here; other plan steps already used a hash-bound
    // one-shot proposed -> processing CAS.
    if (planHash && approval.gated && !await consumeAiPlanHumanApproval({
      businessId: session.businessId, id: auditId, actorUserId: session.sub, actionType, payloadHash: planHash,
    })) {
      const state = await failClaim({ reason: "approval_not_consumed" });
      return NextResponse.json({ error: "approval_not_consumed", message: "تأیید این گام دیگر معتبر نیست.", ...state }, { status: 409 });
    }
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
    const dispatch = (body: Record<string, unknown>) => {
      dispatchStarted = true;
      return fetch(destination, {
        method: meta.method,
        headers: {
          "Content-Type": "application/json",
          ...(request.headers.get("cookie") ? { cookie: request.headers.get("cookie")! } : {}),
          "X-AI-Proposal-Audit": auditId,
          ...(productLocationId ? { "X-Product-Location-Id": productLocationId } : {}),
        },
        body: JSON.stringify(body),
        cache: "no-store",
        ...(meta.confirmedExecutor || planHash ? { redirect: "error" as const } : {}),
      });
    };
    const execution = meta.confirmedExecutor
      ? CONFIRMED_EXECUTORS[meta.confirmedExecutor](outbound, dispatch)
      : dispatch(outbound);
    if (!execution) {
      const state = await failClaim({ reason: "invalid_payload" });
      return NextResponse.json({ error: "invalid_payload", message: "محتوای پیشنهاد برای این عملیات معتبر نیست.", ...state }, { status: 400 });
    }
    const response = await execution;
    // A domain 5xx can also follow the actual write (for example, a post-write
    // failure). Only a known rejection is safe to mark terminal and unset order.
    if (planHash && response.status >= 500) return unconfirmedPlanResult();
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const state = await failClaim({ endpoint, status: response.status, error: data.error ?? "destination_failed" });
      return NextResponse.json(
        { error: "destination_failed", message: typeof data.message === "string" ? data.message : "ثبت پیشنهاد انجام نشد.", endpoint, ...state },
        { status: 422 },
      );
    }

    const finalization = finishAiActionAudit({
      businessId: session.businessId,
      id: auditId,
      status: "applied",
      result: { endpoint, status: response.status },
    });
    const auditPersisted = planHash ? await finalization.catch(() => false) : await finalization;
    if (!auditPersisted) {
      // The business mutation already succeeded. Never turn it into a retryable
      // error: processing remains a hard no-retry barrier and operators can
      // reconcile the audit row from logs.
      if (planHash) console.error("ai plan step applied but audit finalization failed");
      else console.error("ai proposal applied but audit finalization failed", { auditId, endpoint });
    }
    return NextResponse.json({ ok: true, endpoint, auditPersisted });
  } catch (error) {
    if (planHash && dispatchStarted) {
      // A timeout can occur AFTER a mutation. Keep the one-shot barrier and
      // block every later step until there is a confirmed, durable outcome.
      return unconfirmedPlanResult();
    }
    const state = await failClaim({ endpoint, reason: error instanceof Error ? error.message : "network_error" }).catch(() => ({}));
    return NextResponse.json({ error: "destination_failed", message: "ارتباط با مسیر ثبت پیشنهاد برقرار نشد.", ...state }, { status: 502 });
  }
});
