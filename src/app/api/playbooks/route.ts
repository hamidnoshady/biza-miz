import { NextRequest, NextResponse } from "next/server";
import { requireAnyPermission, requireMember, requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { isAppAvailable } from "@/lib/app-availability-service";
import { isModuleEnabled } from "@/lib/industry-guard";
import { resolveAdaptiveContextForMember, readPreferences, upsertPreferences } from "@/lib/adaptive-context-service";
import { effectivePlaybookByKey, effectivePlaybookCatalog } from "@/lib/playbooks/studio-service";
import { rankPlaybooks, evaluateEligibility } from "@/lib/playbooks/eligibility";
import { buildPreflightForTemplate } from "@/lib/playbooks/preflight-service";
import { validateQuickInputs } from "@/lib/playbooks/quick-input";
import {
  getPlaybookInstance,
  launchPlaybookInstance,
  listPlaybookInstances,
  transitionPlaybookInstance,
} from "@/lib/playbooks/instances";
import type { InstanceState } from "@/lib/playbooks/types";
import { BUSINESS_SIZES, BUSINESS_GOALS, VIEW_DENSITIES, TOOLS_VIEWS, type UserPreferences } from "@/lib/adaptive-context";
import type { AppKey } from "@/lib/apps";

/**
 * Ready-to-run playbooks (issue #1590 / ESH-233, consolidating retired #1012).
 *
 * **One command endpoint**, deliberately: the desktop staged-runtime size gate
 * charges every route file a client-reference manifest (~120 KB), and the gate
 * is already at its owner-approved ceiling. This file keeps the same server-side
 * checks as the split routes it replaces, with `op` selecting the operation.
 *
 * GET  ?op=list|detail|instances|instance|preferences
 * POST { op: "preflight" | "launch" | "transition", ... }
 * PUT  preferences
 *
 * Every operation re-checks authorization server-side; nothing here is a
 * UI-only gate, nothing auto-executes from a card click, and no money posts.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireMember();
  if (error) return error;

  const op = request.nextUrl.searchParams.get("op") ?? "list";
  if (op === "preferences") {
    return NextResponse.json({ preferences: await readPreferences(session.businessId, session.sub) });
  }

  // Reading catalog/instances needs a view right on one of the owning apps.
  const view = await requireAnyPermission(PERMISSIONS.crmView, PERMISSIONS.growthView);
  if (view.error) return view.error;

  if (op === "detail") {
    const key = request.nextUrl.searchParams.get("key") ?? "";
    const template = await effectivePlaybookByKey(key);
    if (!template || template.publicationState !== "published") return NextResponse.json({ error: "not_found" }, { status: 404 });
    const ctx = await resolveAdaptiveContextForMember({ businessId: session.businessId, userId: session.sub });
    const eligibility = evaluateEligibility(template, ctx);
    if (!eligibility.visible) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ template, eligibility });
  }

  if (op === "instances") {
    const status = request.nextUrl.searchParams.get("status") as InstanceState | null;
    const templateKey = request.nextUrl.searchParams.get("templateKey") ?? undefined;
    return NextResponse.json({ instances: await listPlaybookInstances(session.businessId, { status: status ?? undefined, templateKey }) });
  }

  if (op === "instance") {
    const id = request.nextUrl.searchParams.get("id") ?? "";
    const instance = await getPlaybookInstance(session.businessId, id);
    if (!instance) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ instance });
  }

  // Default: deterministic discovery. No AI call.
  const app = request.nextUrl.searchParams.get("app");
  const ctx = await resolveAdaptiveContextForMember({ businessId: session.businessId, userId: session.sub });
  const catalog = await effectivePlaybookCatalog();
  const ranked = rankPlaybooks(catalog.filter((t) => (app ? t.owningApp === app : true)), ctx);
  const instances = await listPlaybookInstances(session.businessId, { limit: 500 });
  const activeByTemplate = new Map<string, number>();
  for (const i of instances) {
    if (["running", "paused", "scheduled", "pending_approval", "draft"].includes(i.status)) {
      activeByTemplate.set(i.templateKey, (activeByTemplate.get(i.templateKey) ?? 0) + 1);
    }
  }
  return NextResponse.json({
    context: { size: ctx.profile.size, industry: ctx.profile.industry, goals: ctx.profile.goals, density: ctx.presentation.density, toolsView: ctx.presentation.toolsView },
    templates: ranked.map((r) => ({ ...r.template, eligibility: r.eligibility, score: r.score, reasonsFa: r.reasonsFa, activeInstances: activeByTemplate.get(r.template.key) ?? 0 })),
  });
});

/** Per-member presentation preferences (Simple/Advanced, My Tools, pins, favorites, size/goal overrides). */
export const PUT = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireMember();
  if (error) return error;
  const body = (await request.json().catch(() => ({}))) as Partial<UserPreferences>;

  const patch: Partial<UserPreferences> = {};
  if (body.density === null || (VIEW_DENSITIES as readonly string[]).includes(body.density ?? "")) patch.density = body.density ?? null;
  if (body.toolsView && (TOOLS_VIEWS as readonly string[]).includes(body.toolsView)) patch.toolsView = body.toolsView;
  if (Array.isArray(body.pinnedTools)) patch.pinnedTools = body.pinnedTools.filter((x): x is string => typeof x === "string").slice(0, 50);
  if (Array.isArray(body.favoritePlaybooks)) patch.favoritePlaybooks = body.favoritePlaybooks.filter((x): x is string => typeof x === "string").slice(0, 200);
  if (body.sizeOverride === null || (BUSINESS_SIZES as readonly string[]).includes(body.sizeOverride ?? "")) patch.sizeOverride = body.sizeOverride ?? null;
  if (body.goalsOverride === null) patch.goalsOverride = null;
  else if (Array.isArray(body.goalsOverride)) patch.goalsOverride = body.goalsOverride.filter((g) => (BUSINESS_GOALS as readonly string[]).includes(g));

  await upsertPreferences(session.businessId, session.sub, patch);
  return NextResponse.json({ preferences: await readPreferences(session.businessId, session.sub) });
});

