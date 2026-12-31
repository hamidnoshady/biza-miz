/**
 * Phase 37 & Phase 39 — the gateway's server half: the singleton gateway row,
 * each business and branch's slice of it, and the calls to the gateway's own management API.
 *
 * Two rules shape this file.
 *
 * 1. **A gateway failure is never an assistant failure.** Every HTTP call here
 *    returns a result object instead of throwing; the only place that matters
 *    is the request path, and a deployment that was working before the gateway
 *    was introduced must keep working when the gateway container is stopped.
 *    The one exception is provisioning, which is an explicit operator action:
 *    there the operator has asked for something and is entitled to hear why it
 *    did not happen.
 *
 * 2. **Tenant scope is the caller's, not this module's.** Business/branch key
 *    rows carry explicit `business_id` and optional `location_id` and are written
 *    through ordinary `query()`, exactly as Phase 18's credit writes do: from the
 *    platform console the ambient scope is the documented `platform` bypass and
 *    any business/branch may be addressed, while from a business's own settings
 *    page RLS confines the write to the session's business — so a forged
 *    business id is refused rather than merely ignored.
 */
import { query, withoutTenantScope } from "./db";
import {
  defaultGatewayConfig,
  gatewayTurnPricing,
  emptyBusinessGateway,
  gatewayManagementUrl,
  gatewayStatusMessage,
  gatewayErrorText,
  joinGatewayDetail,
  keyDeleteUrl,
  keyGenerateUrl,
  keyInfoUrl,
  keyUpdateUrl,
  livelinessUrl,
  modelInfoUrl,
  parseGatewayErrorDetail,
  parseGatewayModels,
  parseGeneratedKey,
  parseKeySpend,
  resolveChatModel,
  toPublicGatewayConfig,
  validateGatewayInput,
  virtualKeyAlias,
  classifyKeyDeleteResponse,
  classifyKeyUpdateResponse,
  keyAbsentSignal,
  type AiGatewayConfig,
  type AiGatewayInput,
  type BusinessGateway,
  type CredentialState,
  type GatewayProbe,
  type KeyDeleteOutcome,
  type PublicAiGatewayConfig,
  type PublicBusinessGateway,
  type AiGatewayTurnPricing,
} from "./ai-gateway";
import {
  defaultPlatformConfig,
  getPlatformAiConfig,
  platformAiConfigFromGatewayRow,
  type PlatformAiGatewayRow,
} from "./ai-config";
import { chatCompletionsUrl } from "./ai";
import { normalizeProviderError, providerErrorReason } from "./ai-provider-errors";
import { encryptSecret, readStoredSecret, resolveEncryptionKey } from "./integrations/secrets";
import { isUuid } from "./uuid";

/** Management calls are operator-facing: fail them fast rather than hang a page. */
const MANAGEMENT_TIMEOUT_MS = 10_000;

/**
 * The operator-facing text for a credential this deployment cannot decrypt.
 *
 * Stored on the row as `sync_error` so the console shows the same sentence
 * the API and the audit trail use — one vocabulary, one meaning.
 */
const CREDENTIAL_UNDECRYPTABLE_ERROR =
  gatewayErrorText("ai_gateway_credential_undecryptable") ??
  "کلید ذخیره‌شده قابل رمزگشایی نیست؛ کلید رمزگشایی استقرار را بازیابی کنید.";

// ---------------------------------------------------------------------------
// Secrets at rest (issue #748 / migrations 0183 and 0209)
//
// LiteLLM master and tenant virtual keys are read and written only as
// AES-256-GCM ciphertext. Migration 0209 drops their legacy plaintext columns
// after a guarded backfill; the separate knowledge API key still has its own
// legacy read fallback until its cutover.
// ---------------------------------------------------------------------------

/** Encrypt a secret for storage, or `null` for "nothing to store". */
function encryptForStorage(value: string | null | undefined): string | null {
  const trimmedValue = value?.trim();
  if (!trimmedValue) return null;
  return encryptSecret(trimmedValue, resolveEncryptionKey(process.env));
}

/**
 * Decrypt a stored secret, keeping the difference between "there is nothing
 * here" and "there is something here that this deployment cannot read".
 *
 * The optional plaintext argument remains only for the managed-knowledge
 * credential, whose separate migration has not yet retired its legacy column.
 * Master and virtual keys pass no plaintext value.
 *
 * Issue #757 §B: a ciphertext that fails to decrypt (a rotated
 * `INTEGRATIONS_ENCRYPTION_KEY` / `JWT_SECRET`, or a corrupted value) is NOT
 * an absent credential. The caller must be able to tell the two apart, because
 * "absent" is a licence to mint a replacement — and a replacement minted
 * while the original is still live inside LiteLLM orphans it.
 */
function readStoredCredential(
  ciphertext: string | null | undefined,
  plaintext?: string | null,
): { value: string; state: CredentialState } {
  const stored = readStoredSecret(ciphertext);
  if (stored.state !== "absent") return stored;
  const legacy = plaintext?.trim() || "";
  return legacy ? { value: legacy, state: "present" } : { value: "", state: "absent" };
}

