/**
 * Issue #883 wave 3 — the MCP surface for the SUPERADMIN console.
 *
 * The tenant MCP at /api/mcp is built on three pillars this realm must keep
 * strictly separate:
 *
 *   1. Its own credential family. Tenant tokens start with `posmcp_`; console
 *      tokens start with `pospmcp_`. Nothing on either side parses the other
 *      family's segment shape, so presentation can never cross realms.
 *   2. Its own authorization vocabulary. Tenant tools are gated by pos scopes
 *      and tenant permissions; console tools are gated per tool by a
 *      PlatformCapability — re-verified LIVE against the admin's role on every
 *      call, because a role demotion can never leave a token powerful.
 *   3. Its own audit surface into platform_audit_log; every tool call —
 *      including read calls involving tenant-bridged data — writes one row.
 *
 * Bridge scope: writes never happen here directly; everything runs through
 * the console's existing platform services (setBusinessStatus,
 * setBusinessFeature, …), so idempotency, validation and side effects are
 * whatever the console UI itself has — MCP adds no new authority.
 */
import { randomBytes, createHash } from "node:crypto";
import { query, withoutTenantScope } from "../db";
import { platformCan, type PlatformAdminRole, type PlatformCapability } from "../platform-admin";
import { PLATFORM_MCP_TOKEN_PREFIX } from "./platform-client-config";
import { MCP_TOKEN_PREFIX } from "./oauth";
import {
  queryBusinesses,
  setBusinessStatus,
  setBusinessFeature,
  listFeatureFlags,
  businessFeatures,
  businessUsage,
  getBusinessIdentity,
  queryAudit,
  querySupportTickets,
  getSupportTicket,
  addSupportMessage,
  updateSupportTicket,
  queryBugReports,
  getBugReport,
  SupportTicketNotFoundError,
} from "../platform-service";
import { validateTicketInput } from "../support-service";
// Batch BL — the Billing Control Center. Every verb rides the console's own
// services with the capability the route demands, and the money/price-policy
// writes are stepUp like their consoles.
import {
  listBillingPlans,
  saveBillingPlan,
  activatePlan,
  retirePlan,
  deleteDraftPlan,
  listFeatureCatalogue,
  listPlanFeatures,
  savePlanFeature,
  deletePlanFeature,
  listEntitlements,
  grantEntitlement,
  revokeEntitlement,
} from "../billing-plans-service";
import {
  listSubscriptions,
  listInvoices,
  voidBillingInvoice,
  applyInvoicePayment,
  changeBusinessPlan,
  cancelBusinessSubscription,
  reactivateBusinessSubscription,
  setAutoRenew,
} from "../subscription-service";
import {
  listPayments,
  saveCreditPackage,
  grantCredits,
  deductCredits,
  getWallet,
} from "../wallet-service";
import { reviewManualPayment } from "../billing-service";
import {
  listSpendPolicies,
  getSpendPolicy,
  evaluateBusinessSpend,
  saveSpendPolicy,
  readCommercialSettings,
  saveCommercialSettings,
} from "../billing/runtime";
import { getPublicMessageConfig, saveMessageRates } from "../messaging-billing";
import { getMediaConfig, saveMediaTariff } from "../media-service";
import { validateMediaTariffInput } from "../media";
import { getAiCostingConfig, saveAiCostingConfig } from "../ai-gateway-service";
// Batch BM — tenant lifecycle: provisioning, identity edits, and the typed-
// phrase destructive lanes (reset / hard delete), all via the console's own
// services with the same guards the routes enforce.
import {
  provisionBusiness,
  validateProvisionBody,
  shouldCompleteSetupForPlatformProvision,
} from "../business-provisioning";
import {
  resetBusiness,
  hardDeleteBusiness,
  getBusiness,
  renameBusinessSubdomain,
  updateBusiness,
  systemStatus,
} from "../platform-service";
import {
  businessLifecycleConfirmationPhrase,
  businessLifecycleTransition,
  type BusinessLifecycleConfirmationAction,
  type BusinessLifecycleStatus,
} from "../platform-business-lifecycle";
import {
  applyBusinessLifecycleTransition,
  BusinessLifecycleMutationError,
} from "../platform-business-lifecycle-service";
import { businessDestructivePhrase } from "../platform-admin";
import { listPairingCodes, listPairingLocations } from "../pairing-service";
import { listSiteDevices } from "../site-device-service";
// Issue #1432 — read-only operational diagnostics: local installations,
// managed-backup diagnosis and service activation/retention. Every one of
// these is a READ of a service the console already owns; the matching writes
// (credential minting/rotation, backup run/restore/delete, activation and
// retention changes) deliberately have no verb here.
import { listLocalInstallations } from "../local-activation-cloud-service";
import { diagnoseBusinessBackup } from "../platform-tenant-backup-ops";
import { listBusinessServices, listServiceRuntimeSummary } from "../service-activation/activation-service";
import { listBusinessRetentionOverrides } from "../service-activation/retention-service";
import { readServiceAdminCatalogue } from "../service-activation/catalogue-view";
// Batch BN2 — the last exception rows: exception-inbox reads, per-business
// app availability, and the access-control revocations (mirroring the
// revoke_entitlement doctrine: withdrawing access is honest ops; issuing it
// stays console-side).
import {
  businessAppAvailability,
  InvalidAppAvailabilityStateError,
  setBusinessAppAvailability,
} from "../app-availability-service";
import { appForKey } from "../apps";
import { updatePlatformAdmin } from "../platform-service";
// Issue #1430 — the Business Control Center's read-only MCP surface. The
// directory query itself stays in queryBusinesses; this module only validates
// arguments and keeps owner-profile cross-business hints inside the
// credential's bridge scope.
import { listBusinessOwnerProfiles } from "../platform-owner-profile";
import {
  PlatformMcpInputError,
  parseBusinessDirectoryQuery,
  parseMembershipId,
  scopeOwnerProfileForCredential,
  BUSINESS_DIRECTORY_FILTER_ENUMS,
  BUSINESS_DIRECTORY_MAX_PAGE,
  BUSINESS_DIRECTORY_MAX_PAGE_SIZE,
} from "./platform-business-tools";
// Issue #1429 — per-business usage and the console's report families through
// the existing tenant-scoped reporting boundary (never a second SQL engine).
import {
  withBusinessReporting,
  platformReportSection,
  platformStandardReport,
  platformCustomReport,
  type PlatformReportingContext,
} from "../platform-business-reporting";
import { PlatformReportError, type PlatformReportOptions } from "../platform-report-request";
import { resolveBusinessMoneyUnit } from "../ai-money-unit";
import {
  parseSingleBusinessTarget,
  parseUsageArguments,
  parseReportFamilyArguments,
  parseStandardReportArguments,
  parseCustomReportArguments,
  reportCurrencyMetadata,
  REPORT_MAX_RANGE_DAYS,
  REPORT_QUERY_MAX_CHARS,
  REPORT_FAMILY_OPTION_KEYS,
  REPORT_OPTION_KEYS,
  type ReportOptionKey,
  type ReportSectionFamily,
} from "./platform-reporting-tools";
// Batch BN — support content (the platform's own knowledge base), the CMS
// fleet's read lanes, the backup backup/restore console's safe verbs, and the
// system/observability dials. All service-backed; credential-shaped lanes
// (site API keys, backup restore tokens, release channels) stay console-side.
import {
  adminListKbArticles,
  adminCreateKbArticle,
  adminUpdateKbArticle,
  adminDeleteKbArticle,
  adminCreateKbCategory,
  adminUpdateKbCategory,
  adminDeleteKbCategory,
  adminCreateKbTag,
  adminUpdateKbTag,
  adminDeleteKbTag,
  parseCategoryInput,
  parseTagInput,
  parseArticleInput,
} from "../knowledge-service";
import { parseStudioTourInput, TOUR_STUDIO_TEMPLATES } from "../tour-studio";
import { KNOWLEDGE_PAGES, KNOWLEDGE_SECTIONS } from "../knowledge-base";
import { TOUR_ANCHORS } from "../tours";
import { ALL_PERMISSIONS } from "../permissions";
import { INDUSTRIES } from "../industries";
import {
  archiveStudioTour,
  deleteStudioTourDraft,
  getStudioTour,
  listStudioTourRevisions,
  listStudioTours,
  publishStudioTour,
  rollbackStudioTour,
  saveStudioTour,
  StudioTourServiceError,
} from "../tour-studio-service";
import {
  listMirroredCmsSites,
  resolvePlatformCmsConfig,
  listCmsSyncRuns,
} from "../cms/platform-control-service";
import {
  fetchCmsRoutingTable,
  fetchCmsThemePackages,
  fetchCmsDeployTargets,
} from "../cms/platform-client";
import { provisionSite, issueSiteApiKey } from "../cms/client";
import { runCmsMirror } from "../cms/platform-sync";
import { getMigrationStatus } from "../migration-status-service";
import { observabilityConfig, zoHealth } from "../observability";
import {
  listPlatformBackupRuns,
  getPlatformBackupHealth,
  getPlatformBackupConfigMasked,
  listPlatformLocalArtifacts,
  listPlatformCloudArtifacts,
  listPlatformRestoreRuns,
  localSchemaSnapshot,
  runPlatformBackupNow,
  verifyPlatformCloudObject,
} from "../platform-backup-service";
import { platformAudit } from "../platform-auth";
import { isPlatformMcpAccessToken } from "./platform-oauth";

// The credential family's canonical spelling lives in the client-safe
// `./platform-client-config` (issue #1126) — the mint format, this realm's
// prefix firewall and the generated client configs share one constant so they
// can never drift apart. Re-exported so existing importers keep working.
export { PLATFORM_MCP_TOKEN_PREFIX };
const TOKEN_PREFIX = PLATFORM_MCP_TOKEN_PREFIX;

/* ------------------------------------------------------------------------- */
/* Credential model                                                          */
/* ------------------------------------------------------------------------- */

