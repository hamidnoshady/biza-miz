/**
 * The agent loop: talk to the configured OpenAI-compatible provider, run the
 * read-only tools it asks for, and surface any mutation as a proposed action for
 * human confirmation. Nothing here mutates business data.
 */
import {
  ACTION_CATALOG,
  buildSystemPrompt,
  chatCompletionsUrl,
  isKnownAction,
  KNOWLEDGE_TOOL_NAME,
  PROPOSE_SETUP_FIELDS_TOOL,
  toolDefinitions,
  type ActionType,
  type AgentMode,
  type AiConfig,
  type OpenAiTool,
  type ProposedAction,
  type PromptContext,
  BASE_ACTION_TYPES,
  PROJECT_ACTION_TYPES,
} from "./ai";
import { runReadTool, type FloorReadScope, type ToolResult } from "./ai-tools";
import { externalToolsForTurn } from "./mcp/outbound/service";
import { explicitlyRequestedPageNavigation } from "./ai-navigation-intent";
import { listExpenseCategoryAccounts } from "./expense-service";
import { validateInputRequest, type InputRequestSpec } from "./ai-input-protocol";
import { estimateTokens, type AiTokenUsage } from "./ai-billing";
import { parseResponseCostHeader } from "./ai-gateway";
import { normalizeProviderError, tenantProviderErrorMessage, type NormalizedProviderError } from "./ai-provider-errors";
import {
  formatKnowledgeForPrompt,
  knowledgeReadyFor,
  retrieveTenantKnowledge,
  type KnowledgeGatewaySettings,
  type KnowledgeScope,
} from "./ai-knowledge-gateway";
import {
  allowedAiActions,
  filterAiToolsByPermissions,
} from "./ai-capabilities";
import type { Permission } from "./permissions";
import { MAX_AI_PLAN_STEPS, type DraftPlan, type DraftPlanStep } from "./ai-plan-shared";
import { aiPlanStepRisk } from "./ai-plan-policy";
import type { AppKey } from "./apps";
import type { SetupFieldSchema, SetupSchemaContext } from "./setup-fields";
import { selectAiTools, type AiToolSelectionContext } from "./ai-tool-selection";
import { toolProgressEvent, type AiToolProgressEvent } from "./ai-tool-progress";
import {
  logAiTurnDiagnostics,
  recordRound,
  startTurnDiagnostics,
} from "./ai-latency";
import { parseGenUiBlocks, type GenUiBlock } from "./ai-genui";
import {
  buildReceiptExtractionPrompt,
  parseReceiptExtractionReply,
  RECEIPT_EXTRACTION_SYSTEM_PROMPT,
  RECEIPT_EXTRACTION_USER_PROMPT,
  type ReceiptAccountCandidate,
  type ReceiptDraftFields,
} from "./ai-receipt";

export type { ProposedAction };

export interface SetupFieldPatchReply {
  /** Unsanitized model proposal — the route validates it against the step schema before any draft update. */
  fields: Record<string, unknown>;
  summary: string;
}

export interface AgentReply {
  content: string;
  /** GitHub #1586 — the wizard's inline field-patch proposal (never applied here). */
  setupFieldPatch?: SetupFieldPatchReply | null;
  /** Registered tenant route resolved server-side; client revalidates before navigation. */
  navigation?: { featureId: string; label: string } | null;
  /** Server-resolved, read-only walkthrough ID; browser rechecks permission. */
  guidedTour?: { guideId: string } | null;
  /** Server-built, validated blocks from a registered report source (issue #1140 §A4). */
  genUi?: GenUiBlock[] | null;
  proposedAction: ProposedAction | null;
  /** In-app dashboard only; no step has an audit id until the chat route stores the whole plan. */
  proposedPlan?: DraftPlan | null;
  /**
   * Phase E — a typed input request the model raised this turn (a choice, a
   * multi-choice or a form). Mutually exclusive with `proposedAction`: a turn
   * either asks the user for input or proposes a write, never both. Null when
   * the turn neither asked nor proposed.
   */
  inputRequest: InputRequestSpec | null;
  usage: AiTokenUsage;
  /**
   * LiteLLM's reported cost for this turn, summed across every response round
   * (USD). Null when the proxy omitted cost; settlement then uses the configured
   * non-gateway cost fallback rather than treating the turn as free.
   */
  costUsd: number | null;
  /**
   * Every app-owned function tool this turn invoked, with the date range it
   * read when applicable. Stored as conversation/audit trace; the retired
   * app-owned semantic answer cache no longer consumes this shape.
   */
  toolCalls: AgentToolCallTrace[];
}

export interface AgentToolCallTrace {
  name: string;
  /** Inclusive business-date range the call read, when the tool took one. */
  dateFrom?: string;
  dateTo?: string;
}

interface ProviderToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/**
 * A multimodal user-message content part (Wave 5, issue #145). Only ever used
 * for the isolated receipt-extraction call below — the main conversation
 * loop stays plain-text, so an attached image is never resent on every tool
 * round.
 */
type ProviderContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };


interface ProviderMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ProviderContentPart[] | null;
  tool_calls?: ProviderToolCall[];
  tool_call_id?: string;
}

export interface AiProviderRequestDiagnostics {
  requestId?: string;
  endpoint: "chat_completions";
  url: string;
  model: string;
  credentialSource: "tenant_virtual_key" | "gateway_master_key" | "platform_key" | "missing";
  streaming: boolean;
  streamOptions: boolean;
  toolCount: number;
  functionToolCount: number;
  mcpToolCount: number;
  toolTypes: string[];
  fallbackCount: number;
  hasFallbacks: boolean;
  hasMcpTools: boolean;
}

function credentialSource(config: AiConfig): AiProviderRequestDiagnostics["credentialSource"] {
  const runtime = config as AiConfig & {
    tenantVirtualKeyResolved?: boolean;
    tenantVirtualKeyRequired?: boolean;
  };
  if (config.gateway?.authKey && runtime.tenantVirtualKeyResolved) return "tenant_virtual_key";
  if (config.gateway?.authKey) return "gateway_master_key";
  if (config.apiKey) return "platform_key";
  return "missing";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateJsonSchemaObject(schema: unknown, path: string, errors: string[]): void {
  if (!isRecord(schema)) {
    errors.push(`${path}: parameters must be a JSON object`);
    return;
  }
  if (schema.type !== "object") {
    errors.push(`${path}.type: root schema must be object`);
  }
  const properties = schema.properties;
  if (properties !== undefined && !isRecord(properties)) {
    errors.push(`${path}.properties: must be an object when present`);
  }
  const required = schema.required;
  if (required !== undefined) {
    if (!Array.isArray(required) || required.some((item) => typeof item !== "string")) {
      errors.push(`${path}.required: must be an array of strings`);
    } else if (isRecord(properties)) {
      for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          errors.push(`${path}.required: ${key} is not defined in properties`);
        }
      }
    }
  }
}

/**
 * Validate the exact function-tool catalogue before it reaches LiteLLM/OpenAI.
 * A single malformed definition makes the entire chat-completions request a 400;
 * failing locally gives operators a precise application error instead.
 */