export const POST = withTenantScope(async (request: NextRequest) => {
  const body = (await request.json().catch(() => ({}))) as {
    op?: "preflight" | "launch" | "transition";
    key?: string;
    id?: string;
    to?: InstanceState;
    inputs?: unknown;
    idempotencyKey?: string;
    approval?: boolean;
    branchId?: string | null;
    execute?: boolean;
    hasOnline?: boolean;
  };
  const op = body.op;

  if (op === "transition") {
    const guard = await requireAnyPermission(PERMISSIONS.partiesManage, PERMISSIONS.crmManage, PERMISSIONS.campaignsManage);
    if (guard.error) return guard.error;
    const instance = await getPlaybookInstance(guard.session.businessId, body.id ?? "");
    if (!instance) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (!body.to) return NextResponse.json({ error: "invalid_transition" }, { status: 409 });
    try {
      return NextResponse.json({ instance: await transitionPlaybookInstance(guard.session.businessId, instance.id, body.to, guard.session.sub) });
    } catch (e) {
      return NextResponse.json({ error: "invalid_transition", detail: e instanceof Error ? e.message : "invalid_transition" }, { status: 409 });
    }
  }

  if (op !== "preflight" && op !== "launch") return NextResponse.json({ error: "unknown_op" }, { status: 400 });

  const template = await effectivePlaybookByKey(body.key ?? "");
  if (!template || template.publicationState !== "published" || template.availability === "coming_later") {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  if (op === "preflight") {
    const guard = template.executionBinding.executor === "crm"
      ? await requirePermission(PERMISSIONS.crmView)
      : await requirePermission(PERMISSIONS.growthView);
    if (guard.error) return guard.error;
    const { session } = guard;
    const ctx = await resolveAdaptiveContextForMember({ businessId: session.businessId, userId: session.sub });
    const eligibility = evaluateEligibility(template, ctx);
    if (!eligibility.visible) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const preflight = await buildPreflightForTemplate(template, ctx, body.inputs ?? {}, {
      hasOnline: body.hasOnline !== false,
      businessId: session.businessId,
    });
    return NextResponse.json({ preflight, eligibility });
  }

  // launch
  const { session, error, membership } = await requirePermission(template.launchPermission);
  if (error) return error;
  const businessId = session.businessId;

  const appKey: AppKey = template.executionBinding.executor === "crm" ? "crm" : "growth";
  if (!(await isAppAvailable(businessId, appKey))) return NextResponse.json({ error: "app_disabled" }, { status: 403 });
  for (const app of template.requiredCapabilities.apps) {
    if (!(await isAppAvailable(businessId, app))) return NextResponse.json({ error: "app_disabled", app }, { status: 403 });
  }
  for (const moduleKey of template.requiredCapabilities.modules) {
    if (!(await isModuleEnabled(businessId, moduleKey))) return NextResponse.json({ error: "module_disabled", module: moduleKey }, { status: 403 });
  }

  const ctx = await resolveAdaptiveContextForMember({ businessId, userId: session.sub });
  const eligibility = evaluateEligibility(template, ctx);
  if (!eligibility.visible) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!eligibility.launchable) return NextResponse.json({ error: "not_launchable", reasons: eligibility.reasons }, { status: 409 });

  const validated = validateQuickInputs(template, body.inputs ?? {});
  if (!validated.ok) return NextResponse.json({ error: "invalid_inputs", problems: validated.problems }, { status: 422 });

  const preflight = await buildPreflightForTemplate(template, ctx, body.inputs ?? {}, { hasOnline: true, businessId });
  if (preflight.blocked) return NextResponse.json({ error: "preflight_blocked", blockedReasonsFa: preflight.blockedReasonsFa, preflight }, { status: 409 });

  const execute = body.execute !== false;
  if (template.executionBinding.requiresApproval && execute && body.approval !== true) {
    return NextResponse.json({ error: "approval_required" }, { status: 409 });
  }

  const idempotencyKey = (body.idempotencyKey ?? "").toString().trim();
  if (!idempotencyKey) return NextResponse.json({ error: "idempotency_key_required" }, { status: 422 });
  if (idempotencyKey.length > 200) return NextResponse.json({ error: "idempotency_key_too_long" }, { status: 422 });

  try {
    const result = await launchPlaybookInstance({
      businessId,
      template,
      branchId: body.branchId ?? null,
      config: { inputs: validated.values },
      initiatorUserId: session.sub,
      approverUserId: template.executionBinding.requiresApproval ? session.sub : null,
      idempotencyKey,
      executorInputs: validated.values,
      actorName: membership?.role ?? "",
      execute,
    });
    return NextResponse.json(
      { instance: result.instance, duplicate: result.duplicate, execution: result.execution ?? null },
      { status: result.duplicate ? 200 : 201 },
    );
  } catch (e) {
    return NextResponse.json({ error: "execution_failed", detail: e instanceof Error ? e.message : "execution_error" }, { status: 500 });
  }
});