export interface PlatformMcpConnection {
  id: string;
  adminId: string;
  adminName: string;
  adminRole: PlatformAdminRole;
  name: string;
  /** How the credential was obtained: a pasted token, or the OAuth consent flow. */
  origin: "token" | "oauth";
  capabilities: PlatformCapability[];
  /** Plain list of business ids the credential may bridge into. null = whole
   * platform. Never exposed to callers; it queries before every call. */
  businessIds: string[] | null;
  status: "active" | "revoked";
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/**
 * Authenticate a Bearer token against the console MCP table. Returns null for
 * every unresolvable shape — including tenant `posmcp_*` tokens, deliberately:
 * the parse failure is the firewall, not an error surface the client can
 * compare.
 */
export async function authenticatePlatformMcp(rawToken: string): Promise<PlatformMcpConnection | null> {
  if (!rawToken.startsWith(TOKEN_PREFIX)) return null;
  const hash = createHash("sha256").update(rawToken).digest("hex");
  // An OAuth access token resolves through its own table to the same kind of
  // connection row; a pasted token resolves by the hash on the row itself. The
  // two never overlap: an OAuth connection has no static hash, and the access
  // shape (`pospmcp_at_`) is never looked up as a static token.
  const isOauth = isPlatformMcpAccessToken(rawToken);
  return withoutTenantScope("platform-mcp auth", async () => {
    const { rows } = await query<{
      id: string;
      admin_id: string;
      admin_name: string;
      admin_role: PlatformAdminRole;
      name: string;
      origin: "token" | "oauth";
      capabilities: unknown;
      business_ids: unknown;
      last_used_at: string | null;
      expires_at: string | null;
      created_at: string;
      admin_active: boolean;
    }>(
      isOauth
        ? `SELECT c.id, c.admin_id, a.full_name AS admin_name, a.role AS admin_role,
                  c.name, c.origin, c.capabilities, c.business_ids, c.last_used_at, c.expires_at,
                  c.created_at, a.is_active AS admin_active
             FROM platform_mcp_oauth_tokens t
             JOIN platform_mcp_connections c ON c.id = t.connection_id
             JOIN platform_admins a ON a.id = c.admin_id
            WHERE t.token_hash = $1
              AND t.kind = 'access'
              AND t.revoked_at IS NULL
              AND (t.expires_at IS NULL OR t.expires_at > now())
              AND c.origin = 'oauth'
              AND c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at > now())`
        : `SELECT c.id, c.admin_id, a.full_name AS admin_name, a.role AS admin_role,
                  c.name, c.origin, c.capabilities, c.business_ids, c.last_used_at, c.expires_at,
                  c.created_at, a.is_active AS admin_active
             FROM platform_mcp_connections c
             JOIN platform_admins a ON a.id = c.admin_id
            WHERE c.token_hash = $1 AND c.origin = 'token' AND c.status = 'active'
              AND (c.expires_at IS NULL OR c.expires_at > now())`,
      [hash],
    );
    const row = rows[0];
    if (!row || !row.admin_active) return null;
    const businessIds = Array.isArray(row.business_ids)
      ? (row.business_ids as unknown[]).filter((x): x is string => typeof x === "string")
      : null;
    query(
      `UPDATE platform_mcp_connections SET last_used_at = now() WHERE id = $1`,
      [row.id],
    ).catch(() => undefined);
    return {
      id: row.id,
      adminId: row.admin_id,
      adminName: row.admin_name,
      adminRole: row.admin_role,
      name: row.name,
      origin: row.origin,
      capabilities: Array.isArray(row.capabilities)
        ? (row.capabilities as PlatformCapability[])
        : [],
      businessIds,
      status: "active",
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  });
}

/**
 * Issue #1126 §A — precise, session-authenticated token diagnosis for the
 * console's "test connection" action.
 *
 * The public `/api/platform/mcp` endpoint deliberately answers every auth
 * failure identically ("Invalid, expired or revoked"), because an
 * unauthenticated caller must not be able to compare outcomes. This function
 * is the other side of that bargain: called only from a route that already
 * holds a platform-admin session, it names the exact reason — wrong realm,
 * malformed, unknown, revoked, expired, minter deactivated — plus the row the
 * token identifies, so the owner gets actionable feedback instead of a riddle.
 * It never logs, echoes or persists the token itself (only its SHA-256 hash
 * is looked up), and unlike `authenticatePlatformMcp` it does NOT bump
 * `last_used_at`: a diagnostic is not client usage.
 *
 * Precedence when several faults hold: revoked (a deliberate kill) before
 * expired (time did it) before admin_inactive. All three mean "mint a new
 * token" — the order only decides which true sentence the owner reads.
 */
export type PlatformMcpDiagnosisStatus =
  | "valid"
  | "expired"
  | "revoked"
  | "admin_inactive"
  | "unknown"
  | "wrong_realm"
  | "malformed";

export interface DiagnosedPlatformMcpConnection extends PlatformMcpConnection {
  adminActive: boolean;
}

export interface PlatformMcpDiagnosis {
  status: PlatformMcpDiagnosisStatus;
  connection: DiagnosedPlatformMcpConnection | null;
}

export async function diagnosePlatformMcpToken(rawToken: string): Promise<PlatformMcpDiagnosis> {
  const value = (rawToken ?? "").trim();
  if (!value.startsWith(TOKEN_PREFIX)) {
    // Every tenant shape (`posmcp_…`, `posmcp_at_…`, …) shares the
    // `MCP_TOKEN_PREFIX` stem — and `pospmcp_` provably does not start with
    // it (the families differ at the fourth character), so this branch can
    // never misclassify a platform token.
    if (value.startsWith(MCP_TOKEN_PREFIX)) return { status: "wrong_realm", connection: null };
    return { status: "malformed", connection: null };
  }
  const hash = createHash("sha256").update(value).digest("hex");
  return withoutTenantScope("platform-mcp diagnose", async () => {
    const { rows } = await query<{
      id: string;
      admin_id: string;
      admin_name: string;
      admin_role: PlatformAdminRole;
      name: string;
      origin: "token" | "oauth";
      capabilities: unknown;
      business_ids: unknown;
      last_used_at: string | null;
      expires_at: string | null;
      created_at: string;
      status: string;
      admin_active: boolean;
      is_expired: boolean;
    }>(
      `SELECT c.id, c.admin_id, a.full_name AS admin_name, a.role AS admin_role,
              c.name, c.origin, c.capabilities, c.business_ids, c.last_used_at, c.expires_at,
              c.created_at, c.status, a.is_active AS admin_active,
              (c.expires_at IS NOT NULL AND c.expires_at <= now()) AS is_expired
         FROM platform_mcp_connections c
         JOIN platform_admins a ON a.id = c.admin_id
        WHERE c.token_hash = $1
           OR c.id IN (SELECT connection_id FROM platform_mcp_oauth_tokens
                        WHERE token_hash = $1 AND kind = 'access')`,
      [hash],
    );
    const row = rows[0];
    if (!row) return { status: "unknown", connection: null };
    const connection: DiagnosedPlatformMcpConnection = {
      id: row.id,
      adminId: row.admin_id,
      adminName: row.admin_name,
      adminRole: row.admin_role,
      name: row.name,
      origin: row.origin,
      capabilities: (Array.isArray(row.capabilities) ? row.capabilities : []) as PlatformCapability[],
      businessIds: Array.isArray(row.business_ids)
        ? (row.business_ids as unknown[]).filter((x): x is string => typeof x === "string")
        : null,
      status: row.status === "revoked" ? "revoked" : "active",
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      adminActive: row.admin_active,
    };
    if (connection.status === "revoked") return { status: "revoked", connection };
    if (row.is_expired) return { status: "expired", connection };
    if (!row.admin_active) return { status: "admin_inactive", connection };
    return { status: "valid", connection };
  });
}

/** The caller-visible security gate: capability must be granted ON this
 * credential AND survivable on the admin's CURRENT role. A missing role-side
 * capability is the downgrade case issue #883 explicitly names. */
function platformMcpAllows(connection: PlatformMcpConnection, capability: PlatformCapability): boolean {
  return (
    connection.capabilities.includes(capability) && platformCan(connection.adminRole, capability)
  );
}

function scopeAllowsBusiness(connection: PlatformMcpConnection, businessId: string): boolean {
  return connection.businessIds === null || connection.businessIds.includes(businessId);
}

/**
 * Audit rows store `business_id` as a UUID; a malformed caller-supplied id (or
 * an invalid `businessId` argument refused before any tenant lookup) must not
 * make the audit INSERT itself fail and lose the refusal record.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function auditBusinessId(value: string | undefined): string | null {
  return value && UUID_PATTERN.test(value) ? value : null;
}

/**
 * The correlation id shared by the lifecycle audit row and the generic
 * `platform_mcp.call` row. A caller-supplied id wins; otherwise the
 * idempotency key makes the pair deterministic, so the two rows can always be
 * joined without relying on timestamps.
 */
function lifecycleRequestCorrelationId(
  connection: PlatformMcpConnection,
  arg: PlatformToolInput,
): string | undefined {
  const supplied = typeof arg.correlationId === "string" ? arg.correlationId.trim() : "";
  if (supplied) return supplied;
  const key = typeof arg.idempotencyKey === "string" ? arg.idempotencyKey.trim() : "";
  return key ? `mcp:${connection.id}:${key}` : undefined;
}

/* ------------------------------------------------------------------------- */
/* Tools                                                                     */
/* ------------------------------------------------------------------------- */

interface PlatformToolInput {
  businessId?: string;
  businessIds?: string[];
  flagKey?: string;
  enabled?: boolean;
  /** Business status is validated inside the calling tool (active|suspended
   * today) — widening the input type keeps support-ticket triage honest on
   * the same property name, like the console forms. */
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
  // Batch BK — the security/support surface (ticket + report + audit ids and
  // filters); support triage fields mirror the console's PATCH lanes.
  // Issue #1296 follow-up — `verify_backup_cloud_object` asks about one
  // artifact and how hard to look, so the input carries both.
  artifact?: string;
  verify?: string;
  ticketId?: string;
  reportId?: string;
  body?: string;
  attachment?: string;
  priority?: string;
  category?: string;
  assignedAdminId?: string | null;
  adminId?: string;
  actionFamily?: string;
  entity?: string;
  createdFrom?: string;
  createdTo?: string;
  q?: string;
  page?: number;
  pageSize?: number;
  // Issue #1430 — the Business Control Center's directory filters.
  /** "active" = has orders; "idle" = none. */
  activity?: string;
  /** One of `BUSINESS_SORT_VALUES`; see ../business-sort. */
  sort?: string;
  /** "asc" | "desc"; omitted = the sort key's natural default. */
  sortDir?: string;
  /** Narrows an owner-profile read to one membership of the named business. */
  membershipId?: string;
  // Batch BL — billing lanes.
  planKey?: string;
  name?: string;
  description?: string | null;
  monthlyPriceRial?: number | null;
  monthlyAiCreditRial?: number | null;
  sortOrder?: number;
  trialDays?: number;
  graceDays?: number;
  limits?: Record<string, unknown>;
  featureKey?: string;
  pricingModel?: "included" | "monthly" | "per_use" | "addon";
  priceRial?: number;
  freeUntil?: string | null;
  freeLimit?: number | null;
  expiresAt?: string | null;
  activeOnly?: boolean;
  isActive?: boolean;
  creditRial?: number;
  note?: string;
  amountRial?: number;
  invoiceId?: string;
  paymentId?: string;
  action?: string;
  atPeriodEnd?: boolean;
  autoRenew?: boolean;
  group?: "messaging" | "media" | "ai";
  values?: Record<string, unknown>;
  monthlyBudgetRial?: number | null;
  actionAtLimit?: string;
  thresholds?: number[];
  withLines?: boolean;
  id?: string;
  invoicePrefix?: string;
  defaultDueDays?: number;
  defaultGraceDays?: number;
  rounding?: "ceil" | "floor";
  minimumTopUpRial?: number;
  overagePolicy?: "charge" | "block";
  prorationPolicy?: "none" | "daily";
  defaultSpendAction?: string;
  invoiceFooter?: string;
  taxRateBps?: number;
  // Batch BM — tenant lifecycle inputs.
  businessName?: string;
  ownerName?: string;
  email?: string;
  subdomain?: string;
  ownerPhone?: string;
  industry?: string;
  plan?: string;
  confirmExistingOwner?: boolean;
  timezone?: string;
  confirmation?: string;
  // Issue #1431 — the archive-boundary tools. `expectedStatus` is the stale
  // screen guard; `idempotencyKey` makes a retry a replay rather than a second
  // mutation; `correlationId` joins the lifecycle audit row to the MCP call row.
  expectedStatus?: string;
  idempotencyKey?: string;
  correlationId?: string;
  confirm?: boolean;
  reason?: string;
  // Batch BN — generic record-shaped writes (knowledge builder, CMS sites).
  record?: Record<string, unknown>;
  categoryId?: string;
  query?: string;
  // Batch BN2 inputs.
  kind?: string;
  app?: string;
  write?: Record<string, unknown> | null;
  sessionId?: string;
  active?: boolean;
  // Tour Studio management (platform-owned Knowledge content; never tenant-bridged).
  tourId?: string;
  pageKey?: string;
  version?: number;
  expectedVersion?: number;
  toVersion?: number;
  // Issue #1429 — per-business usage/report reads. `reportQuery` is validated
  // strictly by the reporting contract (zod), never trusted from the wire.
  locationId?: string;
  dateFrom?: string;
  dateTo?: string;
  compare?: boolean;
  previousAsOfDate?: string;
  reportKey?: string;
  reportQuery?: unknown;
}

export interface PlatformMcpTool {
  name: string;
  description: string;
  capability: PlatformCapability;
  /** Whether callers need to name business(es); bridges plan into one
   * business at a time so per-target results can attribute failure. */
  bridged: boolean;
  /**
   * High-risk step-up marker (billing/credits, restore, access/identity,
   * secrets, mass mutation, tenant deletion, financial posting/reversal,
   * large exports): the caller must pass `confirm: true` echoing an explicit
   * preview acceptance, or the call returns a preview instead of acting.
   */
  stepUp?: boolean;
  inputSchema: {
    type: "object";
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

/**
 * Issue #1296 — the managed per-business backup service, read for the health
 * answer.
 *
 * Kept in this file rather than in `platform-backup-service.ts` because it is a
 * *different system*: #903's fleet service has its own destination, its own
 * custody and its own check. The one thing that must never happen is a caller
 * reading its `lastCheckOk` as "the whole-platform backup is off-site" — so the
 * shape says which system each field belongs to, and a failure to read it
 * degrades to `null` rather than failing the platform half.
 */
async function tenantBackupServiceHealthSafe(): Promise<Record<string, unknown> | null> {
  try {
    const { readTenantBackupService, serviceConfigView } = await import("../tenant-backup-storage");
    const view = serviceConfigView(await readTenantBackupService());
    return {
      system: "tenant_managed_backup",
      issue: "#903",
      configured: view.configured,
      managedCloud: view.managedCloud,
      hybridEnabled: view.hybridEnabled,
      bucketConfigured: Boolean(view.bucket),
      lastCheckedAt: view.lastCheckedAt,
      lastCheckOk: view.lastCheckOk,
      lastErrorCode: view.lastErrorCode,
      kekAvailable: view.kekAvailable,
      note: "Independent of the whole-platform disaster-recovery copy: same kind of storage, different system.",
    };
  } catch {
    return null;
  }
}

/** The console editor's accepted section keys — the article parser's registry. */
const KNOWN_SECTION_KEYS = new Set([
  ...KNOWLEDGE_SECTIONS.map((s) => s.key),
  ...KNOWLEDGE_PAGES.map((p) => p.key),
]);

/**
 * Issue #1429 — declared input schemas for the usage/report tools. Option
 * keys are taken from the same family→options map the strict parser enforces,
 * so the advertises schema and the accepted contract cannot drift.
 */
const REPORT_OPTION_SCHEMAS: Record<ReportOptionKey, Record<string, unknown>> = {
  dateFrom: {
    type: "string",
    description: "Inclusive start date as ISO YYYY-MM-DD (Gregorian wire; users read Shamsi).",
  },
  dateTo: {
    type: "string",
    description: `Inclusive end date as ISO YYYY-MM-DD. With dateFrom the inclusive span is at most ${REPORT_MAX_RANGE_DAYS} days.`,
  },
  locationId: {
    type: "string",
    description: "Optional branch UUID that must belong to the selected business.",
  },
  compare: {
    type: "boolean",
    description: "Include the previous comparable period (dated reports only).",
  },
  previousAsOfDate: {
    type: "string",
    description: "Comparison as-of date (ISO YYYY-MM-DD), earlier than dateTo.",
  },
  page: {
    type: "number",
    description: "1-based detail page for paginated standard reports (1–999999).",
  },
};

const REPORT_QUERY_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    `Strict custom report configuration (at most ${REPORT_QUERY_MAX_CHARS} characters): ` +
    "{ view, metric, dimension, aggregation, filters?, sort?, limit? }. Use list_business_reports " +
    "for the whitelisted view, metric, dimension and filter keys; raw SQL and unknown keys are refused.",
  properties: {
    view: { type: "string", description: "Whitelisted reporting view key." },
    metric: { type: "string", description: "Whitelisted metric key from the view." },
    dimension: { type: "string", description: "Whitelisted dimension key from the view." },
    aggregation: {
      type: "string",
      enum: ["sum", "avg", "count", "count_distinct"],
    },
    filters: {
      type: "object",
      properties: {
        dateFrom: { type: "string", description: "ISO YYYY-MM-DD." },
        dateTo: { type: "string", description: "ISO YYYY-MM-DD." },
        equals: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Whitelisted filter key → value.",
        },
      },
      additionalProperties: false,
    },
    sort: {
      type: "object",
      properties: {
        by: { type: "string", enum: ["dimension", "metric"] },
        dir: { type: "string", enum: ["asc", "desc"] },
      },
      required: ["by", "dir"],
      additionalProperties: false,
    },
    limit: { type: "number", description: "Rows to return, 1–1000; defaults to 1000." },
  },
  required: ["view", "metric", "dimension", "aggregation"],
  additionalProperties: false,
};

function reportToolInputSchema(
  optionKeys: readonly ReportOptionKey[],
  extra: Record<string, Record<string, unknown>> = {},
  required: string[] = ["businessId"],
) {
  return {
    type: "object" as const,
    properties: {
      businessId: {
        type: "string",
        description: "Exactly one explicitly selected business UUID (never a batch).",
      },
      ...Object.fromEntries(optionKeys.map((key) => [key, REPORT_OPTION_SCHEMAS[key]])),
      ...extra,
    },
    required,
    additionalProperties: false,
  };
}

const CURRENCY_NOTE =
  "Amounts in data are integer Rial exactly as the console API returns them; the response's " +
  "currency metadata states the business display unit and conversion rule, never a silent relabel.";

export const PLATFORM_MCP_TOOLS: PlatformMcpTool[] = [
  {
    name: "list_businesses",
    description:
      "Search the Business Control Center directory. Supports the console's own filters: free text " +
      "(name, slug, subdomain), status, plan, industry, created-from/to (ISO dates, inclusive), " +
      "activity (has orders / none), sort + direction, and bounded pagination. Results, totals and " +
      "status counts come from the same service the console uses.",
    capability: "businesses.read",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        search: {
          type: "string",
          description: "Name, slug or subdomain fragment (case-insensitive).",
        },
        status: {
          type: "string",
          enum: BUSINESS_DIRECTORY_FILTER_ENUMS.status,
          description: "Lifecycle status.",
        },
        plan: { type: "string", description: "Exact plan key, e.g. \"pro\"." },
        industry: {
          type: "string",
          enum: BUSINESS_DIRECTORY_FILTER_ENUMS.industry,
          description: "Business industry key.",
        },
        createdFrom: {
          type: "string",
          description: "Inclusive lower bound on creation date, YYYY-MM-DD (the console's wire date).",
        },
        createdTo: {
          type: "string",
          description: "Inclusive upper bound on creation date, YYYY-MM-DD.",
        },
        activity: {
          type: "string",
          enum: BUSINESS_DIRECTORY_FILTER_ENUMS.activity,
          description: "\"active\" = has at least one order; \"idle\" = none.",
        },
        sort: {
          type: "string",
          enum: BUSINESS_DIRECTORY_FILTER_ENUMS.sort,
          description:
            "Sort key. \"newest\"/\"oldest\" are the console's legacy created-date aliases; " +
            "otherwise the key's natural direction applies unless sortDir is set.",
        },
        sortDir: {
          type: "string",
          enum: BUSINESS_DIRECTORY_FILTER_ENUMS.sortDir,
          description: "asc or desc.",
        },
        page: {
          type: "number",
          description: `1-based page, 1–${BUSINESS_DIRECTORY_MAX_PAGE}. Default 1.`,
        },
        pageSize: {
          type: "number",
          description: `Rows per page, 1–${BUSINESS_DIRECTORY_MAX_PAGE_SIZE}. Default 20.`,
        },
        limit: {
          type: "number",
          description:
            "Deprecated alias for pageSize. Do not combine with page/pageSize.",
        },
        offset: {
          type: "number",
          description:
            "Deprecated row offset; translated to a page. Do not combine with page/pageSize.",
        },
      },
    },
  },
  {
    name: "get_business_identity",
    description: "Load one business's identity block (name, phone, industry, status, plan).",
    capability: "businesses.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "get_business_owner_profile",
    description:
      "Read the owner/manager profile of ONE explicitly selected business: name, email, membership " +
      "status, branch access, safe MFA state (method, OTP phone, confirmation and unused recovery-code " +
      "count — never a secret) and cross-business reach. Same DTO and businesses.read gate as the " +
      "console. Read-only: profile edits, membership/MFA changes and role grants do not exist here.",
    capability: "businesses.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string", description: "Exactly one business to read." },
        membershipId: {
          type: "string",
          description: "Optional membership id to read one profile instead of all owner/managers.",
        },
      },
      required: ["businessId"],
    },
  },
  // ── Issue #1429 — per-business usage and the console report families ──────
  {
    name: "get_business_usage",
    description:
      "Read ONE explicitly selected business's usage snapshot — orders, open orders, active members, " +
      "branches, menu size, ledger depth (journal entries) and last activity — via the same " +
      "tenant-scoped businessUsage service as the console's usage endpoint. Requires " +
      "business.reports.read; read-only. lastActivity is an ISO-8601 instant on the wire (a timestamp, " +
      "not a money amount). Missing business is reported as found:false rather than fabricated zeros.",
    capability: "business.reports.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: {
          type: "string",
          description: "Exactly one explicitly selected business UUID (never a batch).",
        },
      },
      required: ["businessId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_business_reports",
    description:
      "Discover ONE explicitly selected business's reporting catalog: currency display preference, " +
      "enabled apps, branches, the standard report keys available to its industry (label, group, " +
      "shape, money/date flags) and the whitelisted custom-query views, dimensions, metrics and " +
      "filters. Call this before run_business_report or run_business_report_query. Requires " +
      "business.reports.read; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.catalog),
  },
  {
    name: "get_business_report_day",
    description:
      "Read the business day (trading date) for ONE explicitly selected business, optionally for one " +
      "of its branches, through the same tenant-scoped day service the console uses (honours the " +
      "branch's business-day start and manual closure). Requires business.reports.read; read-only. " +
      "The date is an internal Gregorian wire date; users read Shamsi.",
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.day),
  },
  {
    name: "get_business_report_overview",
    description:
      "Read the console's business overview report for ONE explicitly selected business: sales, " +
      "accounting (profit & loss) and activity panels, optionally narrowed by date range, branch and " +
      "previous-period comparison. Same reporting service/contract as the console route. Requires " +
      "business.reports.read; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.overview),
  },
  {
    name: "run_business_report",
    description:
      "Run ONE standard report for ONE explicitly selected business using a reportKey from " +
      "list_business_reports (the same catalog the console's standard-report route serves). " +
      "Supports optional date range (inclusive span at most " + REPORT_MAX_RANGE_DAYS + " days), branch, " +
      "previous-period comparison and detail page. Requires business.reports.read; read-only. " +
      CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(
      REPORT_OPTION_KEYS,
      { reportKey: { type: "string", description: "Report key from list_business_reports." } },
      ["businessId", "reportKey"],
    ),
  },
  {
    name: "run_business_report_query",
    description:
      "Run ONE validated custom report configuration for ONE explicitly selected business against " +
      "its whitelisted reporting views (never raw SQL). Pass reportQuery exactly as described by the " +
      "schema: view, metric, dimension, aggregation from sum/avg/count/count_distinct, optional " +
      "filters/sort and limit 1–1000; unknown keys, non-whitelisted view/metric/dimension/filter names " +
      "and date ranges wider than " + REPORT_MAX_RANGE_DAYS + " days are refused. Requires " +
      "business.reports.read; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(
      REPORT_OPTION_KEYS,
      { reportQuery: REPORT_QUERY_SCHEMA },
      ["businessId", "reportQuery"],
    ),
  },
  {
    name: "get_business_report_branches",
    description:
      "Read the branches report for ONE explicitly selected business: consolidated and per-branch " +
      "overview metrics with optional date range, branch, previous-period comparison and detail page. " +
      "Same reporting service/contract as the console route. Requires business.reports.read; " +
      "read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.branches),
  },
  {
    name: "get_business_report_crm",
    description:
      "Read the CRM report overview for ONE explicitly selected business (its authoritative rolling " +
      "business-day window; arbitrary date/branch filters are not accepted). Requires " +
      "business.reports.read and the CRM app enabled for the business; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.crm),
  },
  {
    name: "get_business_report_growth",
    description:
      "Read the Growth & Marketing report overview for ONE explicitly selected business from " +
      "growthOverview — loyalty, campaigns/gift cards and commission bridge — with optional branch " +
      "filter; redeemable gift-card codes are redacted as bearer secrets. Requires " +
      "business.reports.read and the Growth app enabled; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.growth),
  },
  {
    name: "get_business_report_websites",
    description:
      "Read the WordPress/WooCommerce manager overview report for ONE explicitly selected business " +
      "(same wpOverviewStats panel the console's websites report uses; credentials are never " +
      "returned). Requires business.reports.read and the Website app enabled; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.websites),
  },
  {
    name: "get_business_report_cms",
    description:
      "Read the Eshobe CMS report for ONE explicitly selected business: website-manager state plus " +
      "the explicit site/pages/posts/products/orders allowlist (never raw CMS attributes, order " +
      "PII or secrets). Requires business.reports.read and the Website app enabled; read-only. " +
      CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.cms),
  },
  {
    name: "get_business_report_health",
    description:
      "Read the operations health report for ONE explicitly selected business: sync health, backup " +
      "health and desktop device compliance (the same panels and redaction as the console's health " +
      "report). Requires business.reports.read; read-only. " + CURRENCY_NOTE,
    capability: "business.reports.read",
    bridged: true,
    inputSchema: reportToolInputSchema(REPORT_FAMILY_OPTION_KEYS.health),
  },
  {
    name: "list_feature_flags",
    description: "The deployment-wide feature-flag catalogue (global defaults).",
    capability: "features.write",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_business_features",
    description: "Override state for one business's feature flags.",
    capability: "business.reports.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "set_business_feature",
    description:
      "Enable or disable a feature flag for one business. Partners console's own setter: audited, validated, immediate.",
    capability: "features.write",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        flagKey: { type: "string" },
        enabled: { type: "boolean" },
      },
      required: ["businessId", "flagKey", "enabled"],
    },
  },
  {
    name: "list_audit_log",
    description:
      "Query the platform audit log — filter by business, admin, action family (e.g. 'business' matches 'business.provision'), entity, free text or date range.",
    capability: "audit.read",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string", description: "Filter to one tenant's rows." },
        adminId: { type: "string", description: "Filter to one platform admin." },
        actionFamily: {
          type: "string",
          description:
            "Prefix match, e.g. 'platform_mcp'. The console's families expand to several prefixes " +
            "('backup' covers platform_backup, tenant_backup and backup; 'cms' covers platform_cms).",
        },
        entity: { type: "string" },
        search: { type: "string" },
        createdFrom: { type: "string" },
        createdTo: { type: "string" },
        page: { type: "number" },
        pageSize: { type: "number" },
      },
    },
  },
  {
    name: "list_bug_reports",
    description: "Search tenant bug reports by status or free text.",
    capability: "audit.read",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        q: { type: "string" },
        businessId: { type: "string" },
        page: { type: "number" },
        pageSize: { type: "number" },
      },
    },
  },
  {
    name: "get_bug_report",
    description: "Load one bug report in full.",
    capability: "audit.read",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { reportId: { type: "string" } },
      required: ["reportId"],
    },
  },
  {
    name: "list_support_tickets",
    description: "Search the platform support desk by status, priority, category, assignee, business or text.",
    capability: "support.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        priority: { type: "string" },
        category: { type: "string" },
        assignedAdminId: { type: "string" },
        businessId: { type: "string" },
        q: { type: "string" },
        page: { type: "number" },
        pageSize: { type: "number" },
      },
    },
  },
  {
    name: "get_support_ticket",
    description: "Load one support ticket with its message thread.",
    capability: "support.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { ticketId: { type: "string" } },
      required: ["ticketId"],
    },
  },
  {
    name: "reply_support_ticket",
    description: "Answer a support ticket as the credential's own admin. The console's reply rules apply: the reply moves the ticket to the admin-replied state.",
    capability: "support.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        body: { type: "string", description: "Reply text, 1–4000 chars." },
      },
      required: ["ticketId", "body"],
    },
  },
  {
    name: "triage_support_ticket",
    description: "Change a ticket's status / priority / category / assignee — same write the console PATCH lane runs.",
    capability: "support.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        status: { type: "string" },
        priority: { type: "string" },
        category: { type: "string" },
        assignedAdminId: { type: "string", description: "null unassigns." },
      },
      required: ["ticketId"],
    },
  },
  // ── Batch BL — Billing Control Center (billing.view / plans/manage lanes) ─
  {
    name: "list_billing_plans",
    description: "The platform's billing plans (optionally only active ones).",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { activeOnly: { type: "boolean" } },
    },
  },
  {
    name: "list_plan_features",
    description: "Feature lines of one billing plan — or the whole per-use catalogue when planKey is omitted.",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { planKey: { type: "string" } },
    },
  },
  {
    name: "list_entitlements",
    description: "The per-business feature grants (entitlements).",
    capability: "billing.view",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "list_billing_invoices",
    description: "Platform invoices, filterable by status and business, paged like the console.",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        businessId: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
        withLines: { type: "boolean" },
      },
    },
  },
  {
    name: "list_billing_payments",
    description: "Platform payments, filterable by status and business.",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "verified", "failed", "cancelled"] },
        businessId: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
  },
  {
    name: "list_billing_subscriptions",
    description: "Business subscriptions, filterable by status and business.",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        businessId: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "list_spend_policies",
    description: "All spend policies — or one business's policy plus live evaluated spend.",
    capability: "billing.view",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
    },
  },
  {
    name: "get_commercial_settings",
    description: "The commercial configuration every invoice/quote is computed from (billing.manage, like the console read).",
    capability: "billing.manage",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_billing_plan",
    description:
      "Create or edit a billing plan. A new plan must ship every limit as an explicit limited/unlimited choice, same as the console form. Step-up: price policy.",
    capability: "plans.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        planKey: { type: "string", description: "Present = edit that plan." },
        name: { type: "string" },
        description: { type: "string" },
        monthlyPriceRial: { type: "number" },
        monthlyAiCreditRial: { type: "number" },
        status: { type: "string", enum: ["draft", "active", "retired"] },
        sortOrder: { type: "number" },
        trialDays: { type: "number" },
        graceDays: { type: "number" },
        limits: { type: "object", description: "limitKey → { unlimited: true } | { value: number }" },
      },
      required: ["name"],
    },
  },
  {
    name: "set_plan_status",
    description: "Activate or retire a billing plan — flips what the store can sell.",
    capability: "plans.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        planKey: { type: "string" },
        action: { type: "string", enum: ["activate", "retire"] },
      },
      required: ["planKey", "action"],
    },
  },
  {
    name: "delete_draft_plan",
    description: "Delete a DRAFT plan (active/retired plans cannot be deleted).",
    capability: "plans.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { planKey: { type: "string" } },
      required: ["planKey"],
    },
  },
  {
    name: "save_plan_feature",
    description: "Set one feature line on a plan (included/monthly/per_use/addon with its price). Step-up: price policy.",
    capability: "plans.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        planKey: { type: "string" },
        featureKey: { type: "string" },
        pricingModel: { type: "string", enum: ["included", "monthly", "per_use", "addon"] },
        priceRial: { type: "number" },
        freeUntil: { type: "string" },
        freeLimit: { type: "number" },
        sortOrder: { type: "number" },
      },
      required: ["planKey", "featureKey", "pricingModel", "priceRial"],
    },
  },
  {
    name: "delete_plan_feature",
    description: "Remove a feature line from a plan.",
    capability: "plans.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { planKey: { type: "string" }, featureKey: { type: "string" } },
      required: ["planKey", "featureKey"],
    },
  },
  {
    name: "save_credit_package",
    description: "Create or edit a wallet credit package. Step-up: price policy.",
    capability: "billing.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Present = edit that package." },
        name: { type: "string" },
        priceRial: { type: "number" },
        creditRial: { type: "number" },
        isActive: { type: "boolean" },
        sortOrder: { type: "number" },
      },
      required: ["name", "priceRial", "creditRial", "isActive", "sortOrder"],
    },
  },
  {
    name: "grant_entitlement",
    description: "Grant one business a feature entitlement. Step-up: grants a concession.",
    capability: "billing.manage",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        featureKey: { type: "string" },
        expiresAt: { type: "string" },
        freeUntil: { type: "string" },
        freeLimit: { type: "number" },
      },
      required: ["businessId", "featureKey"],
    },
  },
  {
    name: "revoke_entitlement",
    description: "Revoke one business's feature entitlement. Step-up.",
    capability: "billing.manage",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        featureKey: { type: "string" },
      },
      required: ["businessId", "featureKey"],
    },
  },
  {
    name: "run_subscription_action",
    description: "change_plan / cancel / reactivate / set_auto_renew for a business's subscription — the console lane, audited. Step-up.",
    capability: "billing.manage",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        action: { type: "string", enum: ["change_plan", "cancel", "reactivate", "set_auto_renew"] },
        planKey: { type: "string" },
        atPeriodEnd: { type: "boolean" },
        autoRenew: { type: "boolean" },
      },
      required: ["businessId", "action"],
    },
  },
  {
    name: "review_manual_payment",
    description: "Approve or reject a bank-transfer manual payment — posts the settlement or the rejection. Step-up.",
    capability: "payments.review",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        paymentId: { type: "string" },
        action: { type: "string", enum: ["approve", "reject"] },
      },
      required: ["paymentId", "action"],
    },
  },
  {
    name: "adjust_business_wallet",
    description: "Grant (positive) or deduct (negative) wallet credit for one business — a money posting, audited with the wallet's before/after. Step-up.",
    capability: "adjustments.manage",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        amountRial: { type: "number", description: "Non-zero; grants when positive, deducts when negative." },
        note: { type: "string" },
      },
      required: ["businessId", "amountRial"],
    },
  },
  {
    name: "act_billing_invoice",
    description: "Void an invoice or apply a payment to it. Step-up.",
    capability: "billing.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        invoiceId: { type: "string" },
        action: { type: "string", enum: ["void", "apply_payment"] },
        amountRial: { type: "number", description: "Required for apply_payment." },
      },
      required: ["invoiceId", "action"],
    },
  },
  {
    name: "save_spend_policy",
    description: "Set a business's monthly spend budget and what happens at the limit. Step-up.",
    capability: "billing.manage",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        monthlyBudgetRial: { type: "number" },
        actionAtLimit: { type: "string", enum: ["continue", "warn_only", "block_noncritical", "throttle_noncritical"] },
        thresholds: { type: "array" },
      },
      required: ["businessId", "actionAtLimit"],
    },
  },
  {
    name: "save_commercial_settings",
    description:
      "Edit the commercial configuration (invoice prefix, due/grace days, overage + proration policy, top-up floor, tax bps…). Step-up: platform-wide price policy.",
    capability: "billing.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        invoicePrefix: { type: "string" },
        defaultDueDays: { type: "number" },
        defaultGraceDays: { type: "number" },
        rounding: { type: "string", enum: ["ceil", "floor"] },
        minimumTopUpRial: { type: "number" },
        overagePolicy: { type: "string", enum: ["charge", "block"] },
        prorationPolicy: { type: "string", enum: ["none", "daily"] },
        defaultSpendAction: { type: "string" },
        invoiceFooter: { type: "string" },
        taxRateBps: { type: "number" },
      },
    },
  },
  {
    name: "save_billing_rates",
    description:
      "Edit one rate group: messaging (SMS/email), media (storage/enhance tariff) or ai (costing rates). Step-up: platform-wide price policy.",
    capability: "billing.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        group: { type: "string", enum: ["messaging", "media", "ai"] },
        values: { type: "object", description: "The rate fields of that group (partial merge, like the console form)." },
      },
      required: ["group"],
    },
  },
  // ── Batch BM — tenant lifecycle ───────────────────────────────────────────
  {
    name: "provision_business",
    description:
      "Provision a new tenant (business + owner + chart of accounts + AI key attempt). Same input as the console form: subdomain is required in English, owner activation is on. Step-up: mints a business.",
    capability: "business.provision",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessName: { type: "string" },
        ownerName: { type: "string" },
        email: { type: "string" },
        subdomain: { type: "string", description: "DNS label on the root domain, typed by hand like the console." },
        ownerPhone: { type: "string" },
        industry: { type: "string" },
        plan: { type: "string" },
        confirmExistingOwner: { type: "boolean", description: "Proceed when the owner email is already a user." },
      },
      required: ["businessName", "ownerName", "email", "subdomain"],
    },
  },
  {
    name: "update_business",
    description: "Edit a business's identity fields (name / timezone). No-key edits answer as unchanged, like the console.",
    capability: "business.edit",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        name: { type: "string" },
        timezone: { type: "string" },
      },
      required: ["businessId"],
    },
  },
  {
    name: "rename_business_subdomain",
    description: "Rename a business's public subdomain — the alias changes and live sessions are invalidated, like the console's rename lane.",
    capability: "business.edit",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        subdomain: { type: "string" },
      },
      required: ["businessId", "subdomain"],
    },
  },
  {
    name: "reset_business",
    description:
      "Wipe a business's operational data back to a clean shell. Requires confirmation = the same typed phrase the console shows for this business. Step-up.",
    capability: "business.reset",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        confirmation: { type: "string", description: "Typed phrase — reset-<slug>." },
      },
      required: ["businessId", "confirmation"],
    },
  },
  {
    name: "hard_delete_business",
    description:
      "PERMANENTLY delete a business and every row under it. Requires confirmation = the same typed phrase the console shows for this business. Owner-only; step-up.",
    capability: "business.delete",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        confirmation: { type: "string", description: "Typed phrase — delete-<slug>." },
      },
      required: ["businessId", "confirmation"],
    },
  },
  {
    name: "list_provision_devices",
    description:
      "Read-only device inventory for one business, with the four different things the console's device page shows kept apart: `installations` (site devices the cloud pushes to), `codes` (pairing codes, including their validity state), `locations` (pairing locations) and `localInstallations` (self-hosted/offline installs: status, masked installation id, app/schema version, last seen/validated, lease and credential-rotation-pending flag). Never returns a secret or a reusable credential: the key-maker POST lanes that mint pairing links, enrollment codes and local-installation credentials stay console-only.",
    capability: "business.provision",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "get_business_backup_diagnostics",
    description:
      "Read-only managed-backup diagnosis for one business (issue #903's diagnoseBusinessBackup): destination/custody availability, artifact counts by state (pending_upload, uploading, verifying, ready, failed, expired, superseded), open/verified standing, last drill result, RPO objective and standing, and the operator action codes the console raises. States are reported as they are — missing, stale, pending, failed, verified, unavailable — never smoothed into 'ok'. It cannot run, verify, upload, delete, restore or change retention, and it returns no object keys, URLs, provider credentials or artifact bytes.",
    capability: "tenant_backup.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "get_business_service_status",
    description:
      "Read-only service activation and retention visibility for one business: the tenant's service list with live state, setup-paid flag, retention deadline and purge state; the running intervals with settled and upcoming hourly charges; and the audited per-business retention overrides in force. It cannot quote, enable, disable, re-enable, hold, settle, charge, purge or start a consent flow — those are the console's money-and-consent lanes.",
    capability: "business.reports.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "list_service_catalogue",
    description:
      "Read-only platform service catalogue: every service identity (app, workspace capability, published agent) with its current published tariff, setup fee, retention policy and eligibility, plus every price version for history. Same composition the console's `GET /platform/services` uses; it cannot publish a tariff, change retention or start a consent flow — those audited writes (billing.manage / retention.manage) stay console-side.",
    capability: "billing.view",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  // ── Batch BN — knowledge, CMS fleet reads, backup, system dials ──────────
  {
    name: "list_kb_articles",
    description: "List/search the platform knowledge base (builder view: drafts included).",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        status: { type: "string", enum: ["draft", "published"] },
        categoryId: { type: "string" },
      },
    },
  },
  {
    name: "save_kb_category",
    description: "Create a knowledge category (record.input) or update fields on an existing one (record.id + record.input).",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, record: { type: "object" } }, required: ["record"] },
  },
  {
    name: "delete_kb_category",
    description: "Delete a knowledge category. Fails category_has_children / category_has_articles while it holds content, exactly like the console.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "save_kb_tag",
    description: "Create a knowledge tag (record.input) or rename one (record.id + record.input).",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, record: { type: "object" } }, required: ["record"] },
  },
  {
    name: "delete_kb_tag",
    description: "Delete a knowledge tag.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "save_kb_article",
    description:
      "Create a knowledge article (record.input: slug, title, bodyMd, status draft|published, …) or update an existing one (record.id + record.input). Publishing rules are the console's.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, record: { type: "object" } }, required: ["record"] },
  },
  {
    name: "delete_kb_article",
    description: "Hard-delete a knowledge article (the console DELETE lane — same guard).",
    capability: "knowledge.manage",
    bridged: false,
    stepUp: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "get_guided_tour_authoring_options",
    description: "Return canonical pages, spotlight anchors, reusable templates, industries and permissions accepted by Tour Studio authoring validation.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_guided_tours",
    description: "List platform Tour Studio entries, including drafts and archived tours. Optional pageKey and status filters.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        pageKey: { type: "string", description: "Canonical page key, for example page:/crm/audit." },
        status: { type: "string", enum: ["draft", "published", "archived"] },
      },
    },
  },
  {
    name: "get_guided_tour",
    description: "Load one Tour Studio record and its immutable revision history by row UUID.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { tourId: { type: "string" } }, required: ["tourId"] },
  },
  {
    name: "save_guided_tour",
    description: "Create or save a Tour Studio draft. record contains tourKey, pageKey, title, description, eligibility and steps; pass expectedVersion to prevent overwriting a newer edit.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "object", description: "Tour content: tourKey, pageKey, title, description, eligibility, steps." },
        expectedVersion: { type: "number", description: "Current saved version for optimistic concurrency; omit only when creating." },
      },
      required: ["record"],
    },
  },
  {
    name: "publish_guided_tour",
    description: "Publish the current saved version of a guided tour to eligible members. Requires the version just reviewed.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { tourId: { type: "string" }, version: { type: "number" } },
      required: ["tourId", "version"],
    },
  },
  {
    name: "rollback_guided_tour",
    description: "Restore a prior valid Tour Studio revision as a newly published revision.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { tourId: { type: "string" }, toVersion: { type: "number" } },
      required: ["tourId", "toVersion"],
    },
  },
  {
    name: "archive_guided_tour",
    description: "Archive a guided tour so it is no longer offered to members while preserving its history.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { tourId: { type: "string" } }, required: ["tourId"] },
  },
  {
    name: "delete_draft_guided_tour",
    description: "Permanently delete a never-published draft. Published or archived tours are preserved and must be archived instead.",
    capability: "knowledge.manage",
    bridged: false,
    inputSchema: { type: "object", properties: { tourId: { type: "string" } }, required: ["tourId"] },
  },
  {
    name: "list_cms_sites",
    description: "List websites mirrored from the CMS fleet (the mirror is the console's single source).",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_cms_sync_runs",
    description: "Recent CMS push/pull/event-shipping sync runs.",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "get_cms_infrastructure",
    description: "CMS routing table — the infrastructure lanes behind the websites. Reports an error when no CMS client is configured, like the console.",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_cms_theme_packages",
    description: "Theme packages hosted by the CMS service.",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_cms_deploy_targets",
    description: "Deployment targets configured on the CMS service.",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_cms_site",
    description:
      "Provision a website on the CMS service ({record: {domain, name, type?}}). The API key minted for the site is returned ONCE — treat it as a credential. Step-up.",
    capability: "cms.manage",
    bridged: false,
    stepUp: true,
    inputSchema: { type: "object", properties: { record: { type: "object" } }, required: ["record"] },
  },
  {
    name: "list_backup_runs",
    description: "Recent platform backup runs with their partial/limit flags, like the console table.",
    capability: "backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "get_backup_health",
    description:
      "Whole-platform disaster-recovery health, with the two halves kept apart (issue #1296): local captures on this server, and whether the NEWEST capture has a confirmed copy in the bucket. An older successful upload is reported as historical, not as current protection. The managed per-business backup service is NOT part of this answer — see get_tenant_backup_service_health.",
    capability: "backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_tenant_backup_service_health",
    description:
      "The separately-managed tenant backup service (issue #903): destination configured, key custody available, last check and its provider-neutral code. Never mixed with the whole-platform cloud status.",
    capability: "tenant_backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "run_backup_now",
    description: "Run a platform backup immediately and wait for the result. Runs only when the backup engine is idle, like the console. Step-up.",
    capability: "backup.run",
    bridged: false,
    stepUp: true,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "verify_backup_cloud_object",
    description:
      "Prove the off-site copy actually exists and matches, without uploading anything (issue #1296). Defaults to the newest capture and a HEAD (existence + exact size); pass verify:'sha256' to download the object and compare its digest. Read-only: it never starts an upload and never touches the provider's key or URL in its answer — the console's «تأیید دوباره با هش» is this same call. The retry/upload path stays console-only on purpose: an upload spends real egress and is an operator decision.",
    capability: "backup.verify",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: {
        artifact: {
          type: "string",
          description:
            "Artifact file name to verify, e.g. pos-backup-20261107-060247-7e2e5bb6.dump.enc. Omit for the newest capture.",
        },
        verify: {
          type: "string",
          enum: ["size", "sha256"],
          description:
            "size (default): one HEAD — existence and exact byte count. sha256: also download the object and compare its digest with the local artifact (a full round trip of its bytes).",
        },
      },
    },
  },
  {
    name: "get_backup_config",
    description:
      "Read the whole-system backup settings (schedule, retention, directory/cloud destination flags, warnings) under backup.read, exactly like the console's masked GET: the passphrase and S3 secret are never returned (hasPassphrase / hasSecretAccessKey say whether one is stored). Writes embed those secrets and need backup.configure with recent auth, so they stay console-side.",
    capability: "backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_backup_status",
    description:
      "Read-only backup page round-trip under backup.read: health line, run history, local and cloud artifacts, recent restore runs and this install's schema snapshot. Nothing in the payload is secret; it cannot run, upload, restore or change retention.",
    capability: "backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_tenant_backup_service_config",
    description:
      "Read the managed tenant-backup service settings view under tenant_backup.read: destination flags, region/bucket/prefix, access-key hint, default cadence/retention limits and alert thresholds. Never returns a sealed secret key (hasSecretKey reports presence). Changing the service (tenant_backup.policy) stays console-side.",
    capability: "tenant_backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_tenant_backup_plan_policies",
    description:
      "Read the per-plan backup policy view under tenant_backup.read: the fleet policy, each billing plan's tightened policy (or null when it inherits everything) and the policy rows. A read of the same service the console shows; writing or clearing a plan policy is tenant_backup.policy and stays console-side.",
    capability: "tenant_backup.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_system_status",
    description: "Platform status: migrations, worker activity, counters — the System view.",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_observability_health",
    description: "Health probe of the OpenSearch collector (observability disabled reports as such, like the console).",
    capability: "system.read",
    bridged: false,
    inputSchema: { type: "object", properties: {} },
  },
  // ── Batch BN2 — the exception rows' remaining lanes ─────────────────────
  {
    name: "list_cloud_exceptions",
    description: "Standalone-installation support/bug-report inbox (payload is never logged by the route either). Optional kind filter.",
    capability: "support.manage",
    bridged: false,
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number" }, kind: { type: "string" } },
    },
  },
  {
    name: "list_business_app_availability",
    description: "Which apps are enabled/hidden for one business, with rollout metadata.",
    capability: "business.reports.read",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: { businessId: { type: "string" } },
      required: ["businessId"],
    },
  },
  {
    name: "set_business_app_availability",
    description:
      "Enable/hide an app for one business ({app, write: {available, hidden?…}} — write: null clears the override). Same guard as the console: unknown app keys fail.",
    capability: "features.write",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        app: { type: "string" },
        write: { type: "object", description: "Availability write; pass null to clear the override." },
      },
      required: ["businessId", "app", "write"],
    },
  },
  {
    name: "set_platform_admin_active",
    description:
      "Activate/deactivate a platform admin by id (admins.manage; same guards as the console PATCH — your own account cannot be deactivated by yourself, role fields untouched).",
    capability: "admins.manage",
    bridged: false,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        adminId: { type: "string" },
        active: { type: "boolean" },
      },
      required: ["adminId", "active"],
    },
  },
  {
    name: "set_business_status",
    description:
      "Suspend or reactivate a business (active <-> suspended only). Uses the console lifecycle service; audited. An archived business cannot be reactivated here — use restore_archived_business, which needs business.archive.",
    capability: "business.suspend",
    bridged: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string" },
        status: { type: "string", enum: ["suspended", "active"] },
      },
      required: ["businessId", "status"],
    },
  },
  {
    name: "archive_business",
    description:
      "Archive ONE business through the console lifecycle policy (active or suspended -> archived). Owner-only business.archive, step-up. Call without confirm:true for a no-write preview; to act, pass confirm:true with the exact typed phrase 'ARCHIVE <slug>', expectedStatus = the status you last saw, and a stable idempotencyKey (a retry replays the original outcome). Batch businessIds are rejected. Audited with actor, connection, before/after state and correlation id. Reversible only through restore_archived_business.",
    capability: "business.archive",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string", description: "Explicit target business id — exactly one." },
        expectedStatus: {
          type: "string",
          enum: ["active", "suspended"],
          description: "The status the caller last observed; a mismatch is rejected as stale.",
        },
        confirmation: {
          type: "string",
          description: "Required to act: the exact phrase 'ARCHIVE <slug>'.",
        },
        idempotencyKey: {
          type: "string",
          description: "Stable retry key; the same actor/key/business/target returns the original outcome.",
        },
        correlationId: {
          type: "string",
          description: "Optional audit correlation id; derived from the idempotency key when omitted.",
        },
        confirm: {
          type: "boolean",
          description: "Must be true to act. False/omitted returns a preview and makes no change.",
        },
        reason: { type: "string", description: "Optional operator reason recorded on the audit row." },
      },
      required: ["businessId", "expectedStatus", "idempotencyKey"],
    },
  },
  {
    name: "restore_archived_business",
    description:
      "Restore ONE archived business to active through the console lifecycle policy. Owner-only business.archive, step-up. Call without confirm:true for a no-write preview; to act, pass confirm:true with the exact typed phrase 'RESTORE <slug>', expectedStatus = 'archived', and a stable idempotencyKey. Batch businessIds are rejected. Audited with actor, connection, before/after state and correlation id. This is the only authorized way back out of archived state.",
    capability: "business.archive",
    bridged: true,
    stepUp: true,
    inputSchema: {
      type: "object",
      properties: {
        businessId: { type: "string", description: "Explicit target business id — exactly one." },
        expectedStatus: {
          type: "string",
          enum: ["archived"],
          description: "Must be 'archived' — the status the caller last observed.",
        },
        confirmation: {
          type: "string",
          description: "Required to act: the exact phrase 'RESTORE <slug>'.",
        },
        idempotencyKey: {
          type: "string",
          description: "Stable retry key; the same actor/key/business/target returns the original outcome.",
        },
        correlationId: {
          type: "string",
          description: "Optional audit correlation id; derived from the idempotency key when omitted.",
        },
        confirm: {
          type: "boolean",
          description: "Must be true to act. False/omitted returns a preview and makes no change.",
        },
        reason: { type: "string", description: "Optional operator reason recorded on the audit row." },
      },
      required: ["businessId", "expectedStatus", "idempotencyKey"],
    },
  },
];