export function validateOpenAiTools(tools: unknown[]): string[] {
  const errors: string[] = [];
  const names = new Set<string>();
  tools.forEach((tool, index) => {
    const path = `tools[${index}]`;
    if (!isRecord(tool)) {
      errors.push(`${path}: tool must be an object`);
      return;
    }
    if (tool.type !== "function") {
      errors.push(`${path}.type: only OpenAI function tools are allowed in core chat`);
      return;
    }
    if (!isRecord(tool.function)) {
      errors.push(`${path}.function: missing function definition`);
      return;
    }
    const fn = tool.function;
    const name = typeof fn.name === "string" ? fn.name.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      errors.push(`${path}.function.name: invalid OpenAI function name`);
    } else if (names.has(name)) {
      errors.push(`${path}.function.name: duplicate tool name ${name}`);
    } else {
      names.add(name);
    }
    if (typeof fn.description !== "string" || !fn.description.trim()) {
      errors.push(`${path}.function.description: description is required`);
    }
    validateJsonSchemaObject(fn.parameters, `${path}.function.parameters`, errors);
  });
  return errors;
}

export interface InboundMessage {
  role: "user" | "assistant";
  content: string;
}

/** Supplies data only for the tool names exposed by the active agent mode. */
export type ReadToolRunner = (
  name: string,
  args: Record<string, unknown>,
) => Promise<ToolResult>;

const MAX_TOOL_ROUNDS = 6;
const REQUEST_TIMEOUT_MS = 60_000;
/**
 * Issue #1546 — the whole-turn budget. Before this, the only limit was the
 * 60 s per-round timeout times six rounds, so a slow turn could occupy the
 * request for ~6 minutes with no user-visible end. Every round now takes the
 * smaller of its own timeout and what is left of this budget, and a turn that
 * runs out returns a clear partial-result error instead of a silent hang.
 * Provider retries/fallbacks stay LiteLLM's job (see
 * docs/architecture/ai-subsystem-architecture.md); the application retries no
 * generation and no tool execution.
 */
const TURN_DEADLINE_MS = 90_000;

function providerHeaders(config: AiConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    // Phase 37 — a gateway deployment authenticates the call with the calling
    // business's virtual key when one has been provisioned; every other
    // deployment sends the platform key exactly as it always has.
    Authorization: `Bearer ${config.gateway?.authKey || config.apiKey}`,
  };
}

interface ProviderStreamCallbacks {
  onDelta?: (content: string) => void;
  onToolCalls?: () => void;
  /** Issue #1546 — safe, label-only progress for the tools this turn runs. */
  onToolProgress?: (event: AiToolProgressEvent) => void;
}

interface ProviderStreamDelta {
  content?: string | null;
  tool_calls?: {
    index?: number;
    id?: string;
    type?: "function";
    function?: { name?: string; arguments?: string };
  }[];
}

interface ProviderStreamChunk {
  choices?: { delta?: ProviderStreamDelta }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function fallbackUsage(messages: ProviderMessage[], content: string): AiTokenUsage {
  return {
    // Some compatible gateways omit usage. Charge a documented conservative
    // fallback rather than letting metered calls bypass the ledger altogether.
    inputTokens: estimateTokens(JSON.stringify(messages)),
    outputTokens: estimateTokens(content),
  };
}

function providerUsage(
  usage: { prompt_tokens?: number; completion_tokens?: number } | undefined,
  fallback: AiTokenUsage,
): AiTokenUsage {
  const promptTokens = Number(usage?.prompt_tokens);
  const completionTokens = Number(usage?.completion_tokens);
  return Number.isFinite(promptTokens) && Number.isFinite(completionTokens)
    ? {
        inputTokens: Math.max(0, Math.floor(promptTokens)),
        outputTokens: Math.max(0, Math.floor(completionTokens)),
      }
    : fallback;
}

/**
 * Phase 38b — the gateway prices every completion from its own model-cost map
 * and reports the figure on the response. A direct vendor never sets the
 * header, which is exactly the fallback: no figure means the settlement
 * prices from the token rates, never from zero.
 */
function responseCostUsd(response: Response): number | null {
  return parseResponseCostHeader(response.headers.get("x-litellm-response-cost"));
}

/**
 * Reads one OpenAI-compatible SSE response. Tool-call fragments are reassembled
 * before the normal agent loop sees them; visible text is forwarded immediately
 * so the dashboard can render a genuine streamed answer.
 */
async function readStreamingProviderResponse(
  response: Response,
  messages: ProviderMessage[],
  callbacks: ProviderStreamCallbacks,
  /** Issue #1546 — marks the first generated token for the round's TTFT. */
  onFirstActivity?: () => void,
): Promise<Omit<ProviderResult, "timings" | "protocolFallback">> {
  if (!response.body) throw new AiError("ai_provider", "پاسخ جریانی سرویس هوش مصنوعی نامعتبر بود.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map<number, ProviderToolCall>();
  let content = "";
  let buffer = "";
  let sawToolCalls = false;
  let providerReportedUsage: ProviderStreamChunk["usage"];

  function consumeData(raw: string) {
    if (!raw || raw === "[DONE]") return;
    let chunk: ProviderStreamChunk;
    try {
      chunk = JSON.parse(raw) as ProviderStreamChunk;
    } catch {
      return;
    }
    if (chunk.usage) providerReportedUsage = chunk.usage;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;

    if (typeof delta.content === "string" && delta.content) {
      onFirstActivity?.();
      content += delta.content;
      callbacks.onDelta?.(delta.content);
    }

    if (!delta.tool_calls?.length) return;
    if (!sawToolCalls) {
      sawToolCalls = true;
      onFirstActivity?.();
      // A provider normally emits no natural-language content in a tool turn.
      // If one does, the client clears the provisional text before the next,
      // final response begins.
      callbacks.onToolCalls?.();
    }
    for (const part of delta.tool_calls) {
      const index = Number.isInteger(part.index) ? part.index! : 0;
      const previous = toolCalls.get(index) ?? {
        id: part.id ?? `stream-tool-${index}`,
        type: "function" as const,
        function: { name: "", arguments: "" },
      };
      if (part.id) previous.id = part.id;
      if (part.function?.name) previous.function.name = part.function.name;
      if (part.function?.arguments) previous.function.arguments += part.function.arguments;
      toolCalls.set(index, previous);
    }
  }

  function consumeLine(line: string) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    consumeData(trimmed.slice(5).trim());
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) consumeLine(line);
    }
    buffer += decoder.decode();
    if (buffer) consumeLine(buffer);
  } finally {
    reader.releaseLock();
  }

  const assembledToolCalls = [...toolCalls.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, call]) => call);
  const message: ProviderMessage = {
    role: "assistant",
    content: content || null,
    ...(assembledToolCalls.length > 0 ? { tool_calls: assembledToolCalls } : {}),
  };
  return {
    message,
    usage: providerUsage(providerReportedUsage, fallbackUsage(messages, content)),
    costUsd: responseCostUsd(response),
  };
}

/** One completed provider round: its message, tokens, gateway cost and timing. */
interface ProviderResult {
  message: ProviderMessage;
  usage: AiTokenUsage;
  costUsd: number | null;
  /** Issue #1546 — how long the round took and how long its first token took. */
  timings: { ttftMs: number | null; totalMs: number };
  /** The stream_options protocol retry fired; not a generation retry. */
  protocolFallback: boolean;
}