function numberValue(value: string | number | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function optionalNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function textOr(value: string | null | undefined, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

// ---------------------------------------------------------------------------
// The deployment-wide gateway row
// ---------------------------------------------------------------------------

type GatewayRow = PlatformAiGatewayRow & {
  embedding_model: string;
  virtual_keys_enabled: boolean;
  // Issue #812 — managed knowledge + Deep Research (migration 0203).
  knowledge_enabled: boolean;
  knowledge_base_url: string;
  knowledge_api_key: string | null;
  knowledge_api_key_ciphertext: string | null;
  knowledge_model: string;
  knowledge_max_results: number;
  research_enabled: boolean;
  research_model_alias: string;
  research_max_rounds: number;
  research_max_context_bytes: number;
  research_ttl_hours: number;
  research_max_spend_rial: number;
  research_external_web: boolean;
  research_min_data_readiness: number;
};

function rowToGateway(row: GatewayRow): AiGatewayConfig {
  const fallback = defaultGatewayConfig();
  const masterKey = readStoredCredential(row.master_key_ciphertext);
  return {
    enabled: row.enabled,
    baseUrl: textOr(row.base_url, fallback.baseUrl),
    masterKey: masterKey.value,
    masterKeyState: masterKey.state,
    chatModel: row.chat_model ?? "",
    embeddingModel: row.embedding_model ?? "",
    virtualKeysEnabled: row.virtual_keys_enabled,
    usdRialRate: optionalNumber(row.usd_rial_rate),
    gatewayCostingEnabled: row.gateway_costing_enabled,
    inputCostRialPerMillion: numberValue(row.input_cost_rial_per_million),
    outputCostRialPerMillion: numberValue(row.output_cost_rial_per_million),
    revenueMarginPercent: Math.max(0, numberValue(row.revenue_margin_percent)),
    maxTurnRial: Math.max(0, numberValue(row.max_turn_rial)),
    knowledgeEnabled: row.knowledge_enabled === true,
    knowledgeBaseUrl: textOr(row.knowledge_base_url, ""),
    knowledgeApiKey: readStoredCredential(row.knowledge_api_key_ciphertext, row.knowledge_api_key).value,
    knowledgeModel: textOr(row.knowledge_model, ""),
    knowledgeMaxResults: Math.max(1, Math.min(50, numberValue(row.knowledge_max_results) || 8)),
    researchEnabled: row.research_enabled === true,
    researchModelAlias: textOr(row.research_model_alias, ""),
    researchMaxRounds: Math.max(1, Math.min(200, numberValue(row.research_max_rounds) || 12)),
    researchMaxContextBytes: Math.max(1024, numberValue(row.research_max_context_bytes) || 2_000_000),
    researchTtlHours: Math.max(1, Math.min(720, numberValue(row.research_ttl_hours) || 24)),
    researchMaxSpendRial: Math.max(0, numberValue(row.research_max_spend_rial)),
    researchExternalWeb: row.research_external_web === true,
    researchMinDataReadiness: Math.max(1, numberValue(row.research_min_data_readiness) || 1),
  };
}

const GATEWAY_ROW_SELECT = `
  SELECT enabled, base_url, master_key_ciphertext, chat_model, embedding_model,
         virtual_keys_enabled, temperature, max_output_tokens,
         usd_rial_rate, gateway_costing_enabled,
         input_cost_rial_per_million, output_cost_rial_per_million,
         revenue_margin_percent, max_turn_rial,
         knowledge_enabled, knowledge_base_url, knowledge_api_key, knowledge_api_key_ciphertext,
         knowledge_model, knowledge_max_results,
         research_enabled, research_model_alias, research_max_rounds,
         research_max_context_bytes, research_ttl_hours, research_max_spend_rial,
         research_external_web, research_min_data_readiness
    FROM platform_ai_gateway
   WHERE id = true`;

function gatewayDefaultsFromEnvironment(): AiGatewayConfig {
  const envDefaults = Object.fromEntries(
    Object.entries(envGatewayConfig()).filter(([, value]) => value !== undefined),
  ) as Partial<AiGatewayInput>;
  return { ...defaultGatewayConfig(), ...envDefaults };
}

/** The gateway settings, or explicit LITELLM_* bootstrap defaults if no row exists. */
export async function getAiGatewayConfig(): Promise<AiGatewayConfig> {
  const { rows } = await query<GatewayRow>(GATEWAY_ROW_SELECT);
  return rows[0] ? rowToGateway(rows[0]) : gatewayDefaultsFromEnvironment();
}

/**
 * Read the runtime and gateway view of the singleton together. The platform
 * console uses this to avoid selecting `platform_ai_gateway` twice just to
 * render the same readiness response.
 */
export async function getAiGatewayRuntimeSettings(): Promise<{
  gateway: AiGatewayConfig;
  platform: Awaited<ReturnType<typeof getPlatformAiConfig>>;
}> {
  const { rows } = await query<GatewayRow>(GATEWAY_ROW_SELECT);
  const row = rows[0];
  return row
    ? { gateway: rowToGateway(row), platform: platformAiConfigFromGatewayRow(row) }
    : { gateway: gatewayDefaultsFromEnvironment(), platform: defaultPlatformConfig() };
}

export function toPublicAiGatewayConfig(config: AiGatewayConfig): PublicAiGatewayConfig {
  return toPublicGatewayConfig(config);
}

/** Env-supplied defaults, so a deployment can be configured without a DB round-trip. */
function envGatewayConfig(): Partial<AiGatewayInput> {
  const env = process.env;
  return {
    enabled: env.LITELLM_ENABLED === "true",
    baseUrl: env.LITELLM_BASE_URL?.trim() || undefined,
    masterKey: env.LITELLM_MASTER_KEY?.trim() || undefined,
    chatModel: env.LITELLM_CHAT_MODEL?.trim() || undefined,
    embeddingModel: env.LITELLM_EMBEDDING_MODEL?.trim() || undefined,
  };
}

/**
 * Overlay a partial draft onto the stored settings.
 */
export function mergeGatewayConfig(draft: AiGatewayInput, current: AiGatewayConfig): AiGatewayConfig {
  return {
    enabled: draft.enabled ?? current.enabled,
    baseUrl: (draft.baseUrl ?? current.baseUrl).trim() || current.baseUrl,
    masterKey: draft.masterKey?.trim() || current.masterKey,
    // The stored-credential state is never "merged": only the encrypted
    // write path may change it, and only with an explicit confirmation.
    masterKeyState: current.masterKeyState,
    chatModel: draft.chatModel ?? current.chatModel,
    embeddingModel: draft.embeddingModel ?? current.embeddingModel,
    virtualKeysEnabled: draft.virtualKeysEnabled ?? current.virtualKeysEnabled,
    // Billing-owned settings are preserved here for runtime compatibility but
    // are no longer accepted from `/platform/ai` patches.
    usdRialRate: current.usdRialRate,
    gatewayCostingEnabled: current.gatewayCostingEnabled,
    inputCostRialPerMillion: current.inputCostRialPerMillion,
    outputCostRialPerMillion: current.outputCostRialPerMillion,
    revenueMarginPercent: current.revenueMarginPercent,
    maxTurnRial: current.maxTurnRial,
    // Issue #812 — the managed-knowledge and research pointers ARE accepted
    // from `/platform/ai`: they are technical infrastructure settings (where
    // the integration lives, what its limits are), not product pricing.
    knowledgeEnabled: draft.knowledgeEnabled ?? current.knowledgeEnabled,
    knowledgeBaseUrl: (draft.knowledgeBaseUrl ?? current.knowledgeBaseUrl).trim(),
    // An empty submission means "unchanged", exactly like the master key.
    knowledgeApiKey: draft.knowledgeApiKey?.trim() || current.knowledgeApiKey,
    knowledgeModel: (draft.knowledgeModel ?? current.knowledgeModel).trim(),
    knowledgeMaxResults: draft.knowledgeMaxResults ?? current.knowledgeMaxResults,
    researchEnabled: draft.researchEnabled ?? current.researchEnabled,
    researchModelAlias: (draft.researchModelAlias ?? current.researchModelAlias).trim(),
    researchMaxRounds: draft.researchMaxRounds ?? current.researchMaxRounds,
    researchMaxContextBytes: draft.researchMaxContextBytes ?? current.researchMaxContextBytes,
    researchTtlHours: draft.researchTtlHours ?? current.researchTtlHours,
    researchMaxSpendRial: draft.researchMaxSpendRial ?? current.researchMaxSpendRial,
    researchExternalWeb: draft.researchExternalWeb ?? current.researchExternalWeb,
    researchMinDataReadiness: draft.researchMinDataReadiness ?? current.researchMinDataReadiness,
  };
}

/**
 * The one throw this module adds for a *credential* problem (issue #757 §B).
 *
 * `GatewayProvisioningError` says "the proxy call did not work";
 * `GatewayCredentialError` says "this deployment cannot read a credential it
 * is holding, and replacing it needs an explicit, confirmed decision".
 */
export class GatewayCredentialError extends Error {
  readonly code: string;
  readonly detail: string | null;

  constructor(code: string, detail: string | null = null) {
    super(code);
    this.name = "GatewayCredentialError";
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Decide what to write for one stored credential.
 *
 * Three cases, and the third is the whole point (issue #757 §B):
 *
 * 1. A new value was submitted — encrypt and store it. If the credential we
 *    are replacing could not be decrypted, that replacement is an explicit
 *    decision (the old credential may still be live in LiteLLM), so it needs
 *    the operator's confirmation.
 * 2. Nothing was submitted and the stored credential is readable — re-encrypt
 *    the same value.
 * 3. Nothing was submitted and the stored credential is NOT readable — keep
 *    the existing ciphertext byte for byte. A save of an unrelated setting
 *    must never destroy (or silently replace) a credential that is still
 *    live inside LiteLLM.
 */
function resolveCredentialStorage(input: {
  submitted: string;
  current: { value: string; state: CredentialState };
  storedCiphertext: string | null;
  label: string;
  confirmed: boolean;
}): { ciphertext: string | null; state: CredentialState } {
  if (input.submitted) {
    if (input.current.state === "undecryptable" && !input.confirmed) {
      throw new GatewayCredentialError(
        "ai_gateway_credential_undecryptable",
        `the stored ${input.label} cannot be decrypted with this deployment's key; replacing it has to be confirmed explicitly`,
      );
    }
    return { ciphertext: encryptForStorage(input.submitted), state: "present" };
  }
  if (input.current.state === "undecryptable") {
    return { ciphertext: input.storedCiphertext, state: "undecryptable" };
  }
  return {
    ciphertext: encryptForStorage(input.current.value),
    state: input.current.value ? "present" : "absent",
  };
}

/**
 * Persist the gateway settings.
 */
export async function saveAiGatewayConfig(
  input: AiGatewayInput,
  options: { confirmCredentialReplacement?: boolean } = {},
): Promise<AiGatewayConfig> {
  // The raw row is read here (not through getAiGatewayConfig) because the
  // write path needs the *stored ciphertext* to preserve a credential this
  // deployment cannot decrypt.
  const { rows } = await query<GatewayRow>(GATEWAY_ROW_SELECT);
  const row = rows[0] ?? null;
  const current = row ? rowToGateway(row) : gatewayDefaultsFromEnvironment();
  // Validate the complete state that will be persisted, not a partial patch.
  // This lets later edits omit unchanged fields while still preventing an
  // enabled configuration that runtime would immediately reject.
  const errors = validateGatewayInput(mergeGatewayConfig(input, current));
  if (errors.length > 0) throw new Error(errors[0]);
  // An empty submission means "unchanged" (the console always renders the
  // master key masked); a new value is encrypted before it ever reaches a
  // parameter binding. Migration 0209 removes the plaintext storage column.
  const confirmed = options.confirmCredentialReplacement === true;
  const masterKey = resolveCredentialStorage({
    submitted: input.masterKey?.trim() || "",
    current: { value: current.masterKey, state: current.masterKeyState },
    storedCiphertext: row?.master_key_ciphertext ?? null,
    label: "LiteLLM master key",
    confirmed,
  });
  const knowledge = resolveCredentialStorage({
    submitted: input.knowledgeApiKey?.trim() || "",
    current: {
      value: current.knowledgeApiKey,
      state: row ? readStoredCredential(row.knowledge_api_key_ciphertext, row.knowledge_api_key).state : "absent",
    },
    storedCiphertext: row?.knowledge_api_key_ciphertext ?? null,
    label: "managed-knowledge API key",
    confirmed,
  });
  // The managed-knowledge credential still has a legacy plaintext column
  // (its own migration, not 0209's). It is cleared only when the ciphertext
  // is readable — otherwise the plaintext is the last readable copy.
  const knowledgeLegacyPlaintext =
    knowledge.state === "undecryptable" ? (row?.knowledge_api_key ?? null) : null;
  await query(
    `INSERT INTO platform_ai_gateway
       (id, enabled, base_url, master_key_ciphertext, chat_model, embedding_model,
        virtual_keys_enabled,
        usd_rial_rate, gateway_costing_enabled, input_cost_rial_per_million, output_cost_rial_per_million,
        revenue_margin_percent, max_turn_rial, updated_at,
        knowledge_enabled, knowledge_base_url, knowledge_api_key, knowledge_api_key_ciphertext,
        knowledge_model, knowledge_max_results,
        research_enabled, research_model_alias, research_max_rounds,
        research_max_context_bytes, research_ttl_hours, research_max_spend_rial,
        research_external_web, research_min_data_readiness)
     VALUES
       (true, $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, now(),
        $13, $14, $15, $16, $17, $18,
        $19, $20, $21, $22, $23, $24, $25, $26)
     ON CONFLICT (id)
     DO UPDATE SET enabled = EXCLUDED.enabled,
                   base_url = EXCLUDED.base_url,
                   master_key_ciphertext = EXCLUDED.master_key_ciphertext,
                   chat_model = EXCLUDED.chat_model,
                   embedding_model = EXCLUDED.embedding_model,
                   virtual_keys_enabled = EXCLUDED.virtual_keys_enabled,
                   usd_rial_rate = EXCLUDED.usd_rial_rate,
                   gateway_costing_enabled = EXCLUDED.gateway_costing_enabled,
                   input_cost_rial_per_million = EXCLUDED.input_cost_rial_per_million,
                   output_cost_rial_per_million = EXCLUDED.output_cost_rial_per_million,
                   revenue_margin_percent = EXCLUDED.revenue_margin_percent,
                   max_turn_rial = EXCLUDED.max_turn_rial,
                   knowledge_enabled = EXCLUDED.knowledge_enabled,
                   knowledge_base_url = EXCLUDED.knowledge_base_url,
                   knowledge_api_key = EXCLUDED.knowledge_api_key,
                   knowledge_api_key_ciphertext = EXCLUDED.knowledge_api_key_ciphertext,
                   knowledge_model = EXCLUDED.knowledge_model,
                   knowledge_max_results = EXCLUDED.knowledge_max_results,
                   research_enabled = EXCLUDED.research_enabled,
                   research_model_alias = EXCLUDED.research_model_alias,
                   research_max_rounds = EXCLUDED.research_max_rounds,
                   research_max_context_bytes = EXCLUDED.research_max_context_bytes,
                   research_ttl_hours = EXCLUDED.research_ttl_hours,
                   research_max_spend_rial = EXCLUDED.research_max_spend_rial,
                   research_external_web = EXCLUDED.research_external_web,
                   research_min_data_readiness = EXCLUDED.research_min_data_readiness,
                   updated_at = now()`,
    [
      input.enabled ?? current.enabled,
      (input.baseUrl ?? current.baseUrl).trim(),
      masterKey.ciphertext,
      (input.chatModel ?? current.chatModel).trim(),
      (input.embeddingModel ?? current.embeddingModel).trim(),
      input.virtualKeysEnabled ?? current.virtualKeysEnabled,
      current.usdRialRate,
      current.gatewayCostingEnabled,
      current.inputCostRialPerMillion,
      current.outputCostRialPerMillion,
      current.revenueMarginPercent,
      Math.round(current.maxTurnRial),
      input.knowledgeEnabled ?? current.knowledgeEnabled,
      (input.knowledgeBaseUrl ?? current.knowledgeBaseUrl).trim(),
      knowledgeLegacyPlaintext,
      knowledge.ciphertext,
      (input.knowledgeModel ?? current.knowledgeModel).trim(),
      input.knowledgeMaxResults ?? current.knowledgeMaxResults,
      input.researchEnabled ?? current.researchEnabled,
      (input.researchModelAlias ?? current.researchModelAlias).trim(),
      input.researchMaxRounds ?? current.researchMaxRounds,
      input.researchMaxContextBytes ?? current.researchMaxContextBytes,
      input.researchTtlHours ?? current.researchTtlHours,
      input.researchMaxSpendRial ?? current.researchMaxSpendRial,
      input.researchExternalWeb ?? current.researchExternalWeb,
      input.researchMinDataReadiness ?? current.researchMinDataReadiness,
    ],
  );
  return getAiGatewayConfig();
}

/**
 * The AI commercial costing settings, written ONLY from the Billing rates
 * console (`/api/platform/billing/rates`). `/platform/ai` keeps the technical
 * connection (models, keys, base URL) and no longer accepts these fields —
 * mergeGatewayConfig preserves them untouched — so this is the one writable
 * path for what an AI turn costs a business.
 */
export interface AiCostingConfig {
  usdRialRate: number | null;
  gatewayCostingEnabled: boolean;
  inputCostRialPerMillion: number;
  outputCostRialPerMillion: number;
  revenueMarginPercent: number;
  maxTurnRial: number;
}

export async function getAiCostingConfig(): Promise<AiCostingConfig> {
  const config = await getAiGatewayConfig();
  return {
    usdRialRate: config.usdRialRate,
    gatewayCostingEnabled: config.gatewayCostingEnabled,
    inputCostRialPerMillion: config.inputCostRialPerMillion,
    outputCostRialPerMillion: config.outputCostRialPerMillion,
    revenueMarginPercent: config.revenueMarginPercent,
    maxTurnRial: config.maxTurnRial,
  };
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Math.floor(Number(value));
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export async function saveAiCostingConfig(
  input: Partial<AiCostingConfig>,
): Promise<AiCostingConfig> {
  const current = await getAiCostingConfig();
  const next: AiCostingConfig = {
    usdRialRate:
      input.usdRialRate === undefined
        ? current.usdRialRate
        : input.usdRialRate == null || input.usdRialRate <= 0
          ? null
          : Math.floor(input.usdRialRate),
    gatewayCostingEnabled: input.gatewayCostingEnabled ?? current.gatewayCostingEnabled,
    inputCostRialPerMillion:
      nonNegativeInteger(input.inputCostRialPerMillion) ?? current.inputCostRialPerMillion,
    outputCostRialPerMillion:
      nonNegativeInteger(input.outputCostRialPerMillion) ?? current.outputCostRialPerMillion,
    revenueMarginPercent:
      nonNegativeInteger(input.revenueMarginPercent) ?? current.revenueMarginPercent,
    maxTurnRial: nonNegativeInteger(input.maxTurnRial) ?? current.maxTurnRial,
  };
  await query(
    `INSERT INTO platform_ai_gateway (id) VALUES (true) ON CONFLICT (id) DO NOTHING`,
  );
  await query(
    `UPDATE platform_ai_gateway
        SET usd_rial_rate = $1,
            gateway_costing_enabled = $2,
            input_cost_rial_per_million = $3,
            output_cost_rial_per_million = $4,
            revenue_margin_percent = $5,
            max_turn_rial = $6,
            updated_at = now()
      WHERE id = true`,
    [
      next.usdRialRate,
      next.gatewayCostingEnabled,
      next.inputCostRialPerMillion,
      next.outputCostRialPerMillion,
      next.revenueMarginPercent,
      next.maxTurnRial,
    ],
  );
  const { publishPriceVersion } = await import("./billing/runtime");
  if (input.inputCostRialPerMillion !== undefined) {
    await publishPriceVersion({
      targetType: "meter",
      targetKey: "ai.input_tokens",
      unit: "token",
      unitAmountRial: next.inputCostRialPerMillion,
      unitSize: 1_000_000,
    });
  }
  if (input.outputCostRialPerMillion !== undefined) {
    await publishPriceVersion({
      targetType: "meter",
      targetKey: "ai.output_tokens",
      unit: "token",
      unitAmountRial: next.outputCostRialPerMillion,
      unitSize: 1_000_000,
    });
  }
  return getAiCostingConfig();
}

// ---------------------------------------------------------------------------
// Business & Branch Gateways
// ---------------------------------------------------------------------------

type BusinessGatewayRow = {
  id?: string;
  business_id: string;
  location_id: string | null;
  virtual_key_ciphertext: string | null;
  key_alias: string | null;
  spend_usd: string | null;
  synced_at: string | null;
  sync_error: string | null;
};

const BUSINESS_GATEWAY_COLUMNS =
  "id, business_id, location_id, virtual_key_ciphertext, key_alias, spend_usd, synced_at, sync_error";

function rowToBusinessGateway(row: BusinessGatewayRow): BusinessGateway {
  const virtualKey = readStoredCredential(row.virtual_key_ciphertext);
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id ?? null,
    virtualKey: virtualKey.value || null,
    // A stored-but-undecryptable credential is reported as such: the row is
    // the platform's only memory of a possibly live LiteLLM key, so it must
    // never look like "no key was ever issued".
    credentialState: virtualKey.state,
    keyAlias: row.key_alias ?? null,
    spendUsd: numberValue(row.spend_usd),
    syncedAt: row.synced_at,
    syncError: row.sync_error ?? null,
  };
}

function isGatewayScope(businessId: string, locationId: string | null): boolean {
  return isUuid(businessId) && (locationId === null || isUuid(locationId));
}

/**
 * Get gateway row for a business or a specific branch.
 * If locationId is provided, queries for that branch.
 * If locationId is null/undefined, queries for the business-level gateway (location_id IS NULL).
 */
export async function getBusinessGateway(
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway | null> {
  const loc = locationId ?? null;
  // A malformed branch is not a missing row: callers may inherit the
  // business credential for a missing row, but must not do so on bad input.
  if (!isGatewayScope(businessId, loc)) throw new BusinessLocationMismatchError();
  const { rows } = await query<BusinessGatewayRow>(
    `SELECT ${BUSINESS_GATEWAY_COLUMNS}
       FROM ai_business_gateway
      WHERE business_id = $1
        AND (
          ($2::uuid IS NOT NULL AND location_id = $2::uuid)
          OR
          ($2::uuid IS NULL AND location_id IS NULL)
        )`,
    [businessId, loc],
  );
  return rows[0] ? rowToBusinessGateway(rows[0]) : null;
}

/** Get gateway row for a specific branch. */
export async function getBranchGateway(
  businessId: string,
  locationId: string,
): Promise<BusinessGateway | null> {
  return getBusinessGateway(businessId, locationId);
}

/** List all branch gateways for a business. */
export async function listBranchGateways(businessId: string): Promise<BusinessGateway[]> {
  if (!isUuid(businessId)) return [];
  const { rows } = await query<BusinessGatewayRow>(
    `SELECT ${BUSINESS_GATEWAY_COLUMNS}
       FROM ai_business_gateway
      WHERE business_id = $1
        AND location_id IS NOT NULL`,
    [businessId],
  );
  return rows.map(rowToBusinessGateway);
}

/** List business/branch gateway rows. Platform scope. */
export async function listBusinessGateways(
  businessId?: string,
  locationId?: string | null,
): Promise<BusinessGateway[]> {
  if (businessId !== undefined && !isUuid(businessId)) return [];
  if (locationId != null && !isUuid(locationId)) return [];
  return withoutTenantScope("platform", async () => {
    let sql = `SELECT ${BUSINESS_GATEWAY_COLUMNS} FROM ai_business_gateway`;
    const params: unknown[] = [];
    const conditions: string[] = [];

    if (businessId) {
      params.push(businessId);
      conditions.push(`business_id = $${params.length}`);
    }

    if (locationId !== undefined) {
      if (locationId === null) {
        conditions.push(`location_id IS NULL`);
      } else {
        params.push(locationId);
        conditions.push(`location_id = $${params.length}`);
      }
    }

    if (conditions.length > 0) {
      sql += ` WHERE ` + conditions.join(" AND ");
    }

    sql += ` ORDER BY business_id, location_id NULLS FIRST`;
    const { rows } = await query<BusinessGatewayRow>(sql, params);
    return rows.map(rowToBusinessGateway);
  });
}

/**
 * Batch-read only the key rows needed by one paginated console response:
 * one business-default row per visible business plus the selected branch row.
 * It deliberately does not decrypt keys for every tenant in the fleet.
 */
export async function listBusinessGatewaysForConsole(
  businessIds: string[],
  focusedBranch: { businessId: string; locationId: string } | null = null,
): Promise<BusinessGateway[]> {
  const uniqueBusinessIds = [...new Set(businessIds)];
  if (uniqueBusinessIds.length === 0 && !focusedBranch) return [];
  if (uniqueBusinessIds.some((id) => !isUuid(id))) return [];
  return withoutTenantScope("platform", async () => {
    const { rows } = await query<BusinessGatewayRow>(
      `SELECT ${BUSINESS_GATEWAY_COLUMNS}
         FROM ai_business_gateway
        WHERE (business_id = ANY($1::uuid[]) AND location_id IS NULL)
           OR ($2::text <> '' AND $3::text <> ''
               AND business_id::text = $2 AND location_id::text = $3)
        ORDER BY business_id, location_id NULLS FIRST`,
      [uniqueBusinessIds, focusedBranch?.businessId ?? "", focusedBranch?.locationId ?? ""],
    );
    return rows.map(rowToBusinessGateway);
  });
}

/** Return one decryptable virtual key for the optional operator gateway probe. */
export async function getAnyBusinessGatewayWithKey(): Promise<BusinessGateway | null> {
  return withoutTenantScope("platform", async () => {
    const { rows } = await query<BusinessGatewayRow>(
      `SELECT ${BUSINESS_GATEWAY_COLUMNS}
         FROM ai_business_gateway
        WHERE virtual_key_ciphertext IS NOT NULL
          AND btrim(virtual_key_ciphertext) <> ''
        ORDER BY updated_at DESC
        LIMIT 1`,
    );
    const row = rows[0] ? rowToBusinessGateway(rows[0]) : null;
    return row?.virtualKey ? row : null;
  });
}

/**
 * Ensure an identity-only row exists for a business or branch, without
 * minting a virtual key. Used by callers that need a tracked row to attach
 * a key to later; model/budget/rate-limit policy is never part of this row —
 * LiteLLM owns model access policy entirely.
 */
export async function saveBusinessGateway(
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway> {
  const loc = locationId ?? null;
  if (!isGatewayScope(businessId, loc)) throw new BusinessLocationMismatchError();
  await query(
    `INSERT INTO ai_business_gateway (business_id, location_id, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (business_id, location_id)
     DO UPDATE SET updated_at = now()`,
    [businessId, loc],
  );
  return (await getBusinessGateway(businessId, loc)) ?? emptyBusinessGateway(businessId, loc);
}

/**
 * Record a virtual key against a business or branch. Platform scope.
 *
 * The key is always written as ciphertext, and a *stored* credential is never
 * replaced by an empty one: callers that only want to report a problem use
 * {@link recordCredentialSyncError} instead, which never touches the key
 * column. That separation is what keeps "the ciphertext could not be
 * decrypted" from turning into "the credential was silently dropped".
 */
async function storeVirtualKey(input: {
  businessId: string;
  locationId?: string | null;
  virtualKey: string;
  keyAlias: string;
  syncError?: string | null;
}): Promise<BusinessGateway> {
  const loc = input.locationId?.trim() || null;
  const virtualKeyCiphertext = encryptForStorage(input.virtualKey);
  if (!virtualKeyCiphertext) {
    throw new Error("ai_gateway_missing_virtual_key: refusing to store an empty credential");
  }
  return withoutTenantScope("platform", async () => {
    await query(
      `INSERT INTO ai_business_gateway
         (business_id, location_id, virtual_key_ciphertext, key_alias, synced_at, sync_error, updated_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $5::text IS NULL THEN now() ELSE NULL END, $5, now())
       ON CONFLICT (business_id, location_id)
       DO UPDATE SET virtual_key_ciphertext = EXCLUDED.virtual_key_ciphertext,
                     key_alias = EXCLUDED.key_alias,
                     synced_at = CASE WHEN $5::text IS NULL THEN now() ELSE ai_business_gateway.synced_at END,
                     sync_error = EXCLUDED.sync_error,
                     updated_at = now()`,
      [
        input.businessId,
        loc,
        virtualKeyCiphertext,
        input.keyAlias,
        input.syncError ?? null,
      ],
    );
    return (await getBusinessGateway(input.businessId, loc)) ?? emptyBusinessGateway(input.businessId, loc);
  });
}

/**
 * Record a technical problem on a business/branch row *without* touching the
 * stored credential.
 *
 * This is the only way to report "the credential is there but unreadable" or
 * "the last sync failed": the ciphertext column is left exactly as it was, so
 * a failure can never be the reason a live credential disappears from the
 * platform's memory.
 */
async function recordCredentialSyncError(input: {
  businessId: string;
  locationId?: string | null;
  syncError: string;
  keyAlias?: string | null;
}): Promise<BusinessGateway> {
  const loc = input.locationId?.trim() || null;
  return withoutTenantScope("platform", async () => {
    await query(
      `INSERT INTO ai_business_gateway
         (business_id, location_id, key_alias, sync_error, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (business_id, location_id)
       DO UPDATE SET key_alias = COALESCE(EXCLUDED.key_alias, ai_business_gateway.key_alias),
                     sync_error = EXCLUDED.sync_error,
                     updated_at = now()`,
      [input.businessId, loc, input.keyAlias ?? null, input.syncError],
    );
    return (await getBusinessGateway(input.businessId, loc)) ?? emptyBusinessGateway(input.businessId, loc);
  });
}

/**
 * Leave a visible, retryable "this business/branch currently has no valid
 * virtual key" row — used when a revoke succeeds but the replacement
 * provisioning that rotation attempted afterwards fails. Never silently
 * drops the row (which would read as "never configured" rather than "needs
 * attention") and never re-uses a key that is already confirmed revoked.
 */
async function recordNoValidKey(input: {
  businessId: string;
  locationId?: string | null;
  keyAlias: string | null;
  syncError: string;
}): Promise<BusinessGateway> {
  const loc = input.locationId?.trim() || null;
  return withoutTenantScope("platform", async () => {
    await query(
      `INSERT INTO ai_business_gateway
         (business_id, location_id, virtual_key_ciphertext, key_alias, synced_at, sync_error, updated_at)
       VALUES ($1, $2, NULL, $3, NULL, $4, now())
       ON CONFLICT (business_id, location_id)
       DO UPDATE SET virtual_key_ciphertext = NULL,
                     key_alias = COALESCE(EXCLUDED.key_alias, ai_business_gateway.key_alias),
                     synced_at = NULL,
                     sync_error = EXCLUDED.sync_error,
                     updated_at = now()`,
      [input.businessId, loc, input.keyAlias, input.syncError],
    );
    return (await getBusinessGateway(input.businessId, loc)) ?? emptyBusinessGateway(input.businessId, loc);
  });
}

// ---------------------------------------------------------------------------
// Business ↔ branch integrity (issue #748, P0-3)
//
// The admin API accepts both `businessId` and `locationId` from the console.
// Every branch-level lifecycle action must refuse a location that does not
// actually belong to the given business — a forged or stale pair must never
// reach a provision/verify/rotate/revoke call.
// ---------------------------------------------------------------------------

export class BusinessLocationMismatchError extends Error {
  constructor() {
    super("ai_gateway_location_business_mismatch");
    this.name = "BusinessLocationMismatchError";
  }
}

/** True when `locationId` is null (business-level scope) or genuinely belongs to `businessId`. */
export async function locationBelongsToBusiness(
  businessId: string,
  locationId: string | null,
): Promise<boolean> {
  if (!isGatewayScope(businessId, locationId)) return false;
  if (locationId === null) return true;
  return withoutTenantScope("platform", async () => {
    const { rows } = await query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM locations WHERE id = $1 AND business_id = $2
       ) AS ok`,
      [locationId, businessId],
    );
    return rows[0]?.ok ?? false;
  });
}

/** Defense in depth: every branch-level lifecycle function calls this before touching a row. */
async function assertLocationBelongsToBusiness(businessId: string, locationId: string | null): Promise<void> {
  if (!(await locationBelongsToBusiness(businessId, locationId))) {
    throw new BusinessLocationMismatchError();
  }
}

/** Forget the virtual key and the row that held it. Platform scope. */
export async function clearVirtualKey(businessId: string, locationId?: string | null): Promise<void> {
  const loc = locationId ?? null;
  if (!isGatewayScope(businessId, loc)) throw new BusinessLocationMismatchError();
  await withoutTenantScope("platform", async () => {
    await query(
      `DELETE FROM ai_business_gateway
        WHERE business_id = $1
          AND (
            ($2::uuid IS NOT NULL AND location_id = $2::uuid)
            OR
            ($2::uuid IS NULL AND location_id IS NULL)
          )`,
      [businessId, loc],
    );
  });
}

// ---------------------------------------------------------------------------
// The gateway's own management API
// ---------------------------------------------------------------------------

interface GatewayResponse {
  status: number;
  body: unknown;
}

async function gatewayRequest(
  config: AiGatewayConfig,
  url: string,
  init: { method: "GET" | "POST"; body?: unknown },
): Promise<GatewayResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MANAGEMENT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        ...(config.masterKey ? { Authorization: `Bearer ${config.masterKey}` } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: controller.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

export interface GatewayCallError {
  code: string;
  message: string;
  /** The proxy's own explanation of the failure, when it sent one. */
  detail: string | null;
}

function stage(input: {
  key: GatewayProbe["stages"][number]["key"];
  label: string;
  ok: boolean;
  skipped?: boolean;
  status?: number | null;
  model?: string | null;
  message?: string | null;
  detail?: string | null;
}): GatewayProbe["stages"][number] {
  return {
    key: input.key,
    label: input.label,
    ok: input.ok,
    ...(input.skipped ? { skipped: true } : {}),
    status: input.status ?? null,
    model: input.model ?? null,
    message: input.message ?? null,
    detail: input.detail ?? null,
  };
}

async function completionProbe(config: AiGatewayConfig, input: { authKey: string; model: string; key: GatewayProbe["stages"][number]["key"]; label: string }): Promise<GatewayProbe["stages"][number]> {
  const model = input.model.trim();
  if (!model) {
    return stage({
      key: input.key,
      label: input.label,
      ok: false,
      model: null,
      message: "نام مستعار مدل گفت‌وگو تنظیم نشده است.",
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MANAGEMENT_TIMEOUT_MS);
  try {
    const res = await fetch(chatCompletionsUrl(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.authKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        stream: false,
      }),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => "");
    if (ok(res.status)) {
      return stage({
        key: input.key,
        label: input.label,
        ok: true,
        status: res.status,
        model,
        message: "تکمیل آزمایشی موفق بود.",
      });
    }
    const err = normalizeProviderError(res.status, text);
    return stage({
      key: input.key,
      label: input.label,
      ok: false,
      status: res.status,
      model,
      message: providerErrorReason(err) ?? gatewayStatusMessage(res.status),
      detail: err.detail ?? err.sanitizedBody,
    });
  } catch {
    return stage({
      key: input.key,
      label: input.label,
      ok: false,
      model,
      message: "درخواست تکمیل آزمایشی به دروازه نرسید.",
    });
  } finally {
    clearTimeout(timer);
  }
}

function asError(status: number, body?: unknown): GatewayCallError {
  if (status === 0) {
    return {
      code: "ai_gateway_unreachable",
      message: "دروازه در دسترس نیست (اتصال برقرار نشد).",
      detail: null,
    };
  }
  return {
    code: status === 401 || status === 403 ? "ai_gateway_auth" : "ai_gateway_error",
    message: gatewayStatusMessage(status),
    detail: parseGatewayErrorDetail(body),
  };
}

/**
 * The one throw of this module: provisioning is an explicit operator action,
 * so the operator is entitled to the code *and* the proxy's own explanation.
 * `message` stays the code so the route's `startsWith("ai_gateway")` contract
 * keeps working; the explanation rides along as `detail`.
 */
export class GatewayProvisioningError extends Error {
  readonly code: string;
  readonly detail: string | null;

  constructor(code: string, detail: string | null) {
    super(code);
    this.name = "GatewayProvisioningError";
    this.code = code;
    this.detail = detail;
  }
}

function ok(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Multi-stage LiteLLM diagnostic — real auth, model and completion checks. */
export async function probeGateway(
  config: AiGatewayConfig,
  options: { platformModel?: string; virtualKey?: string | null } = {},
): Promise<GatewayProbe> {
  const started = Date.now();
  const stages: GatewayProbe["stages"] = [];
  const health = await gatewayRequest(config, livelinessUrl(config.baseUrl), { method: "GET" });
  if (!ok(health.status)) {
    const error = asError(health.status, health.body);
    stages.push(stage({
      key: "server",
      label: "Gateway reachable",
      ok: false,
      status: health.status || null,
      message: error.message,
      detail: error.detail,
    }));
    return {
      ok: false,
      latencyMs: null,
      models: [],
      error: joinGatewayDetail(error.message, error.detail),
      stages,
    };
  }
  stages.push(stage({ key: "server", label: "Gateway reachable", ok: true, status: health.status, message: "دروازه در دسترس است." }));

  if (!config.masterKey) {
    stages.push(stage({ key: "auth", label: "Master key accepted", ok: false, message: "کلید مدیر تنظیم نشده است." }));
    return { ok: false, latencyMs: Date.now() - started, models: [], error: "کلید مدیر تنظیم نشده است.", stages };
  }

  const modelInfo = await gatewayRequest(config, modelInfoUrl(config.baseUrl), { method: "GET" });
  if (!ok(modelInfo.status)) {
    const error = asError(modelInfo.status, modelInfo.body);
    stages.push(stage({ key: "auth", label: "Master key accepted", ok: false, status: modelInfo.status, message: error.message, detail: error.detail }));
    return {
      ok: false,
      latencyMs: Date.now() - started,
      models: [],
      error: joinGatewayDetail(error.message, error.detail),
      stages,
    };
  }
  stages.push(stage({ key: "auth", label: "Master key accepted", ok: true, status: modelInfo.status, message: "کلید مدیر پذیرفته شد." }));

  const models = parseGatewayModels(modelInfo.body);
  const model = config.chatModel.trim() || options.platformModel?.trim() || "";
  const modelOk = Boolean(model) && models.includes(model);
  stages.push(stage({
    key: "model_alias",
    label: "Model alias exists",
    ok: modelOk,
    status: modelInfo.status,
    model: model || null,
    message: modelOk ? "نام مستعار مدل در LiteLLM موجود است." : `مدل ${model || "—"} در /model/info پیدا نشد.`,
    detail: modelOk ? null : `Available: ${models.join(", ") || "none"}`,
  }));
  if (!modelOk) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      models,
      error: `مدل ${model || "—"} در LiteLLM پیدا نشد.`,
      stages,
    };
  }

  const masterCompletion = await completionProbe(config, {
    authKey: config.masterKey,
    model,
    key: "master_completion",
    label: "Master-key minimal completion",
  });
  stages.push(masterCompletion);
  if (!masterCompletion.ok) {
    return { ok: false, latencyMs: Date.now() - started, models, error: masterCompletion.message, stages };
  }

  if (options.virtualKey) {
    const virtualCompletion = await completionProbe(config, {
      authKey: options.virtualKey,
      model,
      key: "virtual_key_completion",
      label: "Business virtual-key completion",
    });
    stages.push(virtualCompletion);
  } else {
    stages.push(stage({
      key: "virtual_key_completion",
      label: "Business virtual-key completion",
      ok: true,
      skipped: true,
      model,
      message: "کلید مجازی برای تست سراسری انتخاب نشده است؛ از بخش کسب‌وکارها Verify را اجرا کنید.",
    }));
  }

  const failed = stages.find((item) => !item.ok && !item.skipped);
  return {
    ok: !failed,
    latencyMs: Date.now() - started,
    models,
    error: failed?.message ?? null,
    stages,
  };
}

/** Model aliases the gateway is serving. Empty when the admin key is absent. */
export async function listGatewayModels(config: AiGatewayConfig): Promise<string[]> {
  if (!config.masterKey) return [];
  const res = await gatewayRequest(config, modelInfoUrl(config.baseUrl), { method: "GET" });
  return ok(res.status) ? parseGatewayModels(res.body) : [];
}

export interface VirtualKeyInput {
  businessId: string;
  locationId?: string | null;
}

/**
 * Mint (or refresh) the virtual key for one business or branch and store it.
 *
 * Single-architecture rule (migration 0168): the minted key is an IDENTITY —
 * it carries the alias and business metadata and nothing else. No `models`
 * allowlist (changing the platform's chat alias would otherwise orphan every
 * existing key against the new model), and no max_budget / budget_duration /
 * tpm_limit / rpm_limit (those are LiteLLM's to enforce; a mirrored key budget
 * used to 429 tenants whose platform wallet still had credit). The platform
 * gate — wallet affordability — is the only billing stop on the request path.
 */
export async function provisionVirtualKey(
  config: AiGatewayConfig,
  input: VirtualKeyInput,
): Promise<BusinessGateway> {
  const loc = input.locationId ?? null;
  await assertLocationBelongsToBusiness(input.businessId, loc);
  const alias = virtualKeyAlias(input.businessId, loc);
  const existing = await getBusinessGatewayOrEmpty(input.businessId, loc);

  // A credential we cannot decrypt is still a credential (issue #757 §B).
  // Minting a second one here would leave the first one alive inside
  // LiteLLM, untracked and unrevokable — so the request is refused and the
  // operator is told how to recover instead.
  if (existing?.credentialState === "undecryptable") {
    await recordCredentialSyncError({
      businessId: input.businessId,
      locationId: loc,
      keyAlias: existing.keyAlias ?? alias,
      syncError: CREDENTIAL_UNDECRYPTABLE_ERROR,
    });
    throw new GatewayCredentialError(
      "ai_gateway_credential_undecryptable",
      `stored virtual key for ${alias} cannot be decrypted with this deployment's key`,
    );
  }

  if (existing?.virtualKey) {
    const res = await gatewayRequest(config, keyUpdateUrl(config.baseUrl), {
      method: "POST",
      // Only the identity metadata is refreshed; the key keeps whatever the
      // proxy itself enforces on it.
      body: { key: existing.virtualKey, key_alias: alias },
    });
    const update = classifyKeyUpdateResponse({ status: res.status, body: res.body });
    if (update.outcome === "absent") {
      // The proxy says this credential does not exist (a LiteLLM database
      // restored from an older backup forgets every tenant key at once). The
      // row is remembering a dead identity, so drop it and mint a replacement
      // below instead of surfacing a sync error that only "rotate" could fix.
      await clearVirtualKey(input.businessId, loc);
    } else if (update.outcome === "unconfirmed") {
      const error = asError(res.status, res.body);
      return storeVirtualKey({
        businessId: input.businessId,
        locationId: loc,
        virtualKey: existing.virtualKey,
        keyAlias: alias,
        syncError: joinGatewayDetail(error.message, error.detail),
      });
    } else {
      return storeVirtualKey({
        businessId: input.businessId,
        locationId: loc,
        virtualKey: existing.virtualKey,
        keyAlias: alias,
      });
    }
  }

  const res = await gatewayRequest(config, keyGenerateUrl(config.baseUrl), {
    method: "POST",
    body: {
      key_alias: alias,
      metadata: {
        business_id: input.businessId,
        ...(loc ? { location_id: loc } : {}),
        source: "cafe-pos",
      },
    },
  });
  if (!ok(res.status)) {
    const error = asError(res.status, res.body);
    throw new GatewayProvisioningError(error.code, error.detail);
  }
  const key = parseGeneratedKey(res.body);
  if (!key) {
    throw new GatewayProvisioningError("ai_gateway_bad_response", parseGatewayErrorDetail(res.body));
  }
  return storeVirtualKey({
    businessId: input.businessId,
    locationId: loc,
    virtualKey: key,
    keyAlias: alias,
  });
}

/**
 * Provision the business-level key immediately after a business is created.
 *
 * Business creation must not be rolled back when LiteLLM is temporarily down:
 * the gateway can be restarted and the admin can retry from the console. When
 * it is configured, however, a new tenant is ready for AI before the create
 * request returns — there is no second manual "generate key" step.
 */
export async function autoProvisionBusinessVirtualKey(businessId: string): Promise<BusinessGateway | null> {
  if (!isUuid(businessId)) return null;
  try {
    const [gateway] = await Promise.all([getAiGatewayConfig(), getPlatformAiConfig()]);
    if (!gateway.virtualKeysEnabled || !gateway.masterKey || !gateway.enabled) return null;

    return await provisionVirtualKey(gateway, {
      businessId,
      locationId: null,
    });
  } catch (error) {
    const syncError = error instanceof Error ? error.message : "ai_gateway_provision_failed";
    // Keep a visible retryable record without exposing the master key or
    // making tenant creation depend on gateway availability.
    try {
      await withoutTenantScope("platform", async () => {
        await query(
          `INSERT INTO ai_business_gateway
             (business_id, location_id, sync_error, updated_at)
           VALUES ($1, NULL, $2, now())
           ON CONFLICT (business_id, location_id)
           DO UPDATE SET sync_error = EXCLUDED.sync_error, updated_at = now()`,
          [businessId, syncError],
        );
      });
    } catch (recordError) {
      console.error("could not record automatic LiteLLM key provisioning failure", recordError);
    }
    console.error("automatic LiteLLM key provisioning failed", { businessId, error: syncError });
    return null;
  }
}

/**
 * Lazily guarantee a business's virtual key on the REQUEST path (the root
 * cause fix for "کلید مجازی این کسب‌وکار صادر نشده است" reaching tenants).
 *
 * A tenant whose key was never minted — created while the gateway was down, or
 * before virtual keys were switched on — used to be refused with
 * `tenant_virtual_key_missing` until an operator noticed. Now the first
 * request mints the key itself: the platform console's per-business readiness
 * read stays a read (it must not mint N keys in one page load), but the
 * request path, which is about to authenticate as this business, may.
 *
 * Failure here is never a hard error: the provisioning attempt is recorded on
 * the row (sync_error) and the turn fails closed exactly as before. A
 * per-process, per-business cooldown keeps a down gateway from adding a 10s
 * management call to every chat turn.
 */
const ensureKeyCooldownMs = 60_000;
const ensureKeyFailures = new Map<string, number>();

export async function ensureTenantVirtualKey(
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway | null> {
  const loc = locationId ?? null;
  if (!isGatewayScope(businessId, loc)) return null;
  const scope = loc ? `${businessId}:${loc}` : businessId;
  const existing = await getBusinessGateway(businessId, loc);
  if (existing?.virtualKey) return existing;

  const lastFailure = ensureKeyFailures.get(scope);
  if (lastFailure !== undefined && Date.now() - lastFailure < ensureKeyCooldownMs) return existing;

  const gateway = await getAiGatewayConfig();
  if (!gateway.enabled || !gateway.virtualKeysEnabled || !gateway.masterKey) return existing;

  try {
    const row = await provisionVirtualKey(gateway, { businessId, locationId: loc });
    ensureKeyFailures.delete(scope);
    return row;
  } catch (error) {
    ensureKeyFailures.set(scope, Date.now());
    console.error("lazy tenant virtual key provisioning failed", {
      businessId,
      locationId: loc,
      error: error instanceof Error ? error.message : error,
    });
    return existing;
  }
}

export interface RevokeKeyResult {
  ok: boolean;
  /** True when nothing needed to be revoked, or LiteLLM confirmed the key no longer exists. */
  alreadyGone: boolean;
  code?: string;
  detail?: string | null;
}

/**
 * Ask LiteLLM whether the credential is still there.
 *
 * Used as the *second* opinion after an unconfirmed delete: `/key/info` is a
 * documented endpoint whose 404 ("Key not found in database") is evidence
 * about the key itself, unlike a 404 that merely means "this route does not
 * exist". A 200 means the key is still live, which settles the question in
 * the other direction.
 *
 * Only a documented "the key is not there" answer may be used to clear a
 * local row. Everything else stays unconfirmed.
 */
async function confirmCredentialAbsent(
  config: AiGatewayConfig,
  virtualKey: string,
): Promise<{ absent: boolean; reason: string | null }> {
  const res = await gatewayRequest(config, keyInfoUrl(config.baseUrl, virtualKey), { method: "GET" });
  if (res.status === 404) {
    const absent = keyAbsentSignal(res.body);
    if (absent) return { absent: true, reason: absent };
    return { absent: false, reason: null };
  }
  if (res.status >= 200 && res.status < 300) {
    return { absent: false, reason: null };
  }
  return { absent: false, reason: null };
}

/**
 * Revoke a business or branch's virtual key.
 *
 * The local `ai_business_gateway` row is the platform's only memory of which
 * credential is live; it must never be cleared on anything weaker than
 * LiteLLM *confirming* the key is gone. `gatewayRequest()` turns network
 * failures and HTTP errors into a response object rather than throwing (by
 * design — a gateway outage must never become an assistant-facing
 * exception), which is exactly why this function, and not the caller, has to
 * inspect the status AND the body before touching the row.
 *
 * The confirmation contract (issue #757 §A):
 *
 * - a 2xx whose body is the documented `{ deleted_keys: [...] }` shape and
 *   names this credential → **deleted**;
 * - a 404 whose explanation is about the key itself ("No keys found", "Key …
 *   not found") → **already absent**;
 * - anything else — a malformed 2xx body, a 2xx whose `deleted_keys` does
 *   not name this credential (an empty list included), a 404 that is really a
 *   missing route, 401/403, 5xx, an unreachable proxy — → **unconfirmed**.
 *
 * An unconfirmed delete is followed by one documented second opinion
 * (`/key/info`), which may only *confirm absence*; it can never confirm a
 * deletion. Only a confirmed outcome clears the local row; every other one
 * preserves it, writes an actionable `sync_error` and reports failure.
 */
export async function revokeVirtualKey(
  config: AiGatewayConfig,
  businessId: string,
  locationId?: string | null,
): Promise<RevokeKeyResult> {
  const loc = locationId ?? null;
  await assertLocationBelongsToBusiness(businessId, loc);
  const existing = await getBusinessGatewayOrEmpty(businessId, loc);

  if (!existing) {
    // No row at all: there is no credential this platform knows about.
    return { ok: true, alreadyGone: true };
  }

  if (existing.credentialState === "undecryptable") {
    // The stored credential cannot be read, so it cannot be deleted by
    // value. Revoking it by its recorded alias is the only safe way to
    // remove it from the proxy; a failure leaves the row untouched and asks
    // for a credential recovery (issue #757 §B).
    return revokeUndecryptableCredential(config, businessId, loc, existing);
  }

  if (!existing.virtualKey) {
    // Nothing live to revoke at the gateway; any local row is at most a
    // stale sync_error placeholder and is safe to clear.
    await clearVirtualKey(businessId, loc);
    return { ok: true, alreadyGone: true };
  }

  const res = await gatewayRequest(config, keyDeleteUrl(config.baseUrl), {
    method: "POST",
    body: { keys: [existing.virtualKey] },
  });

  const classification = classifyKeyDeleteResponse({
    status: res.status,
    body: res.body,
    target: existing.virtualKey,
  });

  if (classification.outcome === "unconfirmed") {
    // One documented second opinion, which may only confirm absence.
    const second = await confirmCredentialAbsent(config, existing.virtualKey);
    if (second.absent) {
      await clearVirtualKey(businessId, loc);
      return { ok: true, alreadyGone: true };
    }
  }

  if (classification.outcome === "deleted" || classification.outcome === "already_absent") {
    await clearVirtualKey(businessId, loc);
    return { ok: true, alreadyGone: classification.outcome === "already_absent" };
  }

  // Failure — never delete the local row. Record an actionable sync_error so
  // the console shows the credential still exists and needs a retry.
  const error = asError(res.status, res.body);
  await recordCredentialSyncError({
    businessId,
    locationId: loc,
    keyAlias: existing.keyAlias ?? virtualKeyAlias(businessId, loc),
    syncError: joinGatewayDetail(
      "ابطال کلید مجازی در LiteLLM تأیید نشد؛ کلید محلی حفظ شد.",
      joinGatewayDetail(classification.reason, joinGatewayDetail(error.message, error.detail)),
    ),
  });
  return { ok: false, alreadyGone: false, code: error.code, detail: error.detail };
}

/**
 * The recovery path for a credential this deployment cannot decrypt.
 *
 * The key *value* is unreadable, but the row still knows the alias LiteLLM
 * was given, and LiteLLM can delete a key by alias. That is the only
 * operation that can remove a credential whose value is unknown — and it is
 * safe because it is confirmed exactly like any other delete.
 *
 * If it cannot be confirmed, the row is kept and the operator gets the
 * recovery steps: restore the deployment key, or revoke the credential in
 * LiteLLM under the recorded alias. Nothing is ever replaced automatically:
 * a replacement would leave the original credential alive and untracked.
 */
async function revokeUndecryptableCredential(
  config: AiGatewayConfig,
  businessId: string,
  locationId: string | null,
  existing: BusinessGateway,
): Promise<RevokeKeyResult> {
  const alias = existing.keyAlias ?? virtualKeyAlias(businessId, locationId);
  const res = await gatewayRequest(config, keyDeleteUrl(config.baseUrl), {
    method: "POST",
    body: { key_aliases: [alias] },
  });
  const classification = classifyKeyDeleteResponse({
    status: res.status,
    body: res.body,
    target: alias,
  });

  if (classification.outcome === "deleted" || classification.outcome === "already_absent") {
    // The proxy confirmed either outcome: it just removed the credential
    // behind this alias, or it already had nothing under that alias. Both
    // are documented, unambiguous evidence that nothing live is left behind
    // at LiteLLM under this alias — exactly the same confirmation contract
    // `revokeVirtualKey` applies to a readable key (issue #757 §A/§B). The
    // row is the platform's only memory of the credential, so once LiteLLM
    // confirms there is nothing to protect, holding on to an undecryptable
    // ciphertext serves no purpose and would only block recovery: clearing
    // it here is what lets a subsequent provision/rotate mint a fresh,
    // readable key instead of being stuck behind a permanent "needs
    // recovery" state for a credential that no longer exists anywhere.
    await clearVirtualKey(businessId, locationId);
    return { ok: true, alreadyGone: classification.outcome === "already_absent" };
  }

  const recovery =
    gatewayErrorText("ai_gateway_credential_recovery_required") ??
    "بازیابی اعتبارنامه لازم است.";
  await recordCredentialSyncError({
    businessId,
    locationId,
    keyAlias: alias,
    syncError: joinGatewayDetail(
      recovery,
      `alias=${alias}؛ ${classification.reason}`,
    ),
  });
  return {
    ok: false,
    alreadyGone: false,
    code: "ai_gateway_credential_undecryptable",
    detail: `stored credential for alias ${alias} could not be decrypted and could not be revoked by alias either`,
  };
}

/**
 * Rotate a business or branch's virtual key.
 *
 * Transactional at the lifecycle level: the old key is revoked and its
 * removal CONFIRMED before a replacement is ever requested. If revoke fails,
 * rotation stops immediately — the old key, and the local row that names it,
 * are both left exactly as they were, so nothing is orphaned and nothing
 * about the tenant's credential state is lost. If the replacement fails
 * *after* a confirmed revoke, the tenant genuinely has no valid key any more;
 * that state is recorded visibly (not silently dropped) and is retryable —
 * the next call sees no virtual key and provisions a fresh one.
 */
export async function rotateVirtualKey(
  config: AiGatewayConfig,
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway> {
  const loc = locationId ?? null;
  await assertLocationBelongsToBusiness(businessId, loc);
  const existing = await getBusinessGatewayOrEmpty(businessId, loc);

  if (existing?.credentialState === "undecryptable") {
    // The stored credential is unreadable. It is revoked by alias first —
    // and only a *confirmed* revocation may be followed by a replacement, so
    // the live credential can never end up orphaned next to a new one.
    const revoked = await revokeVirtualKey(config, businessId, loc);
    if (!revoked.ok) {
      throw new GatewayCredentialError(
        revoked.code ?? "ai_gateway_credential_undecryptable",
        revoked.detail ?? null,
      );
    }
    return provisionVirtualKey(config, { businessId, locationId: loc });
  }

  if (!existing?.virtualKey) {
    // No live key to protect — rotation degrades to plain provisioning.
    return provisionVirtualKey(config, { businessId, locationId: loc });
  }

  const revoked = await revokeVirtualKey(config, businessId, loc);
  if (!revoked.ok) {
    // The old key is still live and its row is untouched (revokeVirtualKey's
    // own guarantee). Refuse to mint a second, parallel credential.
    throw new GatewayProvisioningError(revoked.code ?? "ai_gateway_revoke_failed", revoked.detail ?? null);
  }

  try {
    return await provisionVirtualKey(config, { businessId, locationId: loc });
  } catch (err) {
    const code = err instanceof GatewayProvisioningError ? err.code : "ai_gateway_provision_failed";
    const detail = err instanceof GatewayProvisioningError ? err.detail : err instanceof Error ? err.message : null;
    await recordNoValidKey({
      businessId,
      locationId: loc,
      keyAlias: existing.keyAlias ?? virtualKeyAlias(businessId, loc),
      syncError: joinGatewayDetail(
        "کلید قبلی ابطال شد اما صدور کلید جایگزین ناموفق بود؛ این کسب‌وکار/شعبه اکنون بدون کلید معتبر است.",
        joinGatewayDetail(code, detail),
      ),
    });
    throw err;
  }
}

export async function verifyVirtualKey(
  config: AiGatewayConfig,
  businessId: string,
  locationId?: string | null,
  platformModel?: string,
): Promise<{ gateway: BusinessGateway | null; probe: GatewayProbe }> {
  const loc = locationId ?? null;
  await assertLocationBelongsToBusiness(businessId, loc);
  const existing = await getBusinessGatewayOrEmpty(businessId, loc);
  const model = resolveChatModel({
    platformModel: platformModel || config.chatModel || "",
    gateway: config,
    business: loc ? null : existing,
    branch: loc ? existing : null,
  });
  if (existing?.credentialState === "undecryptable") {
    // The credential is stored but unreadable. Say exactly that: reporting
    // "no key exists" would invite a replacement that orphans the live one.
    await recordCredentialSyncError({
      businessId,
      locationId: loc,
      keyAlias: existing.keyAlias ?? virtualKeyAlias(businessId, loc),
      syncError: CREDENTIAL_UNDECRYPTABLE_ERROR,
    });
    return {
      gateway: existing,
      probe: {
        ok: false,
        latencyMs: null,
        models: [],
        error: CREDENTIAL_UNDECRYPTABLE_ERROR,
        stages: [
          stage({
            key: "virtual_key_completion",
            label: "Business virtual-key completion",
            ok: false,
            model,
            message: CREDENTIAL_UNDECRYPTABLE_ERROR,
          }),
        ],
      },
    };
  }
  if (!existing?.virtualKey) {
    return {
      gateway: existing,
      probe: {
        ok: false,
        latencyMs: null,
        models: [],
        error: "کلید مجازی برای این کسب‌وکار وجود ندارد.",
        stages: [
          stage({
            key: "virtual_key_completion",
            label: "Business virtual-key completion",
            ok: false,
            model,
            message: "کلید مجازی برای این کسب‌وکار وجود ندارد.",
          }),
        ],
      },
    };
  }
  const started = Date.now();
  const completion = await completionProbe(config, {
    authKey: existing.virtualKey,
    model,
    key: "virtual_key_completion",
    label: "Business virtual-key completion",
  });
  const probe: GatewayProbe = {
    ok: completion.ok,
    latencyMs: Date.now() - started,
    models: [],
    error: completion.ok ? null : completion.message,
    stages: [completion],
  };
  if (!completion.ok) {
    await storeVirtualKey({
      businessId,
      locationId: loc,
      virtualKey: existing.virtualKey,
      keyAlias: existing.keyAlias ?? virtualKeyAlias(businessId, loc),
      syncError: joinGatewayDetail(completion.message ?? "تست کلید مجازی ناموفق بود.", completion.detail),
    });
  } else {
    await storeVirtualKey({
      businessId,
      locationId: loc,
      virtualKey: existing.virtualKey,
      keyAlias: existing.keyAlias ?? virtualKeyAlias(businessId, loc),
    });
  }
  return { gateway: (await getBusinessGatewayOrEmpty(businessId, loc)) ?? existing, probe };
}

/**
 * Ask the gateway what this key has spent. Diagnostic only.
 */
export async function refreshKeySpend(
  config: AiGatewayConfig,
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway | null> {
  const loc = locationId ?? null;
  await assertLocationBelongsToBusiness(businessId, loc);
  const existing = await getBusinessGatewayOrEmpty(businessId, loc);
  if (!existing?.virtualKey) return existing ?? null;
  const res = await gatewayRequest(config, keyInfoUrl(config.baseUrl, existing.virtualKey), { method: "GET" });
  const spend = ok(res.status) ? parseKeySpend(res.body) : null;
  if (!spend) return existing;
  await withoutTenantScope("platform", async () => {
    await query(
      `UPDATE ai_business_gateway
          SET spend_usd = $3, updated_at = now()
        WHERE business_id = $1
          AND (
            ($2::uuid IS NOT NULL AND location_id = $2::uuid)
            OR
            ($2::uuid IS NULL AND location_id IS NULL)
          )`,
      [businessId, loc, spend.spendUsd],
    );
  });
  return (await getBusinessGateway(businessId, loc)) ?? existing;
}

/** Platform-scoped read used by the provisioning path before a write. */
async function getBusinessGatewayOrEmpty(
  businessId: string,
  locationId?: string | null,
): Promise<BusinessGateway | null> {
  return withoutTenantScope("platform", () => getBusinessGateway(businessId, locationId));
}

// ---------------------------------------------------------------------------
// Costing resolution (settlement support for the billing ledger)
// ---------------------------------------------------------------------------

export interface GatewayCosting {
  usdRialRate: number;
}

export async function resolveGatewayCosting(): Promise<GatewayCosting | null> {
  try {
    const gateway = await getAiGatewayConfig();
    if (!gateway.gatewayCostingEnabled || !gateway.usdRialRate) return null;
    return { usdRialRate: gateway.usdRialRate };
  } catch (err) {
    console.error("ai gateway costing unavailable; settling on the token rates", err);
    return null;
  }
}

export async function resolveGatewayTurnPricing(
  costUsd: number | null | undefined,
  marginPercent: number,
): Promise<AiGatewayTurnPricing | null> {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd) || costUsd < 0) return null;
  const costing = await resolveGatewayCosting();
  if (!costing) return null;
  if (costUsd === 0) {
    return { costUsd: 0, costRial: 0, chargedRial: 0 };
  }
  const { costRial, chargedRial } = gatewayTurnPricing(costUsd, costing.usdRialRate, marginPercent);
  if (chargedRial <= 0) return null;
  return { costUsd, costRial, chargedRial };
}

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

/** Join a business or branch's gateway row to the model its calls will actually use. */
export function toPublicBusinessGateway(
  business: BusinessGateway,
  config: AiGatewayConfig,
  platformModel: string,
): PublicBusinessGateway {
  return {
    id: business.id,
    businessId: business.businessId,
    locationId: business.locationId,
    keyAlias: business.keyAlias,
    syncedAt: business.syncedAt,
    syncError: business.syncError,
    // A credential is "stored" (hasVirtualKey) independently of whether this
    // deployment can currently read it — see `credentialState`.
    hasVirtualKey: business.credentialState !== "absent",
    credentialState: business.credentialState,
    effectiveModel: resolveChatModel({
      platformModel,
      gateway: config,
      business: business.locationId ? null : business,
      branch: business.locationId ? business : null,
    }),
  };
}

export { defaultGatewayConfig, envGatewayConfig };
export type { AiGatewayConfig, BusinessGateway, GatewayProbe };