/** Catalogue bargaining: clients see exactly the tools their credential can run. */
export function platformMcpToolCatalogue(connection: PlatformMcpConnection): PlatformMcpTool[] {
  return PLATFORM_MCP_TOOLS.filter((tool) => platformMcpAllows(connection, tool.capability));
}

export async function callPlatformMcpTool(
  connection: PlatformMcpConnection,
  name: string,
  arg: PlatformToolInput,
): Promise<{ text: string; data: unknown }> {
  const tool = PLATFORM_MCP_TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `Unknown platform tool '${name}'.`, data: null };
  if (!platformMcpAllows(connection, tool.capability)) {
    // Audited even on denial: an automated probe of boundaries must leave the
    // trace a probe deserves.
    await platformAuditSafe(connection, null, tool.name, "denied_capability", null);
    return { text: "denied: this credential lacks the capability for that tool.", data: null };
  }

  const targets: string[] = [];
  if (tool.bridged) {
    // Bridging always names targets explicitly — a FAIL-CLOSED rule. Passing
    // no businessId never widens to "all"; it errors.
    const requested = [
      ...(arg.businessId ? [arg.businessId] : []),
      ...(Array.isArray(arg.businessIds) ? arg.businessIds : []),
    ];
    if (requested.length === 0) {
      return { text: "This tool bridges into tenants: businessId (or businessIds) is required.", data: null };
    }
    for (const id of requested) {
      if (!scopeAllowsBusiness(connection, id)) {
        await platformAuditSafe(connection, auditBusinessId(id), tool.name, "denied_scope", { businessIds: requested });
        return { text: `denied: business ${id} is outside this credential's bridge list.`, data: null };
      }
      targets.push(id);
    }
  }

  const results: Record<string, unknown> = {};
  const started = Date.now();
  const correlationId = lifecycleRequestCorrelationId(connection, arg);
  const requestAudit = {
    correlationId,
    idempotencyKey:
      typeof arg.idempotencyKey === "string" ? arg.idempotencyKey : undefined,
  };
  try {
    const data = await executePlatformTool(tool, arg, targets, results, connection);
    // A step-up preview is deliberately not "ok": it performed no mutation.
    // A structured refusal ({ok:false}) is a failed call, not a success.
    const record =
      data && typeof data === "object" ? (data as Record<string, unknown>) : null;
    const outcome =
      record?.preview === true ? "preview" : record?.ok === false ? "failed" : "ok";
    await platformAuditSafe(connection, auditBusinessId(targets[0]), tool.name, outcome, {
      targets: targets.length > 0 ? targets : undefined,
      elapsedMs: Date.now() - started,
      ...requestAudit,
      errorCode: typeof record?.error === "string" ? record.error : undefined,
    });
    return { text: JSON.stringify(data, null, 2), data };
  } catch (err) {
    if (err instanceof PlatformMcpInputError) {
      // Issue #1430 — an invalid filter is refused in the caller's language.
      // It must never fall through to a 500 that reads as "the directory is
      // broken", and the audit row records the refusal like any other denial.
      await platformAuditSafe(connection, auditBusinessId(targets[0]), tool.name, "invalid_arguments", {
        message: err.message,
        targets: targets.length > 0 ? targets : undefined,
      });
      return {
        text: `invalid arguments: ${err.message}`,
        data: { error: "invalid_arguments", message: err.message },
      };
    }
    await platformAuditSafe(connection, auditBusinessId(targets[0]), tool.name, "failed", {
      message: err instanceof Error ? err.message : String(err),
      targets,
      ...requestAudit,
    });
    throw err;
  }
}