async function callProvider(
  config: AiConfig,
  messages: ProviderMessage[],
  tools: ReturnType<typeof toolDefinitions>,
  stream?: ProviderStreamCallbacks,
  requestId?: string,
  parentSignal?: AbortSignal,
  /** Issue #1546 — the whole-turn budget this round must fit inside. */
  budget?: { roundTimeoutMs: number; turnDeadlineAt: number },
): Promise<ProviderResult> {
  const startedAt = performance.now();
  let firstActivityAt: number | null = null;
  const markFirstActivity = () => {
    if (firstActivityAt === null) firstActivityAt = performance.now();
  };
  const controller = new AbortController();
  const roundTimeoutMs = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, budget?.roundTimeoutMs ?? REQUEST_TIMEOUT_MS));
  const timer = setTimeout(() => controller.abort(), roundTimeoutMs);
  let protocolFallback = false;
  const signal = parentSignal ? AbortSignal.any([controller.signal, parentSignal]) : controller.signal;
  const url = chatCompletionsUrl(config.baseUrl);
  const toolErrors = validateOpenAiTools(tools);
  const requestDiagnostics: AiProviderRequestDiagnostics = {
    ...(requestId ? { requestId } : {}),
    endpoint: "chat_completions",
    url,
    model: config.model,
    credentialSource: credentialSource(config),
    streaming: Boolean(stream),
    streamOptions: Boolean(stream),
    toolCount: tools.length,
    functionToolCount: tools.length,
    mcpToolCount: 0,
    toolTypes: tools.length > 0 ? ["function"] : [],
    fallbackCount: 0,
    hasFallbacks: false,
    hasMcpTools: false,
  };
  if (toolErrors.length > 0) {
    throw new AiError(
      "ai_invalid_tools",
      "تعریف ابزارهای هوش مصنوعی معتبر نیست و درخواست ارسال نشد.",
      toolErrors.join("; "),
      undefined,
      requestDiagnostics,
    );
  }

  let res: Response;
  try {
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: config.temperature,
      max_tokens: config.maxOutputTokens,
      stream: Boolean(stream),
    };
    if (stream) {
      // OpenAI-compatible APIs include final usage in the terminal stream
      // chunk when this option is supported; a conservative fallback remains
      // in place for gateways that omit it.
      body.stream_options = { include_usage: true };
    }
    // Some OpenAI-compatible gateways reject an explicit empty tools array.
    // The app sends its own permission-filtered OpenAI function tools only;
    // LiteLLM routing/fallback is configured proxy-side, and the independent
    // POS `/api/mcp` connector is not registered as a proxy tool.
    if (tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    res = await fetch(url, {
      method: "POST",
      headers: providerHeaders(config),
      body: JSON.stringify(body),
      signal,
    });
    // Some OpenAI-compatible gateways accept streaming but not the optional
    // usage trailer. Retry the same non-mutating provider request once without
    // it; the documented conservative usage fallback still protects billing.
    if (stream && res.status === 400) {
      const fallbackBody = { ...body };
      delete fallbackBody.stream_options;
      requestDiagnostics.streamOptions = false;
      res = await fetch(url, {
        method: "POST",
        headers: providerHeaders(config),
        body: JSON.stringify(fallbackBody),
        signal,
      });
      protocolFallback = true;
    }
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      // Issue #1546 — the three abort causes are different states to a member
      // and to the ledger, so they are not folded into one "timeout".
      if (parentSignal?.aborted) {
        throw new AiError("ai_cancelled", "پاسخ‌گویی لغو شد.", undefined, undefined, requestDiagnostics);
      }
      if (budget && Date.now() >= budget.turnDeadlineAt - 500) {
        throw new AiError(
          "ai_turn_deadline",
          "زمان مجاز این پاسخ تمام شد؛ آنچه آماده شد ارسال می‌شود و پاسخ کامل نیست.",
          undefined,
          undefined,
          requestDiagnostics,
        );
      }
      throw new AiError("ai_timeout", "پاسخ سرویس هوش مصنوعی به‌موقع نرسید.", undefined, undefined, requestDiagnostics);
    }
    throw new AiError("ai_network", "اتصال به سرویس هوش مصنوعی برقرار نشد.", undefined, undefined, requestDiagnostics);
  }
  clearTimeout(timer);

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const providerError = normalizeProviderError(res.status, body);
    if (res.status === 401 || res.status === 403) {
      throw new AiError("ai_auth", tenantProviderErrorMessage(res.status), body, providerError, requestDiagnostics);
    }
    // The gateway's own throttles (RPM/TPM per deployment, per-key budgets)
    // answer 429. It is a transient, self-healing state — and since migration
    // 0168 the platform no longer mirrors key budgets, a 429 with wallet
    // credit left really is a proxy-side throttle, not a billing stop.
    if (res.status === 429) {
      throw new AiError("ai_rate_limited", tenantProviderErrorMessage(res.status), body, providerError, requestDiagnostics);
    }
    throw new AiError("ai_provider", tenantProviderErrorMessage(res.status), body, providerError, requestDiagnostics);
  }

  if (stream && res.headers.get("content-type")?.includes("text/event-stream")) {
    const result = await readStreamingProviderResponse(res, messages, stream, markFirstActivity);
    const totalMs = performance.now() - startedAt;
    return {
      ...result,
      timings: {
        ttftMs: firstActivityAt === null ? null : Math.round(firstActivityAt - startedAt),
        totalMs: Math.round(totalMs),
      },
      protocolFallback,
    };
  }

  const json = (await res.json()) as {
    choices?: { message?: ProviderMessage }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const message = json.choices?.[0]?.message;
  if (!message) throw new AiError("ai_provider", "پاسخ سرویس هوش مصنوعی نامفهوم بود.");

  return {
    message,
    usage: providerUsage(json.usage, fallbackUsage(messages, textOf(message.content))),
    costUsd: responseCostUsd(res),
    // A non-streamed round has no separate first-token moment to observe.
    timings: { ttftMs: Math.round(performance.now() - startedAt), totalMs: Math.round(performance.now() - startedAt) },
    protocolFallback,
  };
}

/** The assistant's own replies are always plain text; only a user turn ever carries multimodal parts. */
function textOf(content: ProviderMessage["content"]): string {
  return typeof content === "string" ? content : "";
}

export class AiError extends Error {
  /**
   * Phase 6 of issue #812 — provider usage/cost already incurred before this
   * failure. A multi-round turn pays the provider on every round, so a
   * timeout, network break or cancellation after round N has already spent
   * real money. Losing that figure undercharges the business/platform ledger.
   *
   * The value is attached by `runAgentTurn` as the failure propagates out of
   * the loop, so a caller can settle exactly what was incurred and no more.
   * `settleAiTurn` is idempotent per request id, so settling here and then
   * settling the same id again can never double-charge.
   */
  public accruedUsage?: AiTurnAccrual;
  constructor(
    public code: string,
    message: string,
    public detail?: string,
    public providerError?: NormalizedProviderError,
    public requestDiagnostics?: AiProviderRequestDiagnostics,
  ) {
    super(message);
    this.name = "AiError";
  }
}

/** Usage/cost a failed turn had already incurred with the provider. */
export interface AiTurnAccrual {
  usage: AiTokenUsage;
  costUsd: number | null;
}

