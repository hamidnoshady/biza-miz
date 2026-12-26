import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import {
  ACTION_CATALOG,
  buildSystemPrompt,
  type ActionType,
  type AgentMode,
  type PromptContext,
} from "@/lib/ai";
import {
  appOptionOverrides,
  getSetupFieldSchema,
  mergeSetupPatch,
  nextSetupQuestion,
  sanitizeSetupFieldPatch,
  schemaForServiceWizardStep,
  setupSchemaPromptLines,
  setupStepComplete,
  validateSetupValues,
  type SetupFieldSchema,
  type SetupSchemaContext,
} from "@/lib/setup-fields";
import { wizardStepsFor } from "@/lib/service-activation/wizard";
import {
  applySetupDraftPatch,
  getSetupDraft,
  type SetupDraft,
} from "@/lib/setup-draft-service";
import { getSetupAppCatalog } from "@/lib/setup-apps-service";
import { wizardStepsForIndustry, type WizardStep } from "@/lib/wizard-steps";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { appForPagePath } from "@/lib/app-availability";
import { effectiveAppAvailability } from "@/lib/app-availability-service";
import { workspaceAccessFor } from "@/lib/workspace-access";
import { APP_KEYS, isAppKey, type AppKey } from "@/lib/apps";
import { eligibleAgentCards, type EligibleAgentCard } from "@/lib/ai-system-agents";
import {
  BASE_PROMPT_SCOPE,
  promptLayerKeys,
  promptLayerVersions,
  resolveSystemPrompt,
  type ResolvedPromptLayers,
} from "@/lib/ai-prompt-resolver";
import {
  getPlatformAiMode,
  modeAvailability,
  resolveRequestedAiRuntimeMode,
  type AiRuntimeMode,
} from "@/lib/ai-runtime-modes";
import { isPlatformAiConfigured, logAiRuntimeUnavailable } from "@/lib/ai-config";
import {
  researchRetiredBody,
  RESEARCH_RETIRED_STATUS,
} from "@/lib/ai-research-retirement";
import { applyRuntimeModeAlias, resolveAiConfigFor } from "@/lib/ai-runtime";
import {
  AiWalletInsufficientError,
  gateAiTurn,
  newAiRequestId,
  settleAiTurn,
} from "@/lib/ai-wallet-billing";
import { boundProposal, createAiActionAudit } from "@/lib/ai-action-audit";
import { persistAiPlan } from "@/lib/ai-plans";
import type { ProposedPlan } from "@/lib/ai-plan-shared";
import {
  appendMessage,
  getConversationProjectId,
  getOrCreateConversation,
} from "@/lib/ai-conversations";
import { buildProjectPromptContext, getProject, getProjectPromptContext } from "@/lib/ai-projects";
import { persistChatImageAttachments } from "@/lib/ai-media-persist";
import { verifyLibraryAttachments } from "@/lib/ai-library-attachments";
import { createInputRequest } from "@/lib/ai-input-requests-service";
import {
  parseChatAttachments,
  prepareAttachments,
  withAttachmentContext,
} from "@/lib/ai-attachment";
import {
  resolveTenantTaskFeatures,
  taskDirectiveFor,
  type AiTaskFeatureKey,
} from "@/lib/ai-tasks";
import { effectiveFeatures } from "@/lib/features";
import {
  AiError,
  accruedUsageOf,
  runAgentTurn,
  type InboundMessage,
} from "@/lib/ai-service";
import { requireManager, resolveActiveLocation } from "@/lib/setup-state";
import { requireFloorAssistant, withTenantScope } from "@/lib/auth";
import { providerErrorReason } from "@/lib/ai-provider-errors";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveBusinessMoneyUnit } from "@/lib/ai-money-unit";
import {
  knowledgeReadyFor,
  knowledgeSettingsFromConfig,
} from "@/lib/ai-knowledge-gateway";

const MAX_MESSAGES = 24;
const MAX_CONTENT = 8_000;

function sanitizeMessages(raw: unknown): InboundMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: InboundMessage[] = [];
  for (const message of raw.slice(-MAX_MESSAGES)) {
    if (!message || typeof message !== "object") continue;
    const role = (message as { role?: unknown }).role;
    const content = (message as { content?: unknown }).content;
    if ((role === "user" || role === "assistant") && typeof content === "string" && content.trim()) {
      out.push({ role, content: content.slice(0, MAX_CONTENT) });
    }
  }
  return out;
}