function requireTourId(value: string | undefined): string {
  if (!value?.trim()) throw new Error("tourId is required");
  return value;
}

function requirePositiveVersion(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    throw new Error(`${field} must be a positive integer`);
  }
  return value;
}

/** Which `platformReportSection` family each family-suffixed MCP tool reads. */
const REPORT_TOOL_SECTION_FAMILY: Record<string, ReportSectionFamily> = {
  list_business_reports: "catalog",
  get_business_report_day: "day",
  get_business_report_overview: "overview",
  get_business_report_branches: "branches",
  get_business_report_crm: "crm",
  get_business_report_growth: "growth",
  get_business_report_websites: "websites",
  get_business_report_cms: "cms",
  get_business_report_health: "health",
};

/**
 * Issue #1429 — run one tenant-scoped platform report read and stamp the
 * envelope with the business's display-unit metadata. `data` is returned
 * verbatim from the reporting boundary (parity with the console route);
 * amounts stay integer Rial and are never converted in place.
 */
async function runPlatformReportTool<T>(
  family: string,
  targets: readonly string[],
  options: PlatformReportOptions,
  read: (context: PlatformReportingContext) => Promise<T>,
): Promise<unknown> {
  const businessId = parseSingleBusinessTarget(targets);
  try {
    return await withBusinessReporting(businessId, options, async (context) => {
      const data = await read(context);
      const displayUnit = await resolveBusinessMoneyUnit(context.businessId);
      return {
        ok: true,
        businessId: context.businessId,
        family,
        currency: reportCurrencyMetadata(displayUnit),
        data,
      };
    });
  } catch (error) {
    if (error instanceof PlatformReportError) {
      // Unknown business / disabled section is a 404 in the console route.
      if (error.status === 404) return { ok: false, businessId, family, error: "not_found" };
      // Invalid filters/configuration/query size are caller errors.
      throw new PlatformMcpInputError(error.message);
    }
    throw error;
  }
}