/**
 * Reads the accrual off any thrown value. Only `runAgentTurn` writes it, so a
 * failure raised before the provider was ever reached (validation, an unknown
 * tool) answers null and the caller settles nothing.
 */
export function accruedUsageOf(err: unknown): AiTurnAccrual | null {
  if (!err || typeof err !== "object") return null;
  const accrued = (err as { accruedUsage?: unknown }).accruedUsage;
  if (!accrued || typeof accrued !== "object") return null;
  const usage = (accrued as { usage?: unknown }).usage;
  if (!usage || typeof usage !== "object") return null;
  const inputTokens = Number((usage as { inputTokens?: unknown }).inputTokens);
  const outputTokens = Number((usage as { outputTokens?: unknown }).outputTokens);
  if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) return null;
  const costUsd = (accrued as { costUsd?: unknown }).costUsd;
  return {
    usage: { inputTokens, outputTokens },
    costUsd: typeof costUsd === "number" && Number.isFinite(costUsd) ? costUsd : null,
  };
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toProposedAction(args: Record<string, unknown>): ProposedAction | null {
  if (!isKnownAction(args.type)) return null;
  const payload =
    args.payload && typeof args.payload === "object"
      ? (args.payload as Record<string, unknown>)
      : {};
  return {
    type: args.type,
    title: typeof args.title === "string" ? args.title : "پیشنهاد تغییر",
    summary: typeof args.summary === "string" ? args.summary : "",
    payload,
  };
}

const PROPOSE_PLAN = "propose_plan";

// Derive the plan schema from the exact selected `propose_action` declaration.
// A plan must not widen the action enum (including feature/agent/project scope).
function planTool(single: OpenAiTool): OpenAiTool {
  const step = single.function.parameters;
  return {
    type: "function",
    function: {
      name: PROPOSE_PLAN,
      description: "برای چند تغییر مرتبط به جای propose_action یک طرح مرتب دو تا شش‌گامی بساز. هر گام جداگانه بررسی و تأیید می‌شود و هیچ تغییری خودکار نیست. مقادیر نامشخص یا خروجی گام قبلی را حدس نزن.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          summary: { type: "string" },
          steps: {
            type: "array", minItems: 2, maxItems: MAX_AI_PLAN_STEPS,
            items: {
              ...step,
              properties: {
                ...step.properties as Record<string, unknown>,
                dependsOn: {
                  type: "array", items: { type: "integer" },
                  description: "شمارهٔ گام‌های قبلی که باید اجرا شده باشند؛ شماره‌ها از ۱ شروع می‌شوند.",
                },
                evidence: {
                  type: "array", maxItems: 3, items: { type: "string" },
                  description: "نام کوتاه گزارش یا سندی که این پیشنهاد بر آن تکیه دارد؛ بدون پیوند.",
                },
              },
            },
          },
        },
        required: ["title", "steps"],
        additionalProperties: false,
      },
    },
  };
}

function planText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return Array.from(value.slice(0, limit * 2), (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
      ? " " : character;
  }).join("").trim().slice(0, limit);
}

function toDraftPlan(args: Record<string, unknown>, allowed: ReadonlySet<unknown>, projectScoped: boolean): DraftPlan | null {
  const title = planText(args.title, 120);
  if (!title || !Array.isArray(args.steps) || args.steps.length < 2 || args.steps.length > MAX_AI_PLAN_STEPS) return null;
  const steps: DraftPlanStep[] = [];
  for (const raw of args.steps) {
    const id = steps.length + 1;
    if (!isRecord(raw) || !isRecord(raw.payload) || !planText(raw.title, 120) || !planText(raw.summary, 500)) return null;
    const action = toProposedAction(raw);
    if (!action || !allowed.has(action.type) || (ACTION_CATALOG[action.type].projectScoped && !projectScoped)) return null;
    if (raw.dependsOn !== undefined && (!Array.isArray(raw.dependsOn) || raw.dependsOn.length >= id ||
      raw.dependsOn.some((dependency) => !Number.isInteger(dependency) || dependency < 1 || dependency >= id) ||
      new Set(raw.dependsOn).size !== raw.dependsOn.length)) return null;
    const evidence = Array.isArray(raw.evidence)
      ? raw.evidence.slice(0, 3).map((value) => planText(value, 160)).filter(Boolean).map((label) => ({ label }))
      : [];
    steps.push({
      id,
      proposedAction: { ...action, title: planText(action.title, 120) || ACTION_CATALOG[action.type].label, summary: planText(action.summary, 500) },
      ...(raw.dependsOn?.length ? { dependsOn: raw.dependsOn as number[] } : {}),
      ...(evidence.length ? { evidence } : {}),
      ...aiPlanStepRisk(action),
    });
  }
  return { title, summary: planText(args.summary, 500), steps };
}

/**
 * A file attached to one turn only (Wave 5, issue #145, extended to PDFs).
 * Nothing here is ever persisted — not to the conversation transcript, not to
 * any table or object storage. An image is used for exactly one isolated
 * vision call; a PDF has its text extracted server-side and travels inline.
 * `kind` is optional so callers predating the PDF extension keep working —
 * it is derived from the data URL when absent.
 */
export interface ChatAttachment {
  source?: import("./ai-attachment-source").AiAttachmentSource;
  kind?: "image" | "pdf" | "text" | "office";
  dataUrl?: string;
  /** PDF only — the extracted text layer, ready to hand to the model. */
  extractedText?: string | null;
  /** PDF only — the extraction hit MAX_PDF_TEXT_CHARS. */
  truncated?: boolean;
  name?: string;
}

/** Derives the kind for legacy attachments that only carry a data URL. */
export function attachmentKind(attachment: ChatAttachment): "image" | "pdf" | "text" | "office" {
  if (attachment.kind) return attachment.kind;
  return attachment.dataUrl?.startsWith("data:application/pdf") ? "pdf" : "image";
}

/** Normalizes the legacy single-attachment option into the attachment list. */
function normalizeAttachments(
  attachments: ChatAttachment[] | undefined,
  legacy: ChatAttachment | undefined,
): ChatAttachment[] {
  const list = attachments && attachments.length > 0 ? attachments : legacy ? [legacy] : [];
  return list.map((attachment) => ({
    ...attachment,
    kind: attachmentKind(attachment),
  }));
}

interface ReceiptExtractionResult {
  fields: ReceiptDraftFields | null;
  usage: AiTokenUsage;
  costUsd: number | null;
}

/**
 * One isolated, non-streaming, tool-less provider call that asks the same
 * configured platform provider (both defaults are vision-capable models) to
 * read a receipt image and return structured JSON. Deliberately its own
 * request rather than folding the image into the main conversation loop —
 * that would resend the image bytes on every later tool round.
 */
async function extractReceiptDraft(
  config: AiConfig,
  dataUrl: string,
  signal?: AbortSignal,
  expenseAccounts?: ReceiptAccountCandidate[],
): Promise<ReceiptExtractionResult> {
  // The tenant's own expense chart is the only vocabulary the model may answer
  // with, and its reply is filtered by the same list (issue #832 §13) — a
  // hard-coded F&B code set categorises nothing for a customised chart.
  const systemPrompt = expenseAccounts ? buildReceiptExtractionPrompt(expenseAccounts) : RECEIPT_EXTRACTION_SYSTEM_PROMPT;
  const convo: ProviderMessage[] = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: [
        { type: "text", text: RECEIPT_EXTRACTION_USER_PROMPT },
        { type: "image_url", image_url: { url: dataUrl } },
      ],
    },
  ];
  try {
    const result = await callProvider(config, convo, [], undefined, undefined, signal);
    return {
      fields: parseReceiptExtractionReply(
        textOf(result.message.content),
        expenseAccounts?.map((account) => account.code),
      ),
      usage: result.usage,
      costUsd: result.costUsd,
    };
  } catch {
    return { fields: null, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: null };
  }
}