function sse(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Metered assistant turn. Validation and the maximum credit reservation happen
 * before the response starts; then the provider's actual text is relayed as
 * SSE while the same server-side tool/confirmation boundaries stay intact.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  let body: {
    mode?: unknown;
    messages?: unknown;
    currentStep?: unknown;
    conversationId?: unknown;
    /** Phase F — start this conversation inside a project workspace. */
    projectId?: unknown;
    attachment?: unknown;
    /** Wave 5 extension — one or more attachments (image and/or PDF). */
    attachments?: unknown;
    allowActions?: unknown;
    /**
     * Issue #812 §9 — the assignment id of a Superadmin-assigned suggestion
     * card. A tenant never names an agent directly: the card carries the agent,
     * its prompt and its requirements, and eligibility is re-checked here.
     */
    suggestionId?: unknown;
    /** Phase 36c — the selected task lens (see ai-tasks.ts). */
    task?: unknown;
    /** Phase 36c — a free-form custom task description, wins over `task`. */
    customTask?: unknown;
    /** Product-facing routing mode; provider aliases never reach the tenant. */
    /** Issue #812 §7 — one of auto | instant | thinking; `deep_research` is retired and refused. */
    runtimeMode?: unknown;
    /** Optional app focus, which only narrows prompt/tool context. */
    appFocus?: unknown;
    /** GitHub #1586 — the draft revision the browser's visible form is showing. */
    setupRevision?: unknown;
    /** Dynamic app_setup step: selected app key, service step key and current answers. */
    setupServiceApp?: unknown;
    setupServiceStep?: unknown;
    setupValues?: unknown;
    /**
     * Issue #1546 Phase 2 — the tenant page the compact assistant is docked
     * beside. A client hint only: the server maps it through the central route
     * registry, validates the app, and it can only narrow the tool offer.
     */
    routePath?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const mode: AgentMode =
    body.mode === "wizard" ? "wizard" : body.mode === "floor" ? "floor" : "dashboard";
  // Issue #812 §11 — every path names its capability explicitly, and none of
  // them is widened. `requireManager(permission)` is `requirePermission(permission)`
  // under a compatibility name, so writing the capability out is what stops the
  // next edit from silently re-defaulting this route to `settings.manage`.
  //
  //   floor    — `floorAssistant`, the till's own assistant permission.
  //   dashboard — `ai.use`: using the assistant is not administering it, so the
  //               universal home is reachable by cashiers and accountants while
  //               the effective-tool intersection below keeps their data
  //               surface narrow.
  //   wizard    — still `settings.manage`. The setup wizard edits the business's
  //               own configuration, which is a management act; dropping it to
  //               `ai.use` here would hand every assistant user a wizard.
  const guard =
    mode === "floor"
      ? await requireFloorAssistant()
      : mode === "wizard"
        ? await requireManager(PERMISSIONS.settingsManage)
        : await requireManager(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  const session = guard.session;
  const effectivePermissions = guard.membership?.permissions ?? new Set();

  // GitHub #1586 — the inline setup assistant works against ONE schema-driven
  // draft per business/step. The model output is untrusted; every field id,
  // option and value is validated server-side below before the draft changes.
  const requestedStep = typeof body.currentStep === "string" ? body.currentStep.trim() : "";
  const wizardIndustry = mode === "wizard" ? await getBusinessIndustry(session.businessId) : null;
  let wizardSchema: SetupFieldSchema | null = null;
  let wizardContext: SetupSchemaContext = {};
  let wizardDraft: SetupDraft | null = null;
  let wizardDynamic = false;
  if (mode === "wizard" && requestedStep) {
    if (wizardIndustry && !wizardStepsForIndustry(wizardIndustry).includes(requestedStep as WizardStep)) {
      return NextResponse.json(
        { error: "step_not_in_industry", message: "این مرحله برای نوع کسب‌وکار شما وجود ندارد." },
        { status: 403 },
      );
    }
    if (requestedStep === "app_setup") {
      // The per-app setup screen's fields come from the canonical service
      // wizard definition. Its draft is that service's own persisted state, so
      // the AI patch is sanitized/returned against the visible `answers` only.
      const serviceApp = typeof body.setupServiceApp === "string" ? body.setupServiceApp : "";
      const serviceStep = typeof body.setupServiceStep === "string" ? body.setupServiceStep : "";
      if (!isAppKey(serviceApp)) {
        return NextResponse.json({ error: "invalid_step", message: "برنامهٔ انتخاب‌شده معتبر نیست." }, { status: 400 });
      }
      const serviceStepDef = wizardStepsFor("app", serviceApp).find((step) => step.key === serviceStep);
      if (!serviceStepDef) {
        return NextResponse.json({ error: "invalid_step", message: "این پرسش راه‌اندازی برنامه معتبر نیست." }, { status: 400 });
      }
      try {
        const catalog = await getSetupAppCatalog(session.businessId);
        const selectedNow = catalog.selected.includes(serviceApp as AppKey) ||
          catalog.cards.some((card) => card.key === serviceApp && card.selected);
        if (!selectedNow) {
          return NextResponse.json({ error: "app_not_selected", message: "این برنامه برای راه‌اندازی انتخاب نشده است." }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: "app_not_selected", message: "برنامهٔ انتخاب‌شده در دسترس نیست." }, { status: 403 });
      }
      wizardDynamic = true;
      wizardSchema = schemaForServiceWizardStep(serviceStepDef);
      wizardContext = { industry: wizardIndustry };
      const rawValues =
        body.setupValues && typeof body.setupValues === "object" && !Array.isArray(body.setupValues)
          ? (body.setupValues as Record<string, unknown>)
          : {};
      const validated = validateSetupValues(wizardSchema, rawValues, wizardContext);
      wizardDraft = {
        step: requestedStep,
        revision: 0,
        values: validated.values,
        fieldMeta: {},
        updatedAt: null,
        updatedBy: null,
      };
    } else {
      wizardSchema = getSetupFieldSchema(requestedStep);
    }
    if (wizardSchema && !wizardDynamic) {
      if (requestedStep === "apps") {
        try {
          const catalog = await getSetupAppCatalog(session.businessId);
          wizardContext = { industry: wizardIndustry, optionOverrides: appOptionOverrides(catalog.cards) };
        } catch {
          wizardContext = { industry: wizardIndustry };
        }
      } else {
        wizardContext = { industry: wizardIndustry };
      }
      wizardDraft = await getSetupDraft(session.businessId, requestedStep);
      if (
        typeof body.setupRevision === "number" &&
        Number.isInteger(body.setupRevision) &&
        body.setupRevision !== wizardDraft.revision
      ) {
        return NextResponse.json(
          { error: "draft_conflict", draft: wizardDraft },
          { status: 409 },
        );
      }
    }
  }

  /**
   * Issue #1546 Phase 2 — one trusted read of the tenant's app/feature state per
   * request. The selector and the agent-card eligibility check consume the same
   * answer, so they cannot disagree. A failed read is treated as "not resolved"
   * rather than silently disabling every app or feature: permissions and the
   * executors remain the authorization boundary.
   */
  type TenantAccess = {
    industry: string | null;
    usableApps: AppKey[] | undefined;
    taskFeatures: Partial<Record<AiTaskFeatureKey, boolean>> | null;
  };
  let tenantAccessPromise: Promise<TenantAccess> | null = null;
  function loadTenantAccess(): Promise<TenantAccess> {
    if (!tenantAccessPromise) {
      tenantAccessPromise = (async () => {
        const [industry, rawFeatures, availability] = await Promise.all([
          getBusinessIndustry(session.businessId).catch(() => null),
          effectiveFeatures(session.businessId).catch(() => null),
          mode === "dashboard"
            ? effectiveAppAvailability(session.businessId).catch(() => null)
            : Promise.resolve(null),
        ]);
        const usableApps = availability
          ? APP_KEYS.filter((app) => availability[app]?.usable !== false)
          : undefined;
        const usableAppMap = availability
          ? (Object.fromEntries(
              APP_KEYS.map((app) => [app, availability[app]?.usable !== false]),
            ) as Partial<Record<AppKey, boolean>>)
          : null;
        const taskFeatures = rawFeatures
          ? resolveTenantTaskFeatures(rawFeatures, {
              industry,
              usableApps: usableAppMap,
            })
          : null;
        return { industry, usableApps, taskFeatures };
      })();
    }
    return tenantAccessPromise;
  }
  // Issue #1367 — an explicit `deep_research` request is refused rather than
  // remapped. Turning it into Auto or Thinking would answer a different
  // question than the caller asked, and would hide a client that still believes
  // the workflow exists. Unknown/unrelated values keep the old, harmless
  // behaviour of normalizing to Auto.
  const requestedMode = resolveRequestedAiRuntimeMode(body.runtimeMode);
  if (!requestedMode.ok) {
    return NextResponse.json(researchRetiredBody(), { status: RESEARCH_RETIRED_STATUS });
  }
  // Auto, Fast and Thinking are distinct gateway profiles; Research is retired.
  const runtimeMode: AiRuntimeMode = requestedMode.mode;
  // Issue #812 §3/§5/§6 — the mode's own row is read once and used twice: its
  // `is_active` decides whether the mode is offered at all, and its
  // `model_alias` decides which LiteLLM deployment the turn routes to. Reading
  // it once means the offer and the route can never disagree.
  const modeRow = await getPlatformAiMode(runtimeMode);
  // Issue #1546 — one decision serves both surfaces: `/api/ai/modes` renders it
  // in the picker (disabling an unusable mode before it is chosen) and this
  // route refuses the same mode here, as the backstop for a crafted body or a
  // picker that loaded before the platform changed the configuration.
  const availability = modeAvailability(modeRow, runtimeMode);
  if (!availability.available) {
    // Fast is only truthful when it names its own LiteLLM alias: a blank one
    // resolves to the gateway's default chat model, i.e. Auto under a faster
    // label. Both reasons are refused here rather than silently routed.
    console.error("ai mode unavailable", {
      businessId: session.businessId,
      mode: runtimeMode,
      reason: availability.reason,
    });
    return NextResponse.json(
      {
        error: "mode_unavailable",
        mode: runtimeMode,
        reason: availability.reason,
        message:
          availability.reason === "fast_alias_not_configured"
            ? "حالت «سریع» هنوز روی یک مدل تندپاسخ پیکربندی نشده است؛ فعلاً حالت «خودکار» را انتخاب کنید."
            : "حالت انتخاب‌شده توسط مدیر پلتفرم فعال نشده است.",
      },
      { status: 409 },
    );
  }

  const floorLocation = mode === "floor" ? await resolveActiveLocation(session) : null;
  if (mode === "floor" && !floorLocation) {
    return NextResponse.json({ error: "no_location" }, { status: 409 });
  }
  if (
    mode === "floor" &&
    session.role !== "cashier" &&
    session.role !== "waiter"
  ) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const messages = sanitizeMessages(body.messages);
  if (messages.length === 0) {
    return NextResponse.json({ error: "empty_messages" }, { status: 400 });
  }

  // Phase D — an optional custom agent scopes this turn. Only dashboard mode
  // runs as an agent (the floor and wizard surfaces are their own realms). A
  // disabled or unknown agent id is refused rather than silently falling back
  // to the full assistant, so the caller can never think it is scoped when it
  // is not.
  let agentCard: EligibleAgentCard | null = null;
  const suggestionId = typeof body.suggestionId === "string" ? body.suggestionId.trim() : "";
  if (mode === "dashboard" && suggestionId) {
    // Issue #1546 Phase 2 — eligibility used to be checked with empty app and
    // feature lists, so a card that required either could never be offered.
    // Resolve the same trusted state the tool selector uses.
    const access = await loadTenantAccess();
    const cards = await eligibleAgentCards({
      businessId: session.businessId,
      businessType: access.industry,
      permissions: [...effectivePermissions],
      enabledApps: access.usableApps ?? [],
      enabledFeatures: access.taskFeatures
        ? Object.entries(access.taskFeatures)
            .filter(([, enabled]) => enabled === true)
            .map(([key]) => key)
        : [],
    });
    agentCard = cards.find((card) => card.assignmentId === suggestionId) ?? null;
    if (!agentCard) {
      return NextResponse.json({ error: "suggestion_unavailable" }, { status: 404 });
    }
  }

  // Wave 5 (issue #145, extended) — only dashboard mode (owner/manager) may
  // attach files (receipt/invoice images and PDF documents), matching
  // expense.categorize's existing scope. Validated images are persisted
  // best-effort in Media Library; PDFs stay one-turn ephemeral. On an invalid
  // data URL the whole request is refused rather than silently dropping the
  // attachment. The legacy single-object shape is still accepted.
  const { attachments, error: attachmentError } = parseChatAttachments(
    mode,
    body.attachments ?? body.attachment,
  );
  if (attachmentError) {
    return NextResponse.json(
      {
        error: "attachment_invalid",
          message: "پیوست معتبر نیست؛ تصویر JPG/PNG/WebP تا ۵ مگابایت، PDF تا ۱۰ مگابایت یا متن UTF-8، CSV و Markdown تا ۱ مگابایت انتخاب کنید.",
      },
      { status: 400 },
    );
  }
  try {
    if (!await verifyLibraryAttachments(session.businessId, effectivePermissions, attachments)) {
      return NextResponse.json({ error: "attachment_source_unavailable", message: "دسترسی به منبع پیوست تغییر کرده است؛ فایل را دوباره از کتابخانه انتخاب کنید." }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: "attachment_source_unavailable", message: "منبع پیوست اکنون در دسترس نیست." }, { status: 503 });
  }
  // PDF text layers are extracted once, before the turn starts.
  const preparedAttachments = await prepareAttachments(attachments);
  const allowActions = body.allowActions !== false;
  // The four standalone apps, plus the two values that mean "no app focus".
  // «workspace» is a work area inside Accounting, not an app of its own
  // (`apps.ts`), so it deliberately does NOT narrow the tool catalogue to an
  // app — a project turn is still an Accounting-scoped turn.
  const appFocusValues = new Set([
    "all",
    "accounting",
    "inventory",
    "growth",
    "crm",
    "website",
    "workspace",
    "floor",
  ]);
  const appFocus = typeof body.appFocus === "string" && appFocusValues.has(body.appFocus)
    ? body.appFocus
    : "all";
  /**
   * Issue #1546 Phase 2 — the compact assistant's current page is a hint, not
   * a grant. It is mapped through the same route→module→app registry the shell
   * uses, and the selector still intersects it with usable apps and permissions.
   */
  const routePath = typeof body.routePath === "string" &&
    body.routePath.startsWith("/") &&
    body.routePath.length <= 512
    ? body.routePath
    : null;
  const routeApp: AppKey | null = mode === "dashboard" && routePath
    ? appForPagePath(routePath)
    : null;
  const hasPresetTask =
    typeof body.task === "string" &&
    body.task.trim() !== "" &&
    body.task !== "general" &&
    body.task !== "custom";
  // The selector needs the tenant's app/feature state on every dashboard turn,
  // not only when a task lens is chosen. One cached read serves the agent-card
  // check, the task directive, and the tool selector.
  const access = hasPresetTask || mode === "dashboard" ? await loadTenantAccess() : null;
  const taskIndustry = access?.industry ?? null;
  const taskFeatures = access?.taskFeatures ?? null;
  /**
   * A client focus is clamped to an app this business can actually use. If it
   * names a disabled/unknown app it is dropped (never converted into a grant),
   * and the selector falls through to the route hint or the message/task lens.
   */
  const focusedApp: AppKey | null = APP_KEYS.includes(appFocus as AppKey) &&
    (access?.usableApps ? access.usableApps.includes(appFocus as AppKey) : true)
    ? (appFocus as AppKey)
    : null;
  const appFocusDirective =
    appFocus === "all" || (appFocus !== "workspace" && appFocus !== "floor" && !focusedApp)
      ? ""
      : `تمرکز این نوبت روی بخش «${appFocus}» است؛ فقط ابزارهای مجاز همین عضو را استفاده کن و این انتخاب هرگز مجوز تازه‌ای ایجاد نمی‌کند.`;
  // Issue #812 §7/§8 — the runtime mode's own directive is layer 2 of the
  // resolver, not part of the task directive. What is left here is the task
  // lens and the app focus, both of which narrow rather than widen.
  const taskDirective = [
    taskDirectiveFor({
      task: typeof body.task === "string" ? body.task : null,
      customTask: typeof body.customTask === "string" ? body.customTask : null,
      mode: mode === "floor" ? "floor" : "dashboard",
      eligibility: hasPresetTask
        ? {
            industry: taskIndustry,
            features: taskFeatures,
            permissions: guard.membership?.permissions ?? null,
          }
        : undefined,
    }),
    appFocusDirective,
  ]
    .filter(Boolean)
    .join("\n\n");

  const activeLocation = await resolveActiveLocation(session);
  const locationId = floorLocation?.id ?? activeLocation?.id ?? null;
  // Phase 37 & 39 — resolved through the gateway: the virtual key and model alias
  // for THIS business and branch are applied here. Routing/fallback stays in LiteLLM.
  const config = applyRuntimeModeAlias(
    await resolveAiConfigFor(session.businessId, locationId, { ensureVirtualKey: true }),
    modeRow,
  );
  if (!isPlatformAiConfigured(config)) {
    const reason = logAiRuntimeUnavailable(config, { businessId: session.businessId, locationId: locationId, surface: "chat" });
    return NextResponse.json(
      { error: "ai_unavailable", reason, message: "سرویس هوش مصنوعی هنوز توسط مدیر پلتفرم آماده نشده است." },
      { status: 503 },
    );
  }

  // Issue #812 §2 — the managed knowledge integration for this tenant, read
  // from the platform gateway settings. Resolved once per request, before the
  // stream starts, so a settings failure degrades to "no knowledge" rather
  // than a failed turn.
  const knowledgeSettings = knowledgeSettingsFromConfig(config);
  // The tool is offered only in dashboard mode and only for a tenant: the floor
  // and wizard surfaces are their own realms, and a platform support turn has
  // no tenant namespace to search.
  const knowledgeReady =
    mode === "dashboard" && knowledgeReadyFor(knowledgeSettings, session.businessId);

  // Phase B — the pre-request affordability gate replaces the credit
  // reservation. It refuses when the business is in AI debt or its wallet is
  // below the per-turn ceiling; it never holds money up front.
  const requestId = newAiRequestId();
  // Issue #812 §21 — which prompt layer versions shaped this turn, recorded on
  // the settlement so a change in behaviour is attributable to a publish.
  let promptLayers: ResolvedPromptLayers | null = null;
  /** The empty layer set, so the attribution call needs no null branch. */
  const EMPTY_PROMPT_LAYERS: ResolvedPromptLayers = {
    base: { version: null, scopeKey: BASE_PROMPT_SCOPE },
    mode: { version: null, scopeKey: "mode:auto" },
    agent: null,
    businessType: null,
    app: null,
    memoryScopes: [],
    toolCatalogue: false,
  };
  try {
    await gateAiTurn(session.businessId, config);
  } catch (err) {
    if (err instanceof AiWalletInsufficientError) {
      return NextResponse.json(
        { error: "ai_credit_required", message: "اعتبار هوش مصنوعی کافی نیست. کیف پول کسب‌وکار را شارژ کنید." },
        { status: 402 },
      );
    }
    throw err;
  }

  const { rows } = await query<{ name: string }>("SELECT name FROM businesses WHERE id = $1", [
    session.businessId,
  ]);
  // Issue #1110 — resolved once from trusted server context. `false` for
  // non-dashboard turns, whose prompt has no Workspace inventory anyway.
  const workspaceAiAvailable =
    mode === "dashboard"
      ? (await workspaceAccessFor(session.businessId, effectivePermissions)).available
      : false;
  const promptContext: PromptContext = {
    mode,
    businessName: rows[0]?.name ?? null,
    // Issue #1110 — the assistant must not mention, advertise or expose
    // My Workspace for a business that does not have it. One trusted decision
    // (industry + activation + deployment + effective permission) removes the
    // Workspace prompt inventory and tools.
    workspaceAiAvailable,
    // Issue #812 §15 — the tenant's own display unit. Storage stays integer
    // Rial; only the unit the business chose is spoken and written, so a
    // «ریال» business is never told «تومان».
    currencyDisplay: await resolveBusinessMoneyUnit(session.businessId),
    // Issue #808 §8 — wizard turns are scoped to the steps this industry walks,
    // in the prompt and in `propose_action`'s enum (see ai-service.ts).
    industry: wizardIndustry,
    currentStep: requestedStep || null,
    // GitHub #1586 — the exact allowed field ids/options and current draft the
    // wizard assistant may propose against.
    wizardSchemaLines:
      wizardSchema && wizardDraft
        ? setupSchemaPromptLines(wizardSchema, wizardDraft.values, wizardContext).join("\n")
        : null,
    userName: session.fullName,
    role: session.role,
    // Issue #812 §9 — the system agent's own narrowing allowlists. The tool
    // intersection in `runAgentTurn` still applies the member's permissions and
    // the app/location scope on top of these, so this can only narrow.
    agent: agentCard
      ? {
          id: agentCard.agentId,
          name: agentCard.agentName,
          instructions: agentCard.prompt,
          actionTypes: [],
        }
      : undefined,
    agentAllowlist: agentCard
      ? { tools: agentCard.allowedTools, actions: agentCard.allowedActions }
      : undefined,
  };
  const latestPrompt = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  // Issue #1546 Phase 2 — an assigned agent's own app focus is trusted server
  // context (the card was re-validated above). It narrows the tool offer like a
  // focus hint; the agent's tool allowlist and the member's permissions still
  // decide what may run.
  const agentFocus = agentCard?.appFocus ?? "all";
  const agentApp: AppKey | null = APP_KEYS.includes(agentFocus as AppKey)
    ? (agentFocus as AppKey)
    : null;
  const agentWorkspaceFocus = agentFocus === "workspace";

  // Best-effort transcript persistence (Wave 1, issue #141) — sits beside the
  // metered turn below, not inside it: it never touches billing and a
  // failure here must not fail an already-reserved turn.
  const requestedConversationId =
    typeof body.conversationId === "string" && body.conversationId.trim()
      ? body.conversationId.trim()
      : null;
  const requestedProjectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : null;
  if (requestedProjectId && (mode === "dashboard" || mode === "wizard")) {
    if (!workspaceAiAvailable) {
      return NextResponse.json(
        { error: "workspace_not_available", message: "«میز کار من» برای این کسب‌وکار در دسترس نیست." },
        { status: 403 },
      );
    }
    const project = await getProject({
      businessId: session.businessId,
      actorUserId: session.sub,
      projectId: requestedProjectId,
    });
    if (!project) {
      return NextResponse.json({ error: "project_forbidden", message: "به این پروژه دسترسی ندارید." }, { status: 403 });
    }
  }
  let conversationId: string | null = null;
  try {
    const conversation = await getOrCreateConversation({
      businessId: session.businessId,
      actorUserId: session.sub,
      mode,
      conversationId: requestedConversationId,
      firstMessageContent: latestPrompt,
      // A project link is set only when a new conversation is started; resuming
      // an existing one keeps whatever project it already carries.
      projectId: requestedProjectId,
    });
    conversationId = conversation.id;
    const userMessageId = await appendMessage({ conversationId, role: "user", content: latestPrompt });
    const sources = attachments.flatMap((attachment) => attachment.source ? [attachment.source] : []);
    if (sources.length) {
      await query(
        `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
         VALUES ($1, $2, 'ai.library.selected', 'ai_message', $3, $4::jsonb)`,
        [session.businessId, session.sub, userMessageId, JSON.stringify({ conversationId, sources })],
      );
    }
  } catch (err) {
    console.error("ai conversation persistence failed", err);
  }

  // Phase F — if this conversation belongs to a project, load the project's
  // standing instruction, notes and remembered facts and render them into the
  // prompt. Best-effort: a failure here degrades to a project-unaware turn, it
  // never fails the turn. Only dashboard/wizard turns carry a project.
  let projectContext: string | null = null;
  // The ambient project id for this turn. When set, project-scoped actions are
  // offered and their resolved id is injected into any proposal payload — the
  // model never names a project id (Phase F pt.2).
  let activeProjectId: string | null = null;
  if (workspaceAiAvailable && conversationId && (mode === "dashboard" || mode === "wizard")) {
    try {
      const projectId = await getConversationProjectId(session.businessId, conversationId);
      if (projectId) {
        const ctx = await getProjectPromptContext({
          businessId: session.businessId,
          actorUserId: session.sub,
          projectId,
        });
        if (!ctx) {
          return NextResponse.json({ error: "project_forbidden", message: "به این پروژه دسترسی ندارید." }, { status: 403 });
        }
        if (ctx) {
          activeProjectId = projectId;
          projectContext = buildProjectPromptContext(ctx);
          promptContext.projectContext = projectContext;
          // Phase F pt.5 — if the project pins a default agent and the request
          // did not name one of its own, run this turn as the pinned agent. A
          // request-level agentId always wins (it is already resolved above);
          // a disabled/deleted pin resolves to null and the turn stays the full
          // assistant. This can only NARROW the turn, never widen it.
          // Issue #812 §4 — a project no longer pins an agent. There is no
          // tenant agent to pin, and a system agent reaches a project through a
          // Superadmin assignment, never through a project setting.
          // Only when there is no scoped agent — an agent's action list is its
          // own, and a project does not widen it.
          if (!agentCard) promptContext.projectScoped = true;
        }
      }
    } catch (err) {
      console.error("ai project context load failed", err);
    }
  }

  // Phase G pt.2 — persist any IMAGE attachments this turn carried into the
  // Media Library, tagged with their provenance (from chat, and the
  // conversation/project they belong to). Best-effort and non-blocking: it
  // never throws and the turn proceeds regardless. Only dashboard/wizard turns
  // attach files (the same scope parseChatAttachments enforces), and only when
  // the conversation was actually persisted.
  if (conversationId && attachments.length > 0 && (mode === "dashboard" || mode === "wizard")) {
    void persistChatImageAttachments({
      businessId: session.businessId,
      userId: session.sub,
      conversationId,
      projectId: activeProjectId,
      attachments,
    }).catch((err) => console.error("ai chat attachment persistence failed", err));
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, data: unknown) => controller.enqueue(sse(event, data));

      void (async () => {
        try {
          // The code-built system prompt for this surface. The ctx is built
          // with the same attachment/retrieval facts runAgentTurn would use.
          // Phase 36c — the turn's task lens rides on top of it, so no invalid
          // task can leak into the prompt.
          // Issue #812 §8 — the ONE prompt resolver. It composes the platform
          // base policy, the runtime mode, the system agent, the business-type
          // and app fragments, this tenant's layered memory, the project
          // context and this turn's task, and only then the tool catalogue.
          // A published platform prompt version replaces one layer's text and
          // nothing else; an unpublished scope falls back to the code default.
          const resolved = await resolveSystemPrompt({
            ...promptContext,
            runtimeMode,
            businessId: session.businessId,
            agentKey: agentCard?.agentKey ?? null,
            businessType: promptContext.industry,
            appKey: focusedApp,
            hasAttachment: attachments.length > 0,
            // Issue #812 §2 — the knowledge tool is offered only when the
            // managed, tenant-isolated knowledge integration is configured.
            retrieval: knowledgeReady,
            taskContext: taskDirective || null,
            projectId: activeProjectId,
            memoryQuery: latestPrompt,
          });
          promptLayers = resolved.layers;
          const systemPrompt = resolved.systemPrompt;

          const reply = await runAgentTurn({
            config,
            mode,
            businessId: session.businessId,
            // Phase G — «مالِ من» in the workspace tools is this member and
            // only this member; the model never names a user id.
            actorUserId: session.sub,
            browserNavigation: mode === "dashboard",
            allowPlans: mode === "dashboard" && Boolean(conversationId),
            permissions: effectivePermissions,
            systemPrompt,
            floorScope:
              mode === "floor" && floorLocation && (session.role === "cashier" || session.role === "waiter")
                ? {
                    locationId: floorLocation.id,
                    userId: session.sub,
                    role: session.role,
                  }
                : undefined,
            promptContext,
            messages: withAttachmentContext(messages, preparedAttachments, mode),
            attachments: preparedAttachments,
            // GitHub #1586 — wizard tool schema is the step's typed fields.
            wizardSchema: wizardSchema ?? null,
            wizardContext,
            allowActions,
            // Issue #1546 — the existing task lens is a tool-routing hint only.
            task: typeof body.task === "string" ? body.task : null,
            runtimeMode,
            // Phase D — when the turn runs as a system agent, restrict the read
            // tools to its allowlist and the proposable actions to its action
            // list. Both are re-checked in runAgentTurn, so a hand-crafted
            // response naming an out-of-scope action is refused, not applied.
            // An empty read allowlist means "the persona names no tool", which
            // `agentToolsForTurn` already treats as no read restriction; passing
            // `[]` here used to strip every read tool instead.
            toolAllowlist:
              agentCard && agentCard.allowedTools.length > 0
                ? agentCard.allowedTools
                : undefined,
            actionTypes: (agentCard?.allowedActions ?? undefined) as ActionType[] | undefined,
            // Issue #812 §11 — App Focus narrows the live tool catalogue, not
            // just the prompt. A prompt line asking the model to focus is
            // guidance it may ignore; a catalogue without the other apps' tools
            // is a fact it cannot. The agent's own allowlist wins when both are
            // present, because `toolAllowlist` is intersected inside
            // `toolDefinitions` and an agent's narrowing is the narrower of the
            // two by construction.
            appFocus: focusedApp,
            // Issue #1546 Phase 2 — the server-resolved selection context. The
            // client focus and route path are hints; apps, features, branch
            // scope and the agent focus come from trusted state and can only
            // remove catalogue entries.
            toolSelection: {
              routeApp,
              agentApp,
              workspaceFocus: appFocus === "workspace" || agentWorkspaceFocus,
              enabledApps: access?.usableApps,
              enabledFeatures: taskFeatures ?? undefined,
              industry: access?.industry ?? null,
              branchScope: guard.membership?.locationScope ?? null,
              locationScoped: Boolean(locationId),
            },
            // Phase F pt.2 — a non-agent project turn also offers the
            // project-scoped action(s); runAgentTurn re-checks the enum.
            projectScoped: Boolean(activeProjectId) && !agentCard,
            stream: {
              onDelta: (content) => emit("delta", { content }),
              onToolCalls: () => emit("reset", {}),
              // Issue #1546 — safe, label-only progress while tools run. No
              // arguments, results, prompts or records cross this boundary.
              onToolProgress: (progress) => emit("tool", progress),
            },
            requestId,
            signal: request.signal,
            // Issue #812 §2/§3 — the managed knowledge integration and this
            // turn's tenant scope. The business id comes from the session, so
            // retrieval can only ever see this tenant's namespace.
            knowledge: knowledgeReady
              ? {
                  settings: knowledgeSettings,
                  scope: {
                    businessId: session.businessId,
                    locationId,
                    appKey: focusedApp ?? (appFocus === "workspace" ? "workspace" : null),
                    projectId: activeProjectId,
                  },
                }
              : undefined,
          });

          // Phase F pt.2 — a project-scoped proposal is addressed by the AMBIENT
          // project id, which the model never sees. Inject the resolved id into
          // the payload here so the confirm card, the audit and the apply call
          // all target this project and no other. The action was only offered
          // when activeProjectId was set, so this is the id it belongs to.
          if (
            reply.proposedAction &&
            ACTION_CATALOG[reply.proposedAction.type]?.projectScoped &&
            activeProjectId
          ) {
            reply.proposedAction = {
              ...reply.proposedAction,
              payload: {
                ...reply.proposedAction.payload,
                projectId: activeProjectId,
                // The memory came from the assistant, tagged so the project page
                // can show its provenance. A human's own memory posts 'user'.
                source: "ai",
              },
            };
          }
          // Phase B — settle the REAL cost against the platform wallet. The
          // gateway's reported USD (plus the platform margin) is preferred;
          // the token rates are the fallback when the gateway did not price
          // the turn. No reservation was held, so this is the only debit.
          const settlement = await settleAiTurn({
            businessId: session.businessId,
            requestId,
            config,
            usage: reply.usage,
            costUsd: reply.costUsd,
            attribution: {
              requestType: "chat",
              model: config.model,
              conversationId,
              locationId,
              userId: session.sub,
              // §12 — the issue's named attribution, as columns. A mode is not
              // decoration: `auto`, `instant` and `thinking` resolve different
              // LiteLLM aliases and therefore different prices, so a usage
              // report that cannot slice by mode cannot explain its own numbers.
              // Historical `deep_research` settlements keep the same column. The same holds for the system agent and the suggestion
              // card that invoked it.
              runtimeMode,
              systemAgentId: agentCard?.agentId ?? null,
              suggestionId: agentCard?.assignmentId ?? null,
              promptLayers: promptLayerKeys(promptLayers ?? EMPTY_PROMPT_LAYERS),
              promptVersions: promptLayerVersions(promptLayers ?? EMPTY_PROMPT_LAYERS),
              // §20 — app focus is a per-turn fact, recorded as one. It can
              // change between turns of the same conversation, so a
              // conversation-level value would be wrong for most turns.
              appFocus: focusedApp,
              metadata: { mode, runtimeMode },
            },
          });

          // GitHub #1586 — sanitize the model's field patch against the step
          // schema and write it to the shared FORM DRAFT only (never a domain
          // table, never progress). A stale revision is refused, not merged.
          let setupPatchPayload: Record<string, unknown> | null = null;
          let setupStatePayload: Record<string, unknown> | null = null;
          if (mode === "wizard" && wizardSchema && wizardDraft && requestedStep) {
            let draft = wizardDraft;
            if (reply.setupFieldPatch) {
              const sanitized = sanitizeSetupFieldPatch(
                wizardSchema,
                reply.setupFieldPatch.fields,
                wizardContext,
              );
              if (Object.keys(sanitized.accepted).length === 0) {
                setupPatchPayload = {
                  step: requestedStep,
                  conflict: false,
                  accepted: {},
                  rejected: sanitized.rejected,
                  needsReview: sanitized.needsReview,
                  summary: reply.setupFieldPatch.summary,
                  draft,
                };
              } else if (wizardDynamic) {
                const merged = mergeSetupPatch(
                  wizardSchema,
                  draft.values,
                  draft.fieldMeta,
                  sanitized.accepted,
                  "ai",
                  session.sub,
                );
                draft = { ...draft, values: merged.values, fieldMeta: merged.fieldMeta };
                setupPatchPayload = {
                  step: requestedStep,
                  conflict: false,
                  accepted: sanitized.accepted,
                  rejected: sanitized.rejected,
                  needsReview: sanitized.needsReview,
                  summary: reply.setupFieldPatch.summary,
                  draft,
                };
              } else {
                const applied = await applySetupDraftPatch({
                  businessId: session.businessId,
                  step: requestedStep,
                  expectedRevision: draft.revision,
                  patch: sanitized.accepted,
                  source: "ai",
                  actorUserId: session.sub,
                  context: wizardContext,
                });
                if (applied.ok) {
                  draft = applied.draft;
                  setupPatchPayload = {
                    step: requestedStep,
                    conflict: false,
                    accepted: applied.accepted,
                    rejected: applied.rejected,
                    needsReview: applied.needsReview,
                    summary: reply.setupFieldPatch.summary,
                    draft,
                  };
                } else if (applied.conflict) {
                  draft = applied.draft;
                  setupPatchPayload = {
                    step: requestedStep,
                    conflict: true,
                    accepted: {},
                    rejected: sanitized.rejected,
                    draft,
                  };
                } else {
                  setupPatchPayload = {
                    step: requestedStep,
                    conflict: false,
                    accepted: {},
                    rejected: sanitized.rejected,
                    draft,
                  };
                }
              }
            }
            const nextQuestion = nextSetupQuestion(wizardSchema, draft.values, wizardContext);
            setupStatePayload = {
              step: requestedStep,
              revision: draft.revision,
              complete: setupStepComplete(wizardSchema, draft.values, wizardContext),
              nextQuestion: nextQuestion?.question ?? null,
              nextField: nextQuestion?.field.id ?? null,
              draft,
            };
          }

          // GH #1567 F7 — the card shows the payload exactly as the audit row
          // stores (and the apply path runs) it, with the hash its approval
          // must present.
          const singleAction = reply.proposedPlan ? null : reply.proposedAction;
          const bound = singleAction ? boundProposal(singleAction) : null;
          const proposedAction = singleAction && bound
            ? { ...singleAction, payload: bound.payload }
            : singleAction;
          const auditId = singleAction
            ? await createAiActionAudit({
                businessId: session.businessId,
                actorUserId: session.sub,
                actorName: session.fullName,
                prompt: latestPrompt,
                proposal: singleAction,
                conversationId,
              })
            : null;

          let proposedPlan: ProposedPlan | null = null;
          let content = reply.content;
          if (reply.proposedPlan) {
            try {
              if (mode !== "dashboard" || !conversationId || !allowActions) throw new Error("plan_not_available");
              proposedPlan = await persistAiPlan({
                plan: reply.proposedPlan,
                businessId: session.businessId,
                actorUserId: session.sub,
                actorName: session.fullName,
                locationId,
                conversationId,
                projectId: activeProjectId,
                prompt: latestPrompt,
                content,
              });
            } catch {
              // No model or tenant data in this log. The plan transaction rolled
              // back, so the reply contains no card or executable audit ids.
              console.error("ai plan persistence failed");
              content = "ذخیرهٔ طرح تأیید نشد؛ هیچ گامی برای اجرا آماده نیست. لطفاً دوباره درخواست کنید.";
            }
          }

          // Phase E — persist the assistant turn, then attach a typed input
          // request to it when the model raised one. The request row links back
          // to this message so the transcript and the still-open card stay in
          // one join.
          let inputRequestId: string | null = null;
          if (conversationId && !proposedPlan) {
            const messageId = await appendMessage({
              conversationId,
              role: "assistant",
              content,
              proposal: proposedAction,
              auditId,
            }).catch((err) => {
              console.error("ai conversation persistence failed", err);
              return null;
            });
            if (reply.inputRequest && messageId) {
              const created = await createInputRequest({
                conversationId,
                messageId,
                spec: reply.inputRequest,
              }).catch((err) => {
                console.error("ai input request persistence failed", err);
                return null;
              });
              inputRequestId = created?.id ?? null;
            }
          }

          emit("done", {
            content,
            navigation: reply.navigation ?? null,
            guidedTour: reply.guidedTour ?? null,
            genUi: reply.genUi ?? null,
            proposedAction,
            ...(proposedPlan ? { proposedPlan } : {}),
            payloadHash: bound?.payloadHash ?? null,
            // Phase E — the typed input request (spec + its persisted id), so
            // the client can render the card and submit an answer against it.
            inputRequest: reply.inputRequest
              ? { id: inputRequestId, spec: reply.inputRequest }
              : null,
            auditId,
            conversationId,
            // GitHub #1586 — the sanitized field patch + refreshed draft for the
            // inline wizard assistant; domain writes stay on the form's own submit.
            setupPatch: setupPatchPayload,
            setupState: setupStatePayload,
            // What this turn actually cost, so the client can say so under the
            // reply. It replaces the pre-send estimate card, which charged the
            // user an extra round trip and a tap to show a *guess*.
            costRial: settlement.chargedRial,
          });
        } catch (err) {
          // Issue #812 §16 — a turn that failed *after* the provider was
          // reached still cost money, and that cost is never lost: whatever the
          // failed turn had already accrued is settled here, against the same
          // request id the successful path would have used. Settlement is
          // idempotent per request id, so this can never double-charge.
          const accrued = accruedUsageOf(err);
          if (accrued) {
            try {
              await settleAiTurn({
                businessId: session.businessId,
                requestId,
                config,
                usage: accrued.usage,
                costUsd: accrued.costUsd,
                attribution: {
                  requestType: "chat",
                  model: config.model,
                  conversationId,
                  locationId,
                  userId: session.sub,
                  note: "failed_turn",
                  // §12 — a failed turn carries the same attribution as a
                  // successful one. §16's whole point is that a partial or
                  // failed call still costs money and still has to be
                  // attributable, so the dimensions are filled in here too
                  // rather than only on the happy path.
                  runtimeMode,
                  systemAgentId: agentCard?.agentId ?? null,
                  suggestionId: agentCard?.assignmentId ?? null,
                  promptLayers: promptLayerKeys(promptLayers ?? EMPTY_PROMPT_LAYERS),
                  promptVersions: promptLayerVersions(promptLayers ?? EMPTY_PROMPT_LAYERS),
                  // §20 — the same per-turn facts on the failure path. §16 says a
                  // failed turn still cost money; §20 says it is still a turn, and
                  // "which app, which prompt version" is what explains it.
                  appFocus: focusedApp,
                  metadata: { mode, runtimeMode, status: "failed" },
                },
              });
            } catch (settleErr) {
              console.error("ai chat failed-turn settlement failed", {
                requestId,
                error: settleErr instanceof Error ? settleErr.message : String(settleErr),
              });
            }
          }
          // A turn that failed before the provider answered cost nothing, so
          // nothing is settled.
          if (err instanceof AiError) {
            console.error("ai chat provider error", {
              requestId,
              businessId: session.businessId,
              locationId,
              mode,
              code: err.code,
              status: err.providerError?.status ?? null,
              detail: providerErrorReason(err.providerError),
            });
            emit("error", { error: err.code, message: err.message, requestId });
          } else {
            console.error("ai chat unexpected error", {
              requestId,
              businessId: session.businessId,
              locationId,
              mode,
              error: err instanceof Error ? err.message : String(err),
            });
            emit("error", { error: "ai_unknown", message: "خطای غیرمنتظره در دستیار." });
          }
        } finally {
          controller.close();
        }
      })();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