/** Per-business batch invocation results: the "outcomes" map has exactly one
 * entry per requested business, ok or failed — never silently skipped. */
async function executePlatformTool(
  tool: PlatformMcpTool,
  arg: PlatformToolInput,
  targets: string[],
  results: Record<string, unknown>,
  connection: PlatformMcpConnection,
): Promise<unknown> {
  return withoutTenantScope(`platform-mcp tool ${tool.name}`, async () => {
    switch (tool.name) {
      case "list_businesses": {
        // Issue #1430 — validate the console's filter vocabulary strictly, then
        // run the console's own query. No second query engine, no silently
        // widened filter.
        return await queryBusinesses(parseBusinessDirectoryQuery(arg));
      }
      case "get_business_identity": {
        for (const id of targets) results[id] = await getBusinessIdentity(id);
        return { perBusiness: results };
      }
      case "get_business_owner_profile": {
        // "One explicitly selected business" is the contract: batching this
        // read would make `membershipId` ambiguous and turn a scoped operator
        // into a directory sweep.
        if (targets.length !== 1) {
          throw new PlatformMcpInputError(
            "get_business_owner_profile reads exactly one business: pass businessId (or a single businessIds entry).",
          );
        }
        const businessId = targets[0];
        const membershipId = parseMembershipId(arg.membershipId);
        // Missing business is an answer, not a crash: `found` distinguishes
        // "no such tenant" from "tenant exists but has no owner/manager row".
        const business = await getBusiness(businessId);
        const profiles = business ? await listBusinessOwnerProfiles(businessId) : [];
        const selected = membershipId
          ? profiles.filter((profile) => profile.membershipId === membershipId)
          : profiles;
        return {
          businessId,
          found: Boolean(business),
          ...(membershipId ? { membershipId } : {}),
          profiles: selected.map((profile) =>
            scopeOwnerProfileForCredential(profile, connection.businessIds),
          ),
        };
      }
      case "get_business_usage": {
        // Issue #1429 — one explicit business, same businessUsage service and
        // tenant scope as the console usage endpoint.
        const businessId = parseSingleBusinessTarget(targets);
        parseUsageArguments(arg as unknown as Record<string, unknown>);
        const business = await getBusiness(businessId);
        if (!business) return { ok: true, businessId, found: false, usage: null };
        return { ok: true, businessId, found: true, usage: await businessUsage(businessId) };
      }
      case "list_business_reports":
      case "get_business_report_day":
      case "get_business_report_overview":
      case "get_business_report_branches":
      case "get_business_report_crm":
      case "get_business_report_growth":
      case "get_business_report_websites":
      case "get_business_report_cms":
      case "get_business_report_health": {
        const family = REPORT_TOOL_SECTION_FAMILY[tool.name];
        const options = parseReportFamilyArguments(
          family,
          arg as unknown as Record<string, unknown>,
        );
        return await runPlatformReportTool(family, targets, options, (context) =>
          platformReportSection(context, family),
        );
      }
      case "run_business_report": {
        parseSingleBusinessTarget(targets);
        const parsed = parseStandardReportArguments(arg as unknown as Record<string, unknown>);
        return await runPlatformReportTool("standard", targets, parsed.options, (context) =>
          platformStandardReport(context, parsed.reportKey),
        );
      }
      case "run_business_report_query": {
        parseSingleBusinessTarget(targets);
        const parsed = parseCustomReportArguments(arg as unknown as Record<string, unknown>);
        return await runPlatformReportTool("query", targets, parsed.options, (context) =>
          platformCustomReport(context, parsed.query),
        );
      }
      case "list_feature_flags":
        return { flags: await listFeatureFlags() };
      case "list_business_features": {
        for (const id of targets) results[id] = await businessFeatures(id);
        return { perBusiness: results };
      }
      case "set_business_feature": {
        for (const id of targets) {
          try {
            await setBusinessFeature(id, String(arg.flagKey), Boolean(arg.enabled));
            results[id] = { ok: true, flag: arg.flagKey, enabled: arg.enabled };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "set_business_status": {
        if (arg.status !== "active" && arg.status !== "suspended") {
          throw new Error("status must be 'active' or 'suspended'");
        }
        const targetStatus = arg.status;
        for (const id of targets) {
          try {
            const business = await getBusiness(id);
            if (!business) {
              results[id] = { ok: false, error: "not_found" };
              continue;
            }
            // The console PATCH refuses the platform's own company before any
            // lifecycle write. The MCP lane mirrors it now that it reads the
            // business to authorize the transition.
            if (business.ownershipKind === "platform_internal") {
              results[id] = { ok: false, error: "protected_internal_business" };
              continue;
            }

            // Issue #1431 — preserve the historic idempotent no-op for
            // active->active / suspended->suspended, but make it conditional
            // too so a concurrent real transition is not overwritten by a
            // retry that read the old state.
            if (business.status === targetStatus) {
              const unchanged = await setBusinessStatus(id, targetStatus, {
                expectFrom: business.status,
              });
              results[id] = unchanged
                ? { ok: true, status: targetStatus, unchanged: true }
                : { ok: false, error: "transition_conflict", from: business.status };
              continue;
            }

            // The archived boundary belongs to business.archive, not suspend.
            // Before this, `set_business_status {status:'active'}` could
            // reactivate an archived tenant with only business.suspend — the
            // exact gap the console's transition table closes.
            const decision = businessLifecycleTransition(business.status, targetStatus);
            if (!decision.ok) {
              results[id] = {
                ok: false,
                error: decision.error,
                from: business.status,
                to: targetStatus,
              };
              continue;
            }
            if (decision.transition.capability !== "business.suspend") {
              results[id] = {
                ok: false,
                error: "use_restore_archived_business",
                from: business.status,
                to: targetStatus,
                requiredCapability: decision.transition.capability,
              };
              continue;
            }

            const updated = await setBusinessStatus(id, targetStatus, {
              expectFrom: business.status,
            });
            results[id] = updated
              ? { ok: true, status: targetStatus }
              : { ok: false, error: "transition_conflict", from: business.status };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      // ── Issue #1431 — the archive boundary through the console lifecycle ──
      case "archive_business":
      case "restore_archived_business": {
        const action: BusinessLifecycleConfirmationAction =
          tool.name === "archive_business" ? "archive" : "restore";
        const target = typeof arg.businessId === "string" ? arg.businessId.trim() : "";
        if (!target) return { ok: false, error: "business_id_required" };
        if (Array.isArray(arg.businessIds) && arg.businessIds.length > 0) {
          return {
            ok: false,
            error: "batch_not_supported",
            message: "These tools mutate one tenant's lifecycle; pass exactly one businessId.",
          };
        }
        if (targets.length !== 1 || targets[0] !== target) {
          return { ok: false, error: "exactly_one_business_required" };
        }

        const allowedExpected = action === "archive" ? ["active", "suspended"] : ["archived"];
        const expectedStatus = typeof arg.expectedStatus === "string" ? arg.expectedStatus : "";
        if (!allowedExpected.includes(expectedStatus)) {
          return {
            ok: false,
            error: "invalid_expected_status",
            allowed: allowedExpected,
            expectedStatus: expectedStatus || null,
          };
        }

        const idempotencyKey =
          typeof arg.idempotencyKey === "string" ? arg.idempotencyKey.trim() : "";
        if (!idempotencyKey) {
          return {
            ok: false,
            error: "idempotency_key_required",
            message: "A stable idempotencyKey is required so a retry cannot mutate twice.",
          };
        }
        const correlationId = lifecycleRequestCorrelationId(connection, arg) ?? idempotencyKey;

        const to: BusinessLifecycleStatus = action === "archive" ? "archived" : "active";
        const expectedFrom = expectedStatus as BusinessLifecycleStatus;
        const business = await getBusiness(target);
        if (!business) return { ok: false, error: "not_found", businessId: target };
        if (business.ownershipKind === "platform_internal") {
          return {
            ok: false,
            error: "protected_internal_business",
            businessId: target,
          };
        }

        // The step-up contract: no confirm flag, no write. The preview names
        // the exact phrase and reports staleness/transition validity, so the
        // caller can stop before an irreversible-looking action.
        if (arg.confirm !== true) {
          const decision = businessLifecycleTransition(business.status, to);
          const transition = decision.ok ? decision.transition : null;
          return {
            ok: false,
            preview: true,
            stepUpRequired: true,
            action,
            businessId: target,
            business: {
              id: business.id,
              name: business.name,
              slug: business.slug,
              status: business.status,
            },
            from: business.status,
            to,
            expectedStatus,
            stale: business.status !== expectedFrom,
            transitionValid: decision.ok,
            transitionError: decision.ok ? null : decision.error,
            confirmationPhrase: transition?.confirmationAction
              ? businessLifecycleConfirmationPhrase(transition.confirmationAction, business.slug)
              : null,
            requiredCapability: "business.archive",
            correlationId,
            idempotencyKey,
            message:
              "Preview only — no change was made. To act, call again with confirm:true, the confirmationPhrase shown here, and the same idempotencyKey.",
          };
        }

        try {
          return await applyBusinessLifecycleTransition({
            businessId: target,
            to,
            expectedFrom,
            action,
            confirmation: typeof arg.confirmation === "string" ? arg.confirmation : "",
            idempotencyKey,
            correlationId,
            actor: {
              adminId: connection.adminId,
              adminName: connection.adminName,
              adminRole: connection.adminRole,
              connectionId: connection.id,
              connectionName: connection.name,
              source: "platform_mcp",
            },
            effectiveCapabilities: connection.capabilities.filter((cap) =>
              platformCan(connection.adminRole, cap),
            ),
            reason: typeof arg.reason === "string" ? arg.reason : undefined,
          });
        } catch (err) {
          if (err instanceof BusinessLifecycleMutationError) {
            // A structured refusal, not a 500: the caller gets the stable code,
            // and the outer wrapper audits outcome=failed with that code.
            return {
              ...err.details,
              ok: false,
              error: err.code,
              action,
              businessId: target,
              correlationId,
              idempotencyKey,
            };
          }
          throw err;
        }
      }
      // ── Batch BK — security desk: audit + bug reports (audit.read) ────────
      case "list_audit_log": {
        return await queryAudit({
          businessId: arg.businessId,
          adminId: arg.adminId,
          actionFamily: arg.actionFamily,
          entity: arg.entity,
          search: arg.search,
          createdFrom: arg.createdFrom,
          createdTo: arg.createdTo,
          page: arg.page ?? 1,
          pageSize: arg.pageSize ?? arg.limit ?? 40,
        });
      }
      case "list_bug_reports": {
        return await queryBugReports({
          status: arg.status ?? "",
          search: arg.q ?? arg.search ?? "",
          businessId: arg.businessId,
          page: arg.page ?? 1,
          pageSize: arg.pageSize ?? arg.limit ?? 40,
        });
      }
      case "get_bug_report": {
        if (!arg.reportId) throw new Error("reportId is required");
        return await getBugReport(arg.reportId);
      }
      // ── Batch BK — the support desk (support.manage) ──────────────────────
      case "list_support_tickets": {
        return await querySupportTickets({
          status: arg.status,
          priority: arg.priority,
          category: arg.category,
          search: arg.q ?? arg.search,
          businessId: arg.businessId,
          adminId: arg.adminId,
          page: arg.page ?? 1,
          pageSize: arg.pageSize ?? arg.limit ?? 40,
        });
      }
      case "get_support_ticket": {
        if (!arg.ticketId) throw new Error("ticketId is required");
        return await getSupportTicket(arg.ticketId);
      }
      case "reply_support_ticket": {
        if (!arg.ticketId) throw new Error("ticketId is required");
        const text = (arg.body ?? "").trim();
        const attachment = typeof arg.attachment === "string" ? arg.attachment : null;
        const validation = validateTicketInput({ body: text, attachment });
        if (validation.error) throw new Error(validation.error);
        try {
          // The route posts as the session admin; the bridge posts as the
          // credential's own admin — never a claimed id from the payload.
          return await addSupportMessage({
            ticketId: arg.ticketId,
            adminId: connection.adminId,
            body: text,
            attachment,
          });
        } catch (err) {
          if (err instanceof SupportTicketNotFoundError) throw new Error("not_found");
          throw err;
        }
      }
      case "triage_support_ticket": {
        if (!arg.ticketId) throw new Error("ticketId is required");
        try {
          const ticket = await updateSupportTicket({
            ticketId: arg.ticketId,
            adminId: connection.adminId,
            status: arg.status,
            priority: arg.priority,
            category: arg.category,
            assignedAdminId: arg.assignedAdminId,
          });
          if (!ticket) throw new Error("not_found");
          return ticket;
        } catch (err) {
          if (err instanceof SupportTicketNotFoundError) throw new Error("not_found");
          throw err;
        }
      }
      // ── Batch BL — billing reads ──────────────────────────────────────────
      case "list_billing_plans":
        return { plans: await listBillingPlans(arg.activeOnly === true) };
      case "list_plan_features":
        if (arg.planKey) return { features: await listPlanFeatures(arg.planKey) };
        return { catalogue: await listFeatureCatalogue() };
      case "list_entitlements": {
        for (const id of targets) results[id] = await listEntitlements(id);
        return { perBusiness: results };
      }
      case "list_billing_invoices":
        return {
          invoices: await listInvoices({
            businessId: arg.businessId,
            status: arg.status,
            limit: arg.limit ?? 100,
            offset: arg.offset ?? 0,
            withLines: arg.withLines === true,
          }),
        };
      case "list_billing_payments":
        return {
          payments: await listPayments({
            businessId: arg.businessId,
            status: arg.status as never,
            limit: arg.limit ?? 100,
            offset: arg.offset ?? 0,
          }),
        };
      case "list_billing_subscriptions":
        return {
          subscriptions: await listSubscriptions({
            status: (arg.status || undefined) as never,
            businessId: arg.businessId,
            limit: arg.limit ?? 200,
          }),
        };
      case "list_spend_policies":
        if (!arg.businessId) return { policies: await listSpendPolicies() };
        return {
          policy: await getSpendPolicy(arg.businessId),
          spend: await evaluateBusinessSpend(arg.businessId),
        };
      case "get_commercial_settings":
        return { settings: await readCommercialSettings() };
      // ── Batch BL — plan & package writes (plans.manage / billing.manage) ──
      case "save_billing_plan": {
        if (!arg.name) throw new Error("missing_fields");
        const plan = await saveBillingPlan({
          key: arg.planKey,
          name: arg.name,
          description: arg.description,
          monthlyPriceRial: arg.monthlyPriceRial,
          monthlyAiCreditRial: arg.monthlyAiCreditRial,
          status: arg.status as never,
          sortOrder: arg.sortOrder ?? 0,
          trialDays: arg.trialDays,
          graceDays: arg.graceDays,
          limits: arg.limits as never,
        });
        return { plan };
      }
      case "set_plan_status": {
        if (!arg.planKey) throw new Error("missing_fields");
        if (arg.action === "activate") return { plan: await activatePlan(arg.planKey) };
        if (arg.action === "retire") return { plan: await retirePlan(arg.planKey) };
        throw new Error("invalid_lifecycle_action");
      }
      case "delete_draft_plan": {
        if (!arg.planKey) throw new Error("missing_fields");
        await deleteDraftPlan(arg.planKey);
        return { ok: true };
      }
      case "save_plan_feature": {
        if (!arg.planKey || !arg.featureKey || !arg.pricingModel) throw new Error("missing_fields");
        const feature = await savePlanFeature({
          planKey: arg.planKey,
          featureKey: arg.featureKey,
          pricingModel: arg.pricingModel,
          priceRial: arg.priceRial ?? 0,
          freeUntil: arg.freeUntil,
          freeLimit: arg.freeLimit,
          sortOrder: arg.sortOrder ?? 0,
        });
        return { feature };
      }
      case "delete_plan_feature": {
        if (!arg.planKey || !arg.featureKey) throw new Error("missing_fields");
        await deletePlanFeature(arg.planKey, arg.featureKey);
        return { ok: true };
      }
      case "save_credit_package": {
        if (!arg.name) throw new Error("missing_fields");
        const pkg = await saveCreditPackage({
          id: arg.id,
          name: arg.name,
          priceRial: Number(arg.priceRial ?? 0),
          creditRial: Number(arg.creditRial ?? 0),
          isActive: arg.isActive !== false,
          sortOrder: arg.sortOrder ?? 0,
        });
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "package.saved", id: pkg.id ?? arg.id });
        return { package: pkg };
      }
      case "grant_entitlement": {
        if (!arg.featureKey) throw new Error("missing_fields");
        for (const id of targets) {
          try {
            await grantEntitlement({
              businessId: id,
              featureKey: arg.featureKey,
              source: "admin_grant" as never,
              expiresAt: arg.expiresAt,
              freeUntil: arg.freeUntil,
              freeLimit: arg.freeLimit,
              grantedBy: connection.adminId,
            });
            results[id] = { ok: true, feature: arg.featureKey, granted: true };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "revoke_entitlement": {
        if (!arg.featureKey) throw new Error("missing_fields");
        for (const id of targets) {
          try {
            await revokeEntitlement(id, arg.featureKey);
            results[id] = { ok: true, feature: arg.featureKey, revoked: true };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      // ── Batch BL — runtime writes ─────────────────────────────────────────
      case "run_subscription_action": {
        const action = String(arg.action ?? "");
        for (const id of targets) {
          try {
            let outcome: unknown;
            if (action === "change_plan") {
              if (!arg.planKey) throw new Error("missing_fields");
              outcome = await changeBusinessPlan({ businessId: id, planKey: arg.planKey, source: "admin" });
            } else if (action === "cancel") {
              outcome = await cancelBusinessSubscription(id, { atPeriodEnd: arg.atPeriodEnd === true });
            } else if (action === "reactivate") {
              outcome = await reactivateBusinessSubscription(id);
            } else if (action === "set_auto_renew") {
              outcome = await setAutoRenew(id, arg.autoRenew !== false);
            } else {
              throw new Error("invalid_lifecycle_action");
            }
            await platformAuditSafe(connection, id, tool.name, "ok", { action: `subscription.${action}`, planKey: arg.planKey });
            results[id] = { ok: true, outcome };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "review_manual_payment": {
        if (!arg.paymentId) throw new Error("missing_fields");
        if (arg.action !== "approve" && arg.action !== "reject") throw new Error("invalid_review_action");
        const status = await reviewManualPayment({
          paymentId: arg.paymentId,
          action: arg.action,
          platformAdminId: connection.adminId,
        });
        await platformAuditSafe(connection, null, tool.name, "ok", { action: `payment.${arg.action}`, paymentId: arg.paymentId, status });
        return { status };
      }
      case "adjust_business_wallet": {
        const amount = Math.trunc(Number(arg.amountRial ?? 0));
        if (!amount || !Number.isFinite(amount)) throw new Error("bad_amount");
        for (const id of targets) {
          try {
            const before = await getWallet(id);
            const entry =
              amount > 0
                ? await grantCredits({
                    businessId: id,
                    amountRial: amount,
                    note: arg.note?.trim() || undefined,
                    platformAdminId: connection.adminId,
                  })
                : await deductCredits({
                    businessId: id,
                    amountRial: Math.abs(amount),
                    note: arg.note?.trim() || undefined,
                    platformAdminId: connection.adminId,
                  });
            const afterWallet = await getWallet(id);
            await platformAuditSafe(connection, id, tool.name, "ok", {
              action: "wallet.adjusted",
              amountRial: amount,
              note: arg.note?.trim() || null,
              before: before.balanceRial,
              after: afterWallet.balanceRial,
            });
            results[id] = { ok: true, entry, before: before.balanceRial, after: afterWallet.balanceRial };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "act_billing_invoice": {
        if (!arg.invoiceId) throw new Error("missing_fields");
        if (arg.action === "void") return { invoice: await voidBillingInvoice(arg.invoiceId) };
        if (arg.action === "apply_payment") {
          const amount = Math.trunc(Number(arg.amountRial ?? 0));
          if (!amount || amount <= 0) throw new Error("bad_amount");
          return { invoice: await applyInvoicePayment(arg.invoiceId, amount) };
        }
        throw new Error("invalid_lifecycle_action");
      }
      case "save_spend_policy": {
        const actionAtLimit = String(arg.actionAtLimit ?? "");
        if (!["continue", "warn_only", "block_noncritical", "throttle_noncritical"].includes(actionAtLimit)) {
          throw new Error("invalid_action");
        }
        for (const id of targets) {
          try {
            await saveSpendPolicy({
              businessId: id,
              monthlyBudgetRial: arg.monthlyBudgetRial ?? null,
              actionAtLimit: actionAtLimit as never,
              thresholds: arg.thresholds,
            });
            results[id] = { ok: true, actionAtLimit };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "save_commercial_settings": {
        await saveCommercialSettings({
          invoicePrefix: arg.invoicePrefix,
          defaultDueDays: arg.defaultDueDays,
          defaultGraceDays: arg.defaultGraceDays,
          rounding: arg.rounding,
          minimumTopUpRial: arg.minimumTopUpRial,
          overagePolicy: arg.overagePolicy,
          prorationPolicy: arg.prorationPolicy,
          defaultSpendAction: arg.defaultSpendAction,
          invoiceFooter: arg.invoiceFooter,
          taxRateBps: arg.taxRateBps,
        });
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "commercial_settings.saved" });
        return { settings: await readCommercialSettings() };
      }
      case "save_billing_rates": {
        const group = String(arg.group ?? "");
        const values = (arg.values ?? {}) as Record<string, unknown>;
        if (group === "messaging") {
          const before = (await getPublicMessageConfig()).rate;
          const rate = await saveMessageRates({
            smsRialPerSegment: values.smsRialPerSegment === undefined ? undefined : Number(values.smsRialPerSegment),
            emailRialPerSend: values.emailRialPerSend === undefined ? undefined : Number(values.emailRialPerSend),
          });
          await platformAuditSafe(connection, null, tool.name, "ok", { action: "messaging_rate.changed", before, after: rate });
          return { rate };
        }
        if (group === "media") {
          const before = await getMediaConfig();
          const parsed = validateMediaTariffInput(values, before);
          if (!parsed.ok) throw new Error(parsed.error);
          await saveMediaTariff(parsed.tariff, connection.adminId);
          await platformAuditSafe(connection, null, tool.name, "ok", {
            action: "media_tariff.changed",
            before: { dailyFlatRial: before.dailyFlatRial, dailyPerGbRial: before.dailyPerGbRial },
            after: parsed.tariff,
          });
          return { tariff: parsed.tariff };
        }
        if (group === "ai") {
          const before = await getAiCostingConfig();
          const after = await saveAiCostingConfig(values as never);
          await platformAuditSafe(connection, null, tool.name, "ok", { action: "ai_costing.changed", before, after });
          return { config: after };
        }
        throw new Error("invalid_rate_group");
      }
      // ── Batch BM — tenant lifecycle ───────────────────────────────────────
      case "provision_business": {
        const validated = validateProvisionBody(
          {
            businessName: arg.businessName,
            ownerName: arg.ownerName,
            email: arg.email,
            subdomain: arg.subdomain,
            ownerPhone: arg.ownerPhone,
            industry: arg.industry,
            plan: arg.plan,
          } as never,
          { requireSubdomain: true, ownerActivation: true },
        );
        if (validated.input === null) throw new Error(validated.error);
        const provisioned = await provisionBusiness({
          ...validated.input,
          seedChartOfAccounts: true,
          // Parity with the console route: F&B tenants must walk the wizard
          // (issue #840); other industries arrive ready-to-enter.
          completeSetup: shouldCompleteSetupForPlatformProvision(validated.input.industry),
          createdBy: connection.adminId,
          confirmExistingOwner: arg.confirmExistingOwner === true,
        });
        await platformAuditSafe(connection, provisioned.businessId, tool.name, "ok", {
          action: "business.provision",
        });
        return provisioned;
      }
      case "update_business": {
        if (arg.name === undefined && arg.timezone === undefined) throw new Error("nothing_to_change");
        if (typeof arg.name === "string" && arg.name.trim() === "") throw new Error("invalid_name");
        for (const id of targets) {
          try {
            const updated = await updateBusiness(id, {
              name: typeof arg.name === "string" ? arg.name.trim() : undefined,
              timezone: typeof arg.timezone === "string" ? arg.timezone : undefined,
            });
            if (!updated) throw new Error("not_found");
            await platformAuditSafe(connection, id, tool.name, "ok", {
              action: "business.update",
              fields: { name: typeof arg.name === "string", timezone: typeof arg.timezone === "string" },
            });
            results[id] = { ok: true };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "rename_business_subdomain": {
        if (!arg.subdomain) throw new Error("missing_fields");
        for (const id of targets) {
          try {
            const result = await renameBusinessSubdomain(id, arg.subdomain);
            await platformAuditSafe(connection, id, tool.name, "ok", {
              action: "business.rename_subdomain",
              subdomain: arg.subdomain,
            });
            results[id] = { ok: true, result };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "reset_business": {
        for (const id of targets) {
          try {
            const business = await getBusiness(id);
            if (!business) throw new Error("not_found");
            if (business.ownershipKind === "platform_internal") throw new Error("protected_internal_business");
            const expected = businessDestructivePhrase("reset", business.slug);
            if ((arg.confirmation ?? "").trim() !== expected) throw new Error("confirmation_mismatch");
            await resetBusiness(id);
            await platformAuditSafe(connection, id, tool.name, "ok", { action: "business.reset" });
            results[id] = { ok: true };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "hard_delete_business": {
        for (const id of targets) {
          try {
            const business = await getBusiness(id);
            if (!business) throw new Error("not_found");
            if (business.ownershipKind === "platform_internal") throw new Error("protected_internal_business");
            const expected = businessDestructivePhrase("delete", business.slug);
            if ((arg.confirmation ?? "").trim() !== expected) throw new Error("confirmation_mismatch");
            const result = await hardDeleteBusiness(id);
            await platformAuditSafe(connection, id, tool.name, "ok", {
              action: "business.delete",
              snapshot: { name: business.name, slug: business.slug, industry: business.industry },
            });
            results[id] = { ok: true, result };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "list_provision_devices": {
        for (const id of targets) {
          if (!(await getBusiness(id))) {
            results[id] = { ok: false, error: "not_found" };
            continue;
          }
          const [installations, codes, locations, localInstallations] = await Promise.all([
            listSiteDevices(id),
            listPairingCodes(id),
            listPairingLocations(id),
            listLocalInstallations(id),
          ]);
          results[id] = { ok: true, installations, codes, locations, localInstallations };
        }
        return { perBusiness: results };
      }
      case "get_business_backup_diagnostics": {
        for (const id of targets) {
          if (!(await getBusiness(id))) {
            results[id] = { ok: false, error: "not_found" };
            continue;
          }
          // The console's own diagnosis, unchanged: this verb adds reach, not
          // judgement, and every state it names is a state the service holds.
          results[id] = { ok: true, diagnostics: await diagnoseBusinessBackup(id) };
        }
        return { perBusiness: results };
      }
      case "get_business_service_status": {
        for (const id of targets) {
          if (!(await getBusiness(id))) {
            results[id] = { ok: false, error: "not_found" };
            continue;
          }
          const [services, runtime, retentionOverrides] = await Promise.all([
            listBusinessServices(id),
            listServiceRuntimeSummary(id),
            listBusinessRetentionOverrides(id),
          ]);
          results[id] = { ok: true, services, runtime, retentionOverrides };
        }
        return { perBusiness: results };
      }
      case "list_service_catalogue": {
        return await readServiceAdminCatalogue();
      }
      // ── Batch BN — knowledge, CMS fleet reads, backup, system dials ───────
      case "get_guided_tour_authoring_options": {
        return {
          pages: KNOWLEDGE_PAGES,
          anchors: Object.values(TOUR_ANCHORS).sort(),
          templates: TOUR_STUDIO_TEMPLATES,
          industries: INDUSTRIES,
          permissions: ALL_PERMISSIONS,
        };
      }
      case "list_kb_articles": {
        const articles = await adminListKbArticles({
          q: arg.query || undefined,
          status: arg.status as "draft" | "published" | undefined,
          categoryId: arg.categoryId || undefined,
        });
        return { articles };
      }
      case "save_kb_category": {
        // The console's own parser: trims, bounds and defaults `sortOrder`, so a
        // partial record is a clear `invalid_arguments` instead of a NOT NULL
        // violation or a `sort_order` out-of-range 500.
        const parsed = parseCategoryInput(arg.record?.input ?? {});
        if (!parsed.ok) throw new PlatformMcpInputError(parsed.error);
        const existingId = (arg.record?.id as string | undefined) ?? arg.id;
        if (existingId) {
          await adminUpdateKbCategory(existingId, parsed.input, connection.adminId);
          await platformAuditSafe(connection, null, tool.name, "ok", {
            action: "knowledge_category.update",
            categoryId: existingId,
          });
          return { ok: true, id: existingId };
        }
        const id = await adminCreateKbCategory(parsed.input, connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_category.create", categoryId: id });
        return { ok: true, id };
      }
      case "delete_kb_category": {
        if (!arg.id) throw new Error("missing_fields");
        await adminDeleteKbCategory(arg.id);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_category.delete", categoryId: arg.id });
        return { ok: true, id: arg.id };
      }
      case "save_kb_tag": {
        const parsed = parseTagInput(arg.record?.input ?? {});
        if (!parsed.ok) throw new PlatformMcpInputError(parsed.error);
        const existingId = (arg.record?.id as string | undefined) ?? arg.id;
        if (existingId) {
          await adminUpdateKbTag(existingId, parsed.input, connection.adminId);
          await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_tag.update", tagId: existingId });
          return { ok: true, id: existingId };
        }
        const id = await adminCreateKbTag(parsed.input, connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_tag.create", tagId: id });
        return { ok: true, id };
      }
      case "delete_kb_tag": {
        if (!arg.id) throw new Error("missing_fields");
        await adminDeleteKbTag(arg.id);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_tag.delete", tagId: arg.id });
        return { ok: true, id: arg.id };
      }
      case "save_kb_article": {
        const parsed = parseArticleInput(arg.record?.input ?? {}, KNOWN_SECTION_KEYS);
        if (!parsed.ok) throw new PlatformMcpInputError(parsed.error);
        const existingId = (arg.record?.id as string | undefined) ?? arg.id;
        if (existingId) {
          await adminUpdateKbArticle(existingId, parsed.input, connection.adminId);
          await platformAuditSafe(connection, null, tool.name, "ok", {
            action: "knowledge_article.update",
            articleId: existingId,
          });
          return { ok: true, id: existingId };
        }
        const id = await adminCreateKbArticle(parsed.input, connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_article.create", articleId: id });
        return { ok: true, id };
      }
      case "delete_kb_article": {
        if (!arg.id) throw new Error("missing_fields");
        await adminDeleteKbArticle(arg.id);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_article.delete", articleId: arg.id });
        return { ok: true, id: arg.id };
      }
      case "list_guided_tours": {
        const tours = await listStudioTours();
        return {
          tours: tours.filter((tour) =>
            (!arg.pageKey || tour.pageKey === arg.pageKey) &&
            (!arg.status || tour.status === arg.status),
          ),
        };
      }
      case "get_guided_tour": {
        const id = requireTourId(arg.tourId);
        const tour = await getStudioTour(id);
        if (!tour) throw new StudioTourServiceError("not_found");
        return { tour, revisions: await listStudioTourRevisions(id) };
      }
      case "save_guided_tour": {
        if (!arg.record || typeof arg.record !== "object" || Array.isArray(arg.record)) {
          throw new Error("record must contain valid Tour Studio content");
        }
        if (arg.expectedVersion !== undefined) requirePositiveVersion(arg.expectedVersion, "expectedVersion");
        const parsed = parseStudioTourInput(arg.record);
        if (!parsed.ok) throw new Error(`${parsed.error}: ${parsed.detail}`);
        const saved = await saveStudioTour(parsed.input, connection.adminId, arg.expectedVersion ?? null);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: saved.created ? "knowledge_tour.create" : "knowledge_tour.save",
          tourId: saved.id,
          tourKey: parsed.input.tourKey,
          version: saved.version,
        });
        return { ok: true, ...saved };
      }
      case "publish_guided_tour": {
        const id = requireTourId(arg.tourId);
        const version = requirePositiveVersion(arg.version, "version");
        const tour = await publishStudioTour(id, connection.adminId, version);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "knowledge_tour.publish",
          tourId: id,
          tourKey: tour.tourKey,
          version: tour.publishedVersion,
        });
        return { ok: true, tour };
      }
      case "rollback_guided_tour": {
        const id = requireTourId(arg.tourId);
        const toVersion = requirePositiveVersion(arg.toVersion, "toVersion");
        const tour = await rollbackStudioTour(id, toVersion, connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "knowledge_tour.rollback",
          tourId: id,
          tourKey: tour.tourKey,
          restoredFrom: toVersion,
          version: tour.publishedVersion,
        });
        return { ok: true, tour };
      }
      case "archive_guided_tour": {
        const id = requireTourId(arg.tourId);
        const tour = await archiveStudioTour(id, connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "knowledge_tour.archive",
          tourId: id,
          tourKey: tour.tourKey,
        });
        return { ok: true, tour };
      }
      case "delete_draft_guided_tour": {
        const id = requireTourId(arg.tourId);
        await deleteStudioTourDraft(id);
        await platformAuditSafe(connection, null, tool.name, "ok", { action: "knowledge_tour.delete_draft", tourId: id });
        return { ok: true, id };
      }
      case "list_cms_sites": {
        return { sites: await listMirroredCmsSites() };
      }
      case "list_cms_sync_runs": {
        return { runs: await listCmsSyncRuns(arg.limit) };
      }
      case "get_cms_infrastructure": {
        const config = await resolvePlatformCmsConfig();
        if (!config) throw new Error("cms_not_configured");
        const routing = await fetchCmsRoutingTable(config, { actor: connection.adminId });
        return { routing };
      }
      case "list_cms_theme_packages": {
        const config = await resolvePlatformCmsConfig();
        if (!config) throw new Error("cms_not_configured");
        const packages = await fetchCmsThemePackages(config, { actor: connection.adminId });
        return { packages };
      }
      case "list_cms_deploy_targets": {
        const config = await resolvePlatformCmsConfig();
        if (!config) throw new Error("cms_not_configured");
        const targets = await fetchCmsDeployTargets(config, { actor: connection.adminId });
        return { targets };
      }
      case "create_cms_site": {
        const config = await resolvePlatformCmsConfig();
        if (!config) throw new Error("cms_not_configured");
        const body = (arg.record ?? {}) as Record<string, unknown>;
        const domain = typeof body.domain === "string" ? body.domain.trim() : "";
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const type = (body.type as string | undefined) ?? "business";
        if (!domain || !name) throw new Error("missing_fields");
        if (type !== "business") throw new Error("unsupported_site_type");
        const site = await provisionSite(config, { domain, name, type: "business" });
        const result = site.site as unknown as { id: string };
        const key = await issueSiteApiKey(config, {
          name: `کنسول اسکو (${domain})`,
          role: "site",
          siteId: result.id,
        });
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "platform_cms.site.provision",
          siteId: result.id,
          domain,
        });
        // The console refreshes the site mirror after a provision so the new
        // site is immediately listable; same behaviour here.
        await runCmsMirror({ actor: connection.adminId, startedBy: connection.adminId, trigger: "manual" });
        return {
          ok: true,
          site: site.site,
          // One-time plaintext credential — the console shows it once too.
          apiKey: key.key,
          warning: "Store the API key securely; it cannot be retrieved later.",
        };
      }
      case "list_backup_runs": {
        return { runs: await listPlatformBackupRuns(arg.limit) };
      }
      case "get_backup_health": {
        const health = await getPlatformBackupHealth();
        // Issue #1296 — the answer is split by system, and the split is the
        // contract: `platform` is the whole-deployment disaster-recovery copy
        // (this server's disk + this server's bucket), `tenantManaged` is the
        // fleet service from #903 with its own destination and its own checks.
        // A caller must never read one as the other's health.
        return {
          health,
          platform: {
            local: {
              lastSuccessAt: health.localLastSuccessAt,
              lastError: health.localLastError,
              artifactsOnDisk: health.artifactsOnDisk,
              newestArtifact: health.newestArtifact,
            },
            cloud: health.cloud,
            cloudReachable: health.cloudReachable,
            alert: health.alert,
          },
          tenantManaged: await tenantBackupServiceHealthSafe(),
          /** what `health.cloudLastSuccessAt` still means: the last upload that ever finished, for any artifact */
          lastAnyCloudSuccessAt: health.cloudLastSuccessAt,
        };
      }
      case "get_tenant_backup_service_health": {
        return { service: await tenantBackupServiceHealthSafe() };
      }
      case "run_backup_now": {
        const result = await runPlatformBackupNow(connection.adminId);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "backup.run_now",
          local: result.local.status,
          cloud: result.cloud.status,
        });
        return { ok: true, result };
      }
      case "verify_backup_cloud_object": {
        // Read-only on purpose: this is the console's «تأیید دوباره با هش»
        // without the upload half. `retry` stays console-only because it spends
        // real egress, and an assistant that could start uploads on a schedule
        // would be a billing and rate-limit problem before it was a feature.
        const mode = arg.verify === "sha256" ? "sha256" : "size";
        const proof = await verifyPlatformCloudObject({
          artifact: typeof arg.artifact === "string" ? arg.artifact : null,
          mode,
        });
        await platformAuditSafe(connection, null, tool.name, proof.status, {
          action: "platform_backup.cloud.verify",
          artifact: proof.artifact,
          verifyMode: proof.verifyMode,
          status: proof.status,
          // A provider-neutral reason, already redacted by the service; null when
          // the object was proven. Never the key, never the endpoint.
          reason: proof.reason,
        });
        return proof;
      }
      case "get_backup_config": {
        // Same masked DTO the console's GET returns; secrets are blanked by
        // the service (hasPassphrase / hasSecretAccessKey carry presence).
        return { config: await getPlatformBackupConfigMasked() };
      }
      case "get_backup_status": {
        const [health, runs, local, cloud, restores, localSchema] = await Promise.all([
          getPlatformBackupHealth(),
          listPlatformBackupRuns(),
          listPlatformLocalArtifacts(),
          listPlatformCloudArtifacts(),
          listPlatformRestoreRuns(10),
          localSchemaSnapshot(),
        ]);
        return { health, runs, local, cloud, restores, localSchema };
      }
      case "get_tenant_backup_service_config": {
        // The view omits sealed secrets and reports presence instead.
        const { readTenantBackupService, serviceConfigView } = await import(
          "../tenant-backup-storage"
        );
        return { service: serviceConfigView(await readTenantBackupService()) };
      }
      case "list_tenant_backup_plan_policies": {
        const { readTenantBackupPlanPolicyOverview } = await import("../tenant-backup-policy-view");
        return await readTenantBackupPlanPolicyOverview();
      }
      case "get_system_status": {
        const migrations = await getMigrationStatus();
        return { status: await systemStatus(migrations) };
      }
      case "get_observability_health": {
        const cfg = observabilityConfig();
        if (!cfg) throw new Error("observability_not_configured");
        return { health: await zoHealth(cfg) };
      }
      // ── Batch BN2 — exception rows' remaining lanes ──────────────────────
      case "list_cloud_exceptions": {
        const limit = Math.min(Math.max(Number(arg.limit) || 50, 1), 200);
        const kind = arg.kind?.trim() || null;
        const { rows } = await query<{ id: string; kind: string; occurredAt: string }>(
          `SELECT i.id::text,i.installation_id AS "installationId",COALESCE(c.label,i.installation_id) AS "installationLabel",
                  i.event_id::text AS "eventId",i.kind,i.aggregate_id::text AS "aggregateId",
                  (i.payload - ARRAY['attachment','screenshot','userAgent']::text[]) AS payload,
                  i.occurred_at::text AS "occurredAt",i.received_at::text AS "receivedAt"
             FROM cloud_exception_inbox i
             LEFT JOIN cloud_exception_installations c ON c.installation_id=i.installation_id
            WHERE ($2::text IS NULL OR i.kind=$2)
            ORDER BY i.received_at DESC LIMIT $1`,
          [limit, kind],
        );
        return { events: rows };
      }
      case "list_business_app_availability": {
        for (const id of targets) {
          if (!(await getBusiness(id))) {
            results[id] = { ok: false, error: "not_found" };
            continue;
          }
          results[id] = { ok: true, apps: await businessAppAvailability(id) };
        }
        return { perBusiness: results };
      }
      case "set_business_app_availability": {
        let appKey;
        try {
          appKey = appForKey(arg.app as never).key;
        } catch {
          throw new Error("unknown_app");
        }
        const write = arg.write === undefined ? undefined : arg.write;
        if (write === undefined) throw new Error("missing_fields");
        for (const id of targets) {
          try {
            if (!(await getBusiness(id))) throw new Error("not_found");
            // Issue #902 §9 item 6 — `write as never` used to hand an unknown
            // state straight to the column's CHECK, so a tool call with a typo
            // reported a database error. The write validates now; this catches
            // its refusal and answers in the tool's own vocabulary.
            try {
              await setBusinessAppAvailability(id, appKey, write as never, connection.adminId);
            } catch (error) {
              if (error instanceof InvalidAppAvailabilityStateError) throw new Error("invalid_state");
              throw error;
            }
            await platformAuditSafe(connection, id, tool.name, "ok", {
              action: "business.app_availability.write",
              app: appKey,
              cleared: write === null,
            });
            results[id] = { ok: true };
          } catch (err) {
            results[id] = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
        return { perBusiness: results };
      }
      case "set_platform_admin_active": {
        if (!arg.adminId || typeof arg.active !== "boolean") throw new Error("missing_fields");
        const updated = await updatePlatformAdmin({
          targetAdminId: arg.adminId,
          isActive: arg.active,
          actorAdminId: connection.adminId,
        });
        if (!updated.ok) throw new Error(updated.error);
        await platformAuditSafe(connection, null, tool.name, "ok", {
          action: "platform_admin.update",
          adminId: arg.adminId,
          isActive: arg.active,
        });
        return { ok: true, admin: updated.admin };
      }
      default:
        throw new Error(`No implementation for platform tool '${tool.name}'.`);
    }
  });
}

async function platformAuditSafe(
  connection: PlatformMcpConnection,
  businessId: string | null,
  tool: string,
  outcome: string,
  payload: Record<string, unknown> | null,
): Promise<void> {
  try {
    await platformAudit({
      adminId: connection.adminId,
      businessId,
      action: "platform_mcp.call",
      entity: "platform_mcp_connection",
      entityId: connection.id,
      payload: { tool, outcome, ...(payload ?? {}) },
    });
  } catch {
    // platformAudit is deliberately loud on failure — but an audit outage must
    // not crash the MCP client; the audit route's loudness lives elsewhere.
  }
}

/* ------------------------------------------------------------------------- */
/* Credential management service (owner-only from the console UI)            */
/* ------------------------------------------------------------------------- */

export function createPlatformMcpToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
}

export async function listPlatformMcpConnections(): Promise<PlatformMcpConnection[]> {
  return withoutTenantScope("platform-mcp list", async () => {
    const { rows } = await query<{
      id: string;
      admin_id: string;
      admin_name: string;
      admin_role: PlatformAdminRole;
      name: string;
      origin: "token" | "oauth";
      capabilities: unknown;
      business_ids: unknown;
      last_used_at: string | null;
      expires_at: string | null;
      created_at: string;
      status: "active" | "revoked";
    }>(
      `SELECT c.id, c.admin_id, a.full_name AS admin_name, a.role AS admin_role,
              c.name, c.origin, c.capabilities, c.business_ids, c.last_used_at, c.expires_at,
              c.created_at, c.status
         FROM platform_mcp_connections c
         JOIN platform_admins a ON a.id = c.admin_id
        ORDER BY c.created_at DESC`,
    );
    return rows.map((row) => ({
      id: row.id,
      adminId: row.admin_id,
      adminName: row.admin_name,
      adminRole: row.admin_role,
      name: row.name,
      origin: row.origin,
      capabilities: (Array.isArray(row.capabilities) ? row.capabilities : []) as PlatformCapability[],
      businessIds: Array.isArray(row.business_ids) ? (row.business_ids as string[]) : null,
      status: row.status,
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    }));
  });
}

export async function createPlatformMcpConnection(input: {
  adminId: string;
  name: string;
  capabilities: PlatformCapability[];
  /** Restrict bridging to specific businesses; null = whole platform. */
  businessIds?: string[] | null;
  expiresInDays?: number | null;
}): Promise<{ connection: PlatformMcpConnection; token: string }> {
  const token = createPlatformMcpToken();
  const hash = createHash("sha256").update(token).digest("hex");
  return withoutTenantScope("platform-mcp create", async () => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO platform_mcp_connections
         (admin_id, name, token_hash, capabilities, business_ids, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb,
               CASE WHEN $6::numeric IS NULL THEN NULL ELSE now() + ($6 || ' days')::interval END)
       RETURNING id`,
      [
        input.adminId,
        input.name.trim().slice(0, 120),
        hash,
        JSON.stringify(input.capabilities),
        input.businessIds == null ? null : JSON.stringify(input.businessIds),
        input.expiresInDays ?? null,
      ],
    );
    const all = await listPlatformMcpConnections();
    const connection = all.find((c) => c.id === rows[0].id);
    if (!connection) throw new Error("Platform MCP connection minted but not visible.");
    return { connection, token };
  });
}

export async function revokePlatformMcpConnection(id: string): Promise<boolean> {
  return withoutTenantScope("platform-mcp revoke", async () => {
    const { rowCount } = await query(
      `UPDATE platform_mcp_connections SET status = 'revoked', revoked_at = now()
        WHERE id = $1 AND status = 'active'`,
      [id],
    );
    // An OAuth connection's tokens die with it; the status check already stops
    // them authenticating, this makes the table say so too.
    await query(
      `UPDATE platform_mcp_oauth_tokens SET revoked_at = now() WHERE connection_id = $1 AND revoked_at IS NULL`,
      [id],
    );
    return (rowCount ?? 0) > 0;
  });
}