/** Wave 7 — the signature-relevant shape of one tool call: name + date range. */
function traceOf(name: string, args: Record<string, unknown>): AgentToolCallTrace {
  const trace: AgentToolCallTrace = { name };
  if (typeof args.dateFrom === "string") trace.dateFrom = args.dateFrom;
  if (typeof args.dateTo === "string") trace.dateTo = args.dateTo;
  return trace;
}

/**
 * Run one user turn to completion: resolve any read-tool calls server-side, and
 * stop as soon as the model proposes an action (returned for confirmation) or
 * produces a plain text answer.
 */export async function runAgentTurn(opts: {
  config: AiConfig;
  mode: AgentMode;
  /** Tenant turns provide this. Platform support supplies executeReadTool instead. */
  businessId?: string;
  /** Present only for the cashier/waiter assistant; it constrains all floor reads. */
  floorScope?: FloorReadScope;
  /**
   * Phase G — the signed-in member. The workspace read tools resolve «مالِ من»
   * from this and from nothing else; a model-supplied user id is never
   * accepted. Absent, those tools decline instead of widening their scope.
   */
  actorUserId?: string;
  /** Effective permissions resolved for this request. When present, the
   * catalogue and executor both enforce the same fail-closed intersection. */
  permissions?: ReadonlySet<Permission>;
  /**
   * A separate read-tool realm can supply its own executor. It is deliberately
   * invoked only after the tool name is checked against toolDefinitions(mode).
   */
  executeReadTool?: ReadToolRunner;
  /** Optional callbacks turn the provider response into a live UI stream. */
  stream?: ProviderStreamCallbacks;
  /** Server-generated id used only for sanitized diagnostics/log correlation. */
  requestId?: string;
  /** Disconnect/cancel signal from a browser request; aborts provider work too. */
  signal?: AbortSignal;
  promptContext: PromptContext;
  /**
   * An explicit system prompt for this turn; when absent the code-built one
   * (`buildSystemPrompt`) is used.
   */
  systemPrompt?: string;
  /**
   * Issue #812 §2 — the managed-knowledge integration settings and this turn's
   * tenant scope. When absent or unconfigured the knowledge tool is not
   * declared at all, which is the whole degradation story: no local vector
   * table, no local fallback.
   */
  knowledge?: {
    settings: KnowledgeGatewaySettings;
    scope: KnowledgeScope;
  };
  messages: InboundMessage[];
  /** Wave 5 (issue #145) — a receipt/invoice image attached to this turn only. */
  attachment?: ChatAttachment;
  /** Wave 5 extension — one or more attachments (images and/or PDFs). */
  attachments?: ChatAttachment[];
  /**
   * Wave 5 (issue #145) — the composer's "allow action in this message"
   * toggle. Only drops propose_action from this turn's own tool list; no
   * change to the confirm-before-apply architecture itself.
   */
  allowActions?: boolean;
  /**
   * Phase 31 — restricts which action types this turn may propose. Narrows the
   * tool schema the model sees AND is re-checked against the returned proposal,
   * so a hand-crafted response naming another action is refused rather than
   * treated as executable.
   */
  actionTypes?: ActionType[];
  /**
   * Phase D — a custom agent's read-tool allowlist. When present, the dashboard
   * read surface is intersected with it (see `toolDefinitions`), so the turn can
   * call only the read tools this agent was granted. Paired with `actionTypes`
   * (the agent's action allowlist) it fully scopes what the agent may do.
   */
  toolAllowlist?: string[];
  /**
   * Issue #812 §11 — App Focus. When the member has focused the turn on one
   * app, the live tool catalogue is narrowed to that app's tools plus the
   * always-on set, through the same `routeTools` the routing module exports.
   *
   * This is the narrowing the issue asks for and it has to be real: a prompt
   * line saying "focus on Accounting" is guidance the model may ignore, while a
   * catalogue without the CRM tools is a fact it cannot. `undefined`/`null`
   * means "no focus" and sends everything, which is what a turn with no app
   * context does today.
   */
  appFocus?: AppKey | null;
  /**
   * Issue #1546 — the turn's existing task lens (`AiTaskId`). It is only a
   * routing hint for which tool groups to offer; it grants nothing.
   */
  task?: string | null;
  /**
   * Issue #1546 Phase 2 — server-resolved selection context. `routeApp` and
   * `appFocus` are hints; `enabledApps`, `enabledFeatures`, `industry`,
   * `branchScope` and `agentApp` are resolved from trusted server state by the
   * caller. The selector can only remove catalogue entries.
   */
  toolSelection?: Pick<
    AiToolSelectionContext,
    | "routeApp"
    | "agentApp"
    | "workspaceFocus"
    | "enabledApps"
    | "enabledFeatures"
    | "industry"
    | "branchScope"
    | "locationScoped"
  >;
  /** Issue #1546 — the product mode, recorded in the latency diagnostics only. */
  runtimeMode?: string;
  /**
   * Phase F pt.2 — the turn's conversation belongs to a project, so
   * project-scoped actions (project.memory.add) join `propose_action`'s enum.
   * The ambient project id is injected by the caller, never by the model.
   */
  projectScoped?: boolean;
  /** In-app dashboard chat only; background jobs and other clients remain single-action. */
  allowPlans?: boolean;
  /** Tenant browser only — UI navigation tools never offered to MCP/jobs. */
  browserNavigation?: boolean;
  /** GitHub #1586 — current wizard step's typed field schema for propose_setup_fields. */
  wizardSchema?: SetupFieldSchema | null;
  wizardContext?: SetupSchemaContext;
}): Promise<AgentReply> {
  const { config, mode, businessId, floorScope, promptContext, messages } = opts;
  // Do not let a model turn "where is the page?" into unsolicited navigation.
  // The last real user instruction, not an LLM-supplied flag, is authoritative.
  const navigationRequested = explicitlyRequestedPageNavigation(
    [...messages].reverse().find((message) => message.role === "user")?.content,
  );
  const allowActions = opts.allowActions ?? true;
  const attachments = normalizeAttachments(opts.attachments, opts.attachment);
  const hasAttachment = attachments.length > 0;

  // Issue #812 §2 — the knowledge tool is declared only when the configured
  // AI-infrastructure knowledge integration is switched on and this turn
  // actually belongs to a tenant. There is no local probe and no local
  // fallback: "off" means exactly one thing, and it is not an error.
  const knowledge = opts.knowledge;
  const retrievalReady = Boolean(
    knowledge && knowledgeReadyFor(knowledge.settings, knowledge.scope.businessId),
  );

  const permissionActionTypes = opts.permissions
    ? allowedAiActions(
        opts.actionTypes ?? (opts.projectScoped ? PROJECT_ACTION_TYPES : BASE_ACTION_TYPES),
        opts.permissions,
      )
    : opts.actionTypes;
  const staticCatalogue = toolDefinitions(mode, {
    hasAttachment,
    actionTypes: permissionActionTypes,
    retrieval: retrievalReady,
    toolAllowlist: opts.toolAllowlist,
    projectScoped: opts.projectScoped,
    browserNavigation: opts.browserNavigation === true,
    // Issue #808 §8 — the wizard surface follows the business's own step list.
    industry: promptContext.industry,
    // GitHub #1586 — wizard offers a typed field-patch tool, never propose_action.
    wizardSchema: opts.wizardSchema ?? null,
    wizardContext: opts.wizardContext ?? {},
    // Issue #1110 — the Workspace/AEC tools disappear when the area is not
    // available to this business/member. Execution re-checks independently.
    workspaceAiAvailable: promptContext.workspaceAiAvailable,
  }).filter((tool) => allowActions || tool.function.name !== "propose_action");
  /**
   * External MCP tools (issue #1473). Only the in-app assistant gets them: an
   * inbound MCP connection must never be able to relay a call to another server,
   * so `src/lib/mcp/tools.ts` builds its catalogue without this list. A failed
   * lookup is not fatal — the turn proceeds with the built-in tools rather than
   * failing because a tenant's registered server is unreachable.
   */
  // Background runs have no live member to authorize an external call. In
  // particular, a report-only messaging run must not gain a sending channel.
  const externalCatalogue = businessId && mode !== "proactive" && mode !== "autopilot"
    ? await externalToolsForTurn(businessId, { toolAllowlist: opts.toolAllowlist }).catch(() => [])
    : [];
  const catalogue =
    externalCatalogue.length > 0 ? [...staticCatalogue, ...externalCatalogue] : staticCatalogue;
  // Issue #812 §11 / #1546 — one selector chooses the declarations this turn
  // may see from the existing catalogue. It uses server-resolved app/feature/
  // branch/project/agent context plus the member's own instruction; it never
  // creates a schema and never calls a model. An app focus and a route hint can
  // only narrow the catalogue, and the permission filter below still decides
  // what this member may actually use.
  const latestUserMessage =
    [...messages].reverse().find((message) => message.role === "user")?.content ?? null;
  const selection = selectAiTools({
    ...opts.toolSelection,
    catalogue,
    mode,
    appFocus: opts.appFocus ?? null,
    task: opts.task ?? null,
    message: latestUserMessage,
    permissions: opts.permissions ?? null,
    workspaceAvailable: promptContext.workspaceAiAvailable,
    projectScoped: opts.projectScoped === true,
    agentAllowedTools: opts.toolAllowlist ?? null,
    retrieval: retrievalReady,
    browserNavigation: opts.browserNavigation === true,
    hasAttachment,
  });
  // Filtering happens before provider serialization and again in the executor.
  // A newly-added tool without a registry entry therefore cannot accidentally
  // become available to a tenant member. The selector already applied this for
  // diagnostics; this is the service's independent gate, unchanged.
  const tools = opts.permissions
    ? filterAiToolsByPermissions(selection.tools, opts.permissions)
    : selection.tools;
  const allowedActionTypes = permissionActionTypes ? new Set<string>(permissionActionTypes) : null;
  const singleProposalTool = tools.find((tool) => tool.function.name === "propose_action");
  const canPropose = Boolean(singleProposalTool);
  const actionSchema = singleProposalTool?.function.parameters.properties;
  const typeSchema = isRecord(actionSchema) ? actionSchema.type : null;
  const exactEnum = isRecord(typeSchema) && Array.isArray(typeSchema.enum) ? typeSchema.enum : [];
  const planActionTypes = mode === "dashboard" && opts.allowPlans && singleProposalTool && exactEnum.length
    ? new Set<string>(exactEnum)
    : null;
  if (planActionTypes && singleProposalTool) tools.push(planTool(singleProposalTool));
  const canRequestInput = tools.some((tool) => tool.function.name === "request_input");
  const allowedReadToolNames = new Set(
    tools
      .map((tool) => tool.function.name)
      .filter(
        (name) =>
          name !== "propose_action" &&
          name !== PROPOSE_PLAN &&
          name !== "request_input" &&
          name !== PROPOSE_SETUP_FIELDS_TOOL,
      ),
  );
  const toolRunner: ReadToolRunner | null =
    opts.executeReadTool ??
    (businessId
      ? (name, args) =>
          runReadTool(name, args, businessId, floorScope, opts.actorUserId, opts.permissions)
      : null);
  // Issue #1546 — one privacy-safe diagnostics record per turn, keyed by the
  // same application request id the settlement and audit rows carry.
  const turnStartedAt = performance.now();
  // Wall-clock deadline so `callProvider` can compare it with `Date.now()`;
  // durations keep using `performance.now()` so they are monotonic.
  const turnDeadlineAt = Date.now() + TURN_DEADLINE_MS;
  const turnDiagnostics = startTurnDiagnostics({
    requestId: opts.requestId,
    model: config.model,
    mode: opts.runtimeMode,
    toolSchemaCount: tools.length,
    toolGroups: [...new Set(selection.diagnostics.included.map((row) => row.group))],
    toolSelection: selection.diagnostics,
    startedAt: turnStartedAt,
  });
  function finishTurnDiagnostics() {
    turnDiagnostics.totalMs = Math.round(performance.now() - turnStartedAt);
    turnDiagnostics.costUsd = costUsd;
    logAiTurnDiagnostics(turnDiagnostics);
  }

  const usage: AiTokenUsage = { inputTokens: 0, outputTokens: 0 };
  let costUsd: number | null = null;
  const toolTrace: AgentToolCallTrace[] = [];
  let navigation: AgentReply["navigation"] = null;
  let guidedTour: AgentReply["guidedTour"] = null;
  let genUi: GenUiBlock[] | null = null;

  const systemContent =
    opts.systemPrompt?.trim() ||
    buildSystemPrompt({ ...promptContext, hasAttachment, retrieval: retrievalReady });

  const convo: ProviderMessage[] = [
    {
      role: "system",
      content: planActionTypes
        ? `${systemContent}\nبرای چند تغییر مرتبط به جای propose_action فقط یک propose_plan (دو تا شش گام، پس از خواندن داده‌های لازم) بفرست. این ابزار فقط طرح بررسی می‌سازد؛ هیچ گامی بدون تأیید جداگانه اجرا نمی‌شود.`
        : systemContent,
    },
    ...messages.map((m) => ({ role: m.role, content: m.content })),
  ];

  // Issue #812 §16 — every round bills the provider before the next one
  // starts, so the accruals must survive a failure in any later round. The
  // loop is wrapped once, here, rather than at each call site: whatever throws
  // leaves carrying what it cost, and `settleAiTurn`'s per-request-id
  // idempotency keeps the eventual settlement single.
  try {
    const reply = await runToolLoop();
    turnDiagnostics.outcome = reply.proposedAction || reply.proposedPlan
      ? "proposed"
      : reply.inputRequest
        ? "input_request"
        : turnDiagnostics.outcome === "round_limit"
          ? "round_limit"
          : "answered";
    finishTurnDiagnostics();
    return reply;
  } catch (err) {
    if (err instanceof AiError && err.code === "ai_cancelled") turnDiagnostics.outcome = "cancelled";
    else if (err instanceof AiError && err.code === "ai_turn_deadline") {
      turnDiagnostics.deadlineHit = true;
      turnDiagnostics.outcome = "failed";
    } else turnDiagnostics.outcome = "failed";
    finishTurnDiagnostics();
    if (usage.inputTokens > 0 || usage.outputTokens > 0 || costUsd !== null) {
      const accrual: AiTurnAccrual = { usage: { ...usage }, costUsd };
      if (err instanceof AiError) {
        err.accruedUsage = accrual;
      } else {
        try {
          (err as { accruedUsage?: AiTurnAccrual }).accruedUsage = accrual;
        } catch {
          // A frozen/sealed error object cannot carry the figure; the caller
          // then settles nothing, exactly as before this change.
        }
      }
    }
    throw err;
  }

  async function runToolLoop(): Promise<AgentReply> {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const remainingMs = turnDeadlineAt - Date.now();
    if (remainingMs < 500) {
      turnDiagnostics.deadlineHit = true;
      throw new AiError(
        "ai_turn_deadline",
        "زمان مجاز این پاسخ تمام شد؛ آنچه آماده شد ارسال می‌شود و پاسخ کامل نیست.",
      );
    }
    const result = await callProvider(config, convo, tools, opts.stream, opts.requestId, opts.signal, {
      roundTimeoutMs: remainingMs,
      turnDeadlineAt,
    });
    recordRound(turnDiagnostics, {
      round,
      ttftMs: result.timings.ttftMs,
      generationMs:
        result.timings.ttftMs === null ? 0 : Math.max(0, result.timings.totalMs - result.timings.ttftMs),
      totalMs: result.timings.totalMs,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      // Tool names only — a diagnostic must never carry an argument.
      tools: (result.message.tool_calls ?? []).map((call) => call.function.name),
      protocolFallback: result.protocolFallback,
    });
    usage.inputTokens += result.usage.inputTokens;
    usage.outputTokens += result.usage.outputTokens;
    if (result.costUsd !== null) costUsd = (costUsd ?? 0) + result.costUsd;
    const message = result.message;
    const toolCalls = message.tool_calls ?? [];

    if (toolCalls.length === 0) {
      return {
        content: textOf(message.content).trim() || "متوجه نشدم؛ لطفاً دوباره بپرسید.",
        proposedAction: null,
        inputRequest: null,
        setupFieldPatch: null,
        usage,
        costUsd,
        toolCalls: toolTrace,
        ...(navigation ? { navigation } : {}),
        ...(guidedTour ? { guidedTour } : {}),
        ...(genUi ? { genUi } : {}),
      };
    }

    // The in-app plan ends the turn like a single proposal. Reject the whole
    // plan on invalid steps rather than silently approving a different sequence.
    const planCalls = toolCalls.filter((call) => call.function.name === PROPOSE_PLAN);
    if (planActionTypes && planCalls.length > 0) {
      const proposedPlan = toolCalls.length === 1
        ? toDraftPlan(parseArgs(planCalls[0].function.arguments), planActionTypes, opts.projectScoped === true)
        : null;
      return {
        content: proposedPlan
          ? textOf(message.content).trim() || "طرح پیشنهادی برای بررسی آماده است."
          : "طرح پیشنهادی معتبر نبود؛ هیچ گامی برای اجرا آماده نشد.",
        proposedAction: null,
        proposedPlan,
        inputRequest: null,
        setupFieldPatch: null,
        usage,
        costUsd,
        toolCalls: toolTrace,
      };
    }

    // A proposed action ends the turn immediately — we never auto-execute it.
    const proposal = canPropose
      ? toolCalls.find((c) => c.function.name === "propose_action")
      : undefined;
    if (proposal) {
      const parsed = toProposedAction(parseArgs(proposal.function.arguments));
      const inAllowlist = parsed && (!allowedActionTypes || allowedActionTypes.has(parsed.type));
      // Phase F pt.2 — a project-scoped action is valid only when the turn is
      // inside a project. This backstops the enum: a hand-crafted response that
      // names project.memory.add on a project-less turn is refused, not applied.
      const projectOk = parsed && (!ACTION_CATALOG[parsed.type]?.projectScoped || opts.projectScoped);
      const action = parsed && inAllowlist && projectOk ? parsed : null;
      const text = textOf(message.content).trim() || (action ? action.summary : "پیشنهاد آماده است.");
      return {
        content: text,
        proposedAction: action,
        inputRequest: null,
        setupFieldPatch: null,
        usage,
        costUsd,
        toolCalls: toolTrace,
      };
    }

    // GitHub #1586 — a typed setup field patch ends the wizard turn. It is
    // NOT a mutation: the route sanitizes it against the step schema and
    // writes only the shared form draft, which the user reviews and submits.
    const canSetupFields = tools.some((tool) => tool.function.name === PROPOSE_SETUP_FIELDS_TOOL);
    const setupCall = canSetupFields
      ? toolCalls.find((c) => c.function.name === PROPOSE_SETUP_FIELDS_TOOL)
      : undefined;
    if (setupCall) {
      const parsedSetup = parseArgs(setupCall.function.arguments);
      const fields = isRecord(parsedSetup.fields) ? parsedSetup.fields : null;
      if (fields && Object.keys(fields).length > 0) {
        const summary =
          typeof parsedSetup.summary === "string" ? parsedSetup.summary.trim().slice(0, 500) : "";
        const text = textOf(message.content).trim() || summary || "مقادیر پیشنهادی آمادهٔ بررسی است.";
        return {
          content: text,
          proposedAction: null,
          inputRequest: null,
          setupFieldPatch: { fields, summary },
          usage,
          costUsd,
          toolCalls: toolTrace,
        };
      }
      convo.push({ role: "assistant", content: textOf(message.content), tool_calls: toolCalls });
      convo.push({
        role: "tool",
        tool_call_id: setupCall.id,
        content: JSON.stringify({
          ok: false,
          error: "empty_field_patch",
          message: "وصلهٔ فیلد خالی است؛ فقط فیلدهای مجاز همین مرحله را با مقدار برگردان.",
        }),
      });
      continue;
    }

    // Phase E — a structured input request also ends the turn: the model is
    // waiting on the user, so there is nothing more to generate. A malformed
    // spec (the model got the shape wrong) is dropped and the loop continues,
    // so a bad request_input degrades to an ordinary answer rather than a dead
    // turn.
    const inputCall = canRequestInput
      ? toolCalls.find((c) => c.function.name === "request_input")
      : undefined;
    if (inputCall) {
      const validation = validateInputRequest(parseArgs(inputCall.function.arguments));
      if (validation.ok) {
        const text = textOf(message.content).trim() || validation.spec.prompt;
        return {
          content: text,
          proposedAction: null,
          inputRequest: validation.spec,
          setupFieldPatch: null,
          usage,
          costUsd,
          toolCalls: toolTrace,
        };
      }
      // Fall through: feed the tool an error so the model can ask again in
      // prose or fix the spec, rather than silently ending the turn.
      convo.push({ role: "assistant", content: textOf(message.content), tool_calls: toolCalls });
      convo.push({
        role: "tool",
        tool_call_id: inputCall.id,
        content: JSON.stringify({ ok: false, error: "invalid_input_request", details: validation.errors }),
      });
      continue;
    }

    // Otherwise every call must be a read tool — run them and feed results back.
    convo.push({ role: "assistant", content: textOf(message.content), tool_calls: toolCalls });
    for (const call of toolCalls) {
      let result: ToolResult;
      const callArgs = parseArgs(call.function.arguments);
      // Issue #1546 — the moment a tool starts, the member is told that work is
      // happening and which approved tool it is. The event carries a label and
      // never an argument, a result or a prompt.
      const reportProgress =
        call.function.name !== "propose_action" && call.function.name !== PROPOSE_PLAN && call.function.name !== "request_input";
      if (reportProgress) {
        opts.stream?.onToolProgress?.(toolProgressEvent(call.function.name, "running", round + 1));
      }
      if (call.function.name === "draft_expense_from_receipt" && allowedReadToolNames.has(call.function.name)) {
        // Images still go through the isolated vision call. A PDF's text was
        // already extracted by the route and travels here — the model reads
        // the same structured draft out of it, and the same
        // "check before you propose" note applies.
        const image = attachments.find((item) => item.kind === "image" && item.dataUrl);
        const pdf = attachments.find(
          (item) => item.kind === "pdf" && typeof item.extractedText === "string" && item.extractedText,
        );
        if (image) {
          /*
           * The tenant's own expense accounts are the model's only vocabulary
           * (issue #832 §13). Reading them is a database round trip that has
           * nothing to do with reading the receipt, so a failure here degrades to
           * "no list" — which the prompt spells out as *make no suggestion*
           * rather than falling back to the old hard-coded F&B codes. Extraction
           * is metered work the person already paid for; it must not be lost to a
           * chart read.
           */
          let expenseAccounts: ReceiptAccountCandidate[] | undefined;
          if (opts.businessId) {
            try {
              expenseAccounts = await listExpenseCategoryAccounts(opts.businessId);
            } catch {
              // A chart that could not be read is an empty vocabulary: the model is
              // told to propose no code, rather than being handed the old fixed
              // list to guess from (§13's whole point).
              expenseAccounts = [];
            }
          }
          const extraction = await extractReceiptDraft(config, image.dataUrl!, opts.signal, expenseAccounts);
          usage.inputTokens += extraction.usage.inputTokens;
          usage.outputTokens += extraction.usage.outputTokens;
          if (extraction.costUsd !== null) costUsd = (costUsd ?? 0) + extraction.costUsd;
          result = extraction.fields
            ? {
                ok: true,
                data: {
                  ...extraction.fields,
                  note: "این یک استخراج خودکار و تخمینی است؛ پیش از تأیید نهایی مقادیر را با کاربر بررسی کن.",
                },
              }
            : { ok: false, data: { error: "استخراج اطلاعات از تصویر پیوست ممکن نشد؛ می‌توانی مقادیر را از کاربر بپرسی." } };
        } else if (pdf) {
          result = {
            ok: true,
            data: {
              source: "pdf",
              receiptText: pdf.extractedText,
              note: "این متن از سند PDF استخراج شده است؛ مبالغ و تاریخ را از داخل همین متن بخوان، هرگز عددی حدس نزن و پیش از پیشنهاد نهایی مقادیر را با کاربر چک کن.",
            },
          };
        } else if (attachments.some((item) => item.kind === "pdf")) {
          result = {
            ok: false,
            data: {
              error:
                "سند PDF پیوست متن قابل استخراج نداشت (احتمالاً اسکن تصویری است)؛ این را به کاربر بگو و مقادیر را از او بپرس.",
            },
          };
        } else {
          result = { ok: false, data: { error: "پیوستی برای این پیام وجود ندارد." } };
        }
      } else if (
        call.function.name === KNOWLEDGE_TOOL_NAME &&
        allowedReadToolNames.has(call.function.name) &&
        retrievalReady &&
        knowledge
      ) {
        // Issue #812 §2/§3 — the tenant is named by the server, never by the
        // model and never by the request body. Retrieval is confined to this
        // business's namespace; app/project/source are secondary filters that
        // can only narrow it.
        const fallbackQuestion = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
        const searchQuery =
          typeof callArgs.query === "string" && callArgs.query.trim() ? callArgs.query : fallbackQuestion;
        if (!searchQuery.trim()) {
          result = { ok: false, data: { error: "عبارت جست‌وجو خالی است." } };
        } else {
          const retrieval = await retrieveTenantKnowledge(
            knowledge.settings,
            knowledge.scope,
            searchQuery,
            { limit: callArgs.limit, signal: opts.signal },
          );
          // The retrieval's own tokens and gateway cost belong to this turn's
          // settlement, exactly as a provider round's do.
          usage.inputTokens += retrieval.inputTokens;
          if (retrieval.costUsd !== null) costUsd = (costUsd ?? 0) + retrieval.costUsd;
          result = retrieval.hits.length === 0
            ? {
                ok: true,
                data: { results: [], note: "چیزی نزدیک این عبارت در دانش این کسب‌وکار پیدا نشد." },
              }
            : {
                ok: true,
                data: { count: retrieval.hits.length, knowledge: formatKnowledgeForPrompt(retrieval.hits) },
              };
        }
      } else if (call.function.name === "navigate_to_feature" && !navigationRequested) {
        result = {
          ok: false,
          data: { error: "navigation_requires_explicit_request", message: "کاربر هنوز درخواست باز کردن صفحه نداده است. لینک یا راهنمای مسیر ارائه کن." },
        };
      } else if (allowedReadToolNames.has(call.function.name) && toolRunner) {
        result = await toolRunner(call.function.name, callArgs);
      } else {
        result = { ok: false, data: { error: `ابزار ناشناخته: ${call.function.name}` } };
      }
      if (reportProgress) {
        opts.stream?.onToolProgress?.(
          toolProgressEvent(call.function.name, result.ok ? "completed" : "failed", round + 1),
        );
      }
      if (call.function.name === "start_guided_tour" && result.ok && result.data && typeof result.data === "object") {
        const candidate = result.data as { status?: unknown; guideId?: unknown };
        if (candidate.status === "ready" && typeof candidate.guideId === "string") {
          guidedTour = { guideId: candidate.guideId };
        }
      }
      if (call.function.name === "show_report_widget" && result.ok && result.data && typeof result.data === "object") {
        const blocks = parseGenUiBlocks((result.data as { blocks?: unknown }).blocks);
        if (blocks.length) genUi = blocks;
      }
      if (call.function.name === "navigate_to_feature" && result.ok && result.data && typeof result.data === "object") {
        const destination = (result.data as { destination?: { id?: unknown; label?: unknown } }).destination;
        if (destination && typeof destination.id === "string" && typeof destination.label === "string") {
          navigation = { featureId: destination.id, label: destination.label };
        }
      }
      if (allowedReadToolNames.has(call.function.name)) {
        toolTrace.push(traceOf(call.function.name, callArgs));
      }
      convo.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result.data),
      });
    }
    }

    turnDiagnostics.outcome = "round_limit";
    return {
      content: "برای پاسخ به این درخواست به مراحل زیادی نیاز بود. لطفاً سؤال را ساده‌تر بپرسید.",
      proposedAction: null,
      inputRequest: null,
      setupFieldPatch: null,
      usage,
      costUsd,
      toolCalls: toolTrace,
    };
  }
}
