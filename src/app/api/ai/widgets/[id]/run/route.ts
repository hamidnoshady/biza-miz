import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { getAiWidget, markAiWidgetRun } from "@/lib/ai-widgets";
import { resolveAiConfigFor } from "@/lib/ai-runtime";
import { isPlatformAiConfigured } from "@/lib/ai-config";
import { gateAiTurn, newAiRequestId, settleAiTurn, AiWalletInsufficientError } from "@/lib/ai-wallet-billing";
import type { PromptContext } from "@/lib/ai";
import { promptAttribution, resolveSystemPrompt, type ResolvedPromptLayers } from "@/lib/ai-prompt-resolver";
import { readBusinessName } from "@/lib/business-branding";
import { isAppKey } from "@/lib/apps";
import { runAgentTurn, accruedUsageOf } from "@/lib/ai-service";
import { knowledgeReadyFor, knowledgeSettingsFromConfig } from "@/lib/ai-knowledge-gateway";
import { resolveBusinessMoneyUnit } from "@/lib/ai-money-unit";

export const POST = withTenantScope(async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  const { id } = await context.params;
  const widget = await getAiWidget(guard.session.businessId, guard.session.sub, id);
  if (!widget) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const locationId = guard.session.locationId ?? null;
  const config = await resolveAiConfigFor(guard.session.businessId, locationId, { ensureVirtualKey: true });
  if (!isPlatformAiConfigured(config)) return NextResponse.json({ error: "ai_unavailable" }, { status: 503 });
  // A widget's required permissions are an upper bound selected at creation;
  // intersect them with the member's current effective set on every run.
  const permissions = widget.requiredPermissions.length === 0
    ? guard.membership.permissions
    : new Set([...guard.membership.permissions].filter((permission) => widget.requiredPermissions.includes(permission)));
  // A widget the member can no longer run is not a widget they may run. The
  // intersection above is what stops it widening anything, but an empty result
  // is not a run: the turn would proceed with nothing behind it, spend the
  // business's budget on an answer with no data behind it, and the caller would
  // have no way to tell the difference from a real one. `ai.use` alone is not
  // enough — that is the guard for reaching a widget, not for running this one.
  if (widget.requiredPermissions.length > 0 && permissions.size === 0) {
    return NextResponse.json(
      { error: "forbidden", reason: "widget_permissions_required" },
      { status: 403 },
    );
  }
  // The wallet gate comes after that refusal, not before it: gating first asks
  // "can this business pay?" about a turn the member was never allowed to run.
  try {
    await gateAiTurn(guard.session.businessId, config);
  } catch (error) {
    if (error instanceof AiWalletInsufficientError) return NextResponse.json({ error: "ai_credit_required" }, { status: 402 });
    throw error;
  }

  // Issue #812 §2/§15 — the widget turn is a tenant dashboard turn like any
  // other: it gets the business's own money unit and, when the platform has the
  // managed knowledge integration switched on, the knowledge tool.
  const knowledgeSettings = knowledgeSettingsFromConfig(config);
  const requestId = newAiRequestId();
  let layers: ResolvedPromptLayers | undefined;
  try {
    const businessId = guard.session.businessId;
    const promptContext: PromptContext = {
      mode: "dashboard",
      allowActions: false,
      businessName: await readBusinessName(businessId),
      userName: guard.session.fullName,
      role: guard.session.role,
      currencyDisplay: await resolveBusinessMoneyUnit(businessId),
      retrieval: knowledgeReadyFor(knowledgeSettings, businessId),
    };
    const resolved = await resolveSystemPrompt({
      ...promptContext,
      businessId,
      appKey: isAppKey(widget.sourceApp) ? widget.sourceApp : null,
      // Saved widgets keep the existing read-only scope, without durable memory.
      loadMemory: false,
      taskContext: `این نوبت از ویجت «${widget.name}» اجرا می‌شود. فقط دادهٔ مجاز را بخوان و پاسخ را در قالب ${widget.outputFormat} بده.`,
    });
    layers = resolved.layers;
    const reply = await runAgentTurn({
      config,
      mode: "dashboard",
      businessId: guard.session.businessId,
      actorUserId: guard.session.sub,
      permissions,
      systemPrompt: resolved.systemPrompt,
      promptContext,
      messages: [{ role: "user", content: widget.prompt }],
      allowActions: false,
      requestId,
    });
    const settlement = await settleAiTurn({
      businessId: guard.session.businessId,
      requestId,
      config,
      usage: reply.usage,
      costUsd: reply.costUsd,
      attribution: {
        requestType: "chat",
        model: config.model,
        conversationId: null,
        locationId,
        userId: guard.session.sub,
        // §12 — a widget run is a chat turn with a saved prompt, so it is typed
        // `chat` and told apart by `metadata.mode`. Typing it `widget` would put
        // it in a slice of its own, and — since `widget` is not one of the
        // settlement table's request types — would have been rejected by the
        // CHECK constraint the first time a real run settled.
        runtimeMode: "instant",
        ...promptAttribution(layers),
        metadata: { mode: "widget", widgetId: widget.id, sourceApp: widget.sourceApp },
      },
    });
    await markAiWidgetRun(guard.session.businessId, guard.session.sub, widget.id);
    return NextResponse.json({ content: reply.content, costRial: settlement.chargedRial, widgetId: widget.id });
  } catch (error) {
    // Issue #812 §16 — a widget run that failed after the provider answered
    // still cost money. Settle what it accrued, against the same request id,
    // so the ledger is neither short nor double-charged.
    const accrued = accruedUsageOf(error);
    if (accrued) {
      try {
        await settleAiTurn({
          businessId: guard.session.businessId,
          requestId,
          config,
          usage: accrued.usage,
          costUsd: accrued.costUsd,
          attribution: {
            // Same request type as the success path above. A failed turn is not
            // a different kind of turn — §16 exists precisely so it settles the
            // same way, and a different type would have split the run's cost
            // across two slices of the usage report.
            requestType: "chat",
            model: config.model,
            conversationId: null,
            locationId,
            userId: guard.session.sub,
            note: "failed_turn",
            runtimeMode: "instant",
            ...promptAttribution(layers),
            metadata: { mode: "widget", widgetId: widget.id, status: "failed" },
          },
        });
      } catch (settleErr) {
        console.error("ai widget failed-turn settlement failed", {
          requestId,
          error: settleErr instanceof Error ? settleErr.message : String(settleErr),
        });
      }
    }
    console.error("ai widget run failed", { requestId, widgetId: widget.id, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "ai_unknown", message: "اجرای ویجت ممکن نشد." }, { status: 502 });
  }
});
