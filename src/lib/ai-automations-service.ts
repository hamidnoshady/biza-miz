/**
 * Phase D (unified entity model) — persistence and fact-gathering for the
 * Automation engine.
 *
 * The database half of `ai-automations.ts`: CRUD over `ai_automations`
 * (migration 0155), plus `gatherAutomationFacts` — the deterministic read of
 * the run-time facts a condition document is evaluated against — and
 * `previewAutomation`, a dry run that reports whether an automation's
 * conditions currently hold and what it would propose, WITHOUT proposing
 * anything. No provider call, no mutation path: an automation is configuration,
 * and firing it (later) reuses the same guarded executor the chat does.
 */
import { query, withTenantTransaction } from "./db";
import { getTenantScope } from "./tenant-context";
import { projectExistsForBusiness } from "./ai-projects";
import {
  localBusinessClock,
  DEFAULT_PROACTIVE_TIMEZONE,
  compactProactiveFacts,
  type LocalBusinessClock,
} from "./ai-proactive";
import { getArAging, UNKNOWN_CUSTOMER_KEY } from "./ar-service";
import { getApAging, UNKNOWN_SUPPLIER_KEY } from "./ap-service";
import {
  AUTOMATION_FIELDS,
  automationConditionFields,
  automationCooldownMinutes,
  evaluateConditions,
  explainAutomationConditions,
  isAutomationBusinessFact,
  validateAutomation,
  validateAutomationConditions,
  type AutomationConditionDoc,
  type AutomationField,
  type AutomationFacts,
  type AutomationInput,
  type AutomationApprovalMode,
  type AutomationEventKind,
  type AutomationTriggerKind,
} from "./ai-automations";
import { ACTION_CATALOG, isKnownAction, type ActionType, type ProposedAction } from "./ai";
import { aiActionServiceGate } from "./ai-service-activation";
import {
  evaluateUnattendedAction,
  type AutopilotCategory,
} from "./ai-autopilot";
import { runAiExecutor } from "./ai-human-approval";
import { autopilotAmountContext } from "./ai-amount-context";
import { getAutopilotSettings } from "./ai-autopilot-service";
import { createAiActionAudit } from "./ai-action-audit";
import { dedupeKeyForEvent, dedupeKeyForManual, scheduleDedupeKeyIfDue } from "./ai-coworker";
import { recordNotification } from "./notification-events";
import { notificationDedupeKey } from "./notifications";
import { isFeatureEnabled } from "./features";
import { summarizeWebsiteQueue } from "./website/catalog-service";

export interface Automation {
  id: string;
  businessId: string;
  locationId: string | null;
  projectId: string | null;
  name: string;
  triggerKind: AutomationTriggerKind;
  eventKind: AutomationEventKind | null;
  scheduleHour: number | null;
  scheduleWeekday: number | null;
  conditions: AutomationConditionDoc;
  cooldownMinutes: number;
  configurationValid: boolean;
  actionType: ActionType;
  actionPayload: Record<string, unknown>;
  approvalMode: AutomationApprovalMode;
  enabled: boolean;
  createdBy: string | null;
  authorizedBy: string | null;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  definitionVersion: string;
}

interface AutomationRow extends Record<string, unknown> {
  id: string;
  business_id: string;
  location_id: string | null;
  project_id: string | null;
  name: string;
  trigger_kind: string;
  event_kind: string | null;
  schedule_hour: number | null;
  schedule_weekday: number | null;
  conditions: unknown;
  action_type: string;
  action_payload: Record<string, unknown>;
  approval_mode: string;
  enabled: boolean;
  created_by: string | null;
  authorized_by: string | null;
  created_at: Date;
  updated_at: Date;
  last_run_at: Date | null;
  definition_version: string;
}

function toAutomation(row: AutomationRow): Automation {
  // The existing JSONB is the only versioned settings storage for a rule.
  // Keep runtime metadata out of the public/validation condition document.
  const stored = row.conditions;
  const settings = stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored as Record<string, unknown> : null;
  const { cooldownMinutes: rawCooldown, ...doc } = settings ?? {};
  const validated = validateAutomationConditions(settings ? doc : stored);
  const cooldown = automationCooldownMinutes(rawCooldown, row.trigger_kind);
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    projectId: row.project_id,
    name: row.name,
    triggerKind: row.trigger_kind as AutomationTriggerKind,
    eventKind: row.event_kind as AutomationEventKind | null,
    scheduleHour: row.schedule_hour,
    scheduleWeekday: row.schedule_weekday,
    conditions: validated.ok ? validated.conditions : {},
    cooldownMinutes: cooldown ?? (automationCooldownMinutes(undefined, row.trigger_kind) ?? 0),
    configurationValid: validated.ok && cooldown !== null,
    actionType: row.action_type as ActionType,
    actionPayload: row.action_payload ?? {},
    approvalMode: row.approval_mode as AutomationApprovalMode,
    enabled: row.enabled,
    createdBy: row.created_by,
    authorizedBy: row.authorized_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastRunAt: row.last_run_at ? row.last_run_at.toISOString() : null,
    definitionVersion: row.definition_version,
  };
}

const COLUMNS =
  "id, business_id, location_id, project_id, name, trigger_kind, event_kind, schedule_hour, schedule_weekday, conditions, action_type, action_payload, approval_mode, enabled, created_by, authorized_by, created_at, updated_at, last_run_at, extract(epoch FROM updated_at)::text AS definition_version";

export type AutomationResult =
  | { ok: true; automation: Automation }
  | { ok: false; errors: string[] };

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505";
}

export async function listAutomations(businessId: string): Promise<Automation[]> {
  const { rows } = await query<AutomationRow>(
    `SELECT ${COLUMNS} FROM ai_automations WHERE business_id = $1 ORDER BY created_at DESC`,
    [businessId],
  );
  return rows.map(toAutomation);
}

export async function getAutomation(businessId: string, id: string): Promise<Automation | null> {
  const { rows } = await query<AutomationRow>(
    `SELECT ${COLUMNS} FROM ai_automations WHERE business_id = $1 AND id = $2`,
    [businessId, id],
  );
  return rows[0] ? toAutomation(rows[0]) : null;
}

/**
 * `authorizedBy` is the human whose authority an unattended (`auto`) apply runs
 * under. The route sets it to the acting owner's id for an `auto` automation
 * and refuses `auto` without an owner, mirroring the coworker and autopilot.
 */
async function actorMayUseBusinessFacts(
  businessId: string,
  actor: { userId?: string | null; authorizedBy: string | null; canUseBusinessFacts?: boolean },
): Promise<boolean> {
  if (actor.canUseBusinessFacts !== undefined) return actor.canUseBusinessFacts;
  const actorId = actor.userId ?? actor.authorizedBy;
  // Trusted server/background callers without a member identity are internal.
  if (!actorId) return true;
  const { rows } = await query<{ role: string; is_active: boolean }>(
    `SELECT role, is_active FROM users WHERE business_id = $1 AND id = $2`,
    [businessId, actorId],
  );
  return Boolean(rows[0]?.is_active && rows[0].role === "owner");
}

export async function createAutomation(
  businessId: string,
  input: AutomationInput,
  actor: { userId: string | null; authorizedBy: string | null; canUseBusinessFacts?: boolean },
): Promise<AutomationResult> {
  const validation = validateAutomation(input);
  if (!validation.ok) return validation;
  const v = validation.value;
  if (hasBusinessConditions(v.conditions) && !(await actorMayUseBusinessFacts(businessId, actor))) {
    return { ok: false, errors: ["fact_access_required"] };
  }

  if (v.locationId && !(await locationExistsForBusiness(businessId, v.locationId))) {
    return { ok: false, errors: ["location_not_found"] };
  }
  // A project label, if given, must name a real project of THIS business.
  if (v.projectId && !(await projectExistsForBusiness(businessId, v.projectId))) {
    return { ok: false, errors: ["project_not_found"] };
  }

  try {
    const { rows } = await query<AutomationRow>(
      `INSERT INTO ai_automations
         (business_id, location_id, project_id, name, trigger_kind, event_kind, schedule_hour, schedule_weekday,
          conditions, action_type, action_payload, approval_mode, enabled, created_by, authorized_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13,$14,$15)
       RETURNING ${COLUMNS}`,
      [
        businessId,
        v.locationId,
        v.projectId,
        v.name,
        v.triggerKind,
        v.eventKind,
        v.scheduleHour,
        v.scheduleWeekday,
        JSON.stringify({ ...v.conditions, cooldownMinutes: v.cooldownMinutes }),
        v.actionType,
        JSON.stringify(v.actionPayload),
        v.approvalMode,
        v.enabled,
        actor.userId,
        v.approvalMode === "auto" ? actor.authorizedBy : null,
      ],
    );
    return { ok: true, automation: toAutomation(rows[0]) };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, errors: ["name_taken"] };
    throw error;
  }
}

export async function updateAutomation(
  businessId: string,
  id: string,
  input: AutomationInput,
  actor: { authorizedBy: string | null; canUseBusinessFacts?: boolean },
): Promise<AutomationResult> {
  const validation = validateAutomation(input);
  if (!validation.ok) return validation;
  const v = validation.value;
  if (hasBusinessConditions(v.conditions) && !(await actorMayUseBusinessFacts(businessId, actor))) {
    return { ok: false, errors: ["fact_access_required"] };
  }

  if (v.locationId && !(await locationExistsForBusiness(businessId, v.locationId))) {
    return { ok: false, errors: ["location_not_found"] };
  }
  // A project label, if given, must name a real project of THIS business.
  if (v.projectId && !(await projectExistsForBusiness(businessId, v.projectId))) {
    return { ok: false, errors: ["project_not_found"] };
  }

  try {
    const { rows } = await query<AutomationRow>(
      `UPDATE ai_automations
          SET location_id = $3,
              project_id = $4,
              name = $5,
              trigger_kind = $6,
              event_kind = $7,
              schedule_hour = $8,
              schedule_weekday = $9,
              conditions = $10::jsonb,
              action_type = $11,
              action_payload = $12::jsonb,
              approval_mode = $13,
              enabled = $14,
              authorized_by = $15,
              updated_at = now()
        WHERE business_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
      [
        businessId,
        id,
        v.locationId,
        v.projectId,
        v.name,
        v.triggerKind,
        v.eventKind,
        v.scheduleHour,
        v.scheduleWeekday,
        JSON.stringify({ ...v.conditions, cooldownMinutes: v.cooldownMinutes }),
        v.actionType,
        JSON.stringify(v.actionPayload),
        v.approvalMode,
        v.enabled,
        v.approvalMode === "auto" ? actor.authorizedBy : null,
      ],
    );
    if (!rows[0]) return { ok: false, errors: ["not_found"] };
    return { ok: true, automation: toAutomation(rows[0]) };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, errors: ["name_taken"] };
    throw error;
  }
}

export async function deleteAutomation(businessId: string, id: string): Promise<boolean> {
  const { rowCount } = await query(
    `DELETE FROM ai_automations WHERE business_id = $1 AND id = $2`,
    [businessId, id],
  );
  return (rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Facts + preview
// ---------------------------------------------------------------------------

async function locationExistsForBusiness(businessId: string, locationId: string): Promise<boolean> {
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM locations WHERE business_id = $1 AND is_active AND lower($2) = id::text`,
    [businessId, locationId],
  );
  return rows.length > 0;
}

async function businessTimezone(businessId: string): Promise<string> {
  const { rows } = await query<{ timezone: string | null }>(
    `SELECT timezone FROM locations WHERE business_id = $1 AND is_active ORDER BY created_at LIMIT 1`,
    [businessId],
  );
  return rows[0]?.timezone || DEFAULT_PROACTIVE_TIMEZONE;
}

async function stockValuationTotalRial(businessId: string): Promise<number> {
  const { rows } = await query<{ total: string | null }>(
    `SELECT COALESCE(SUM(valuation), 0)::text AS total
       FROM v_inventory_valuation WHERE business_id = $1`,
    [businessId],
  );
  return Math.trunc(Number(rows[0]?.total ?? 0));
}

function hasBusinessConditions(doc: AutomationConditionDoc): boolean {
  return [...automationConditionFields(doc)].some(isAutomationBusinessFact);
}

// Same stock ledger, threshold and active-item predicate as the proactive
// stock report, counted over all matching items rather than its top-30 sample.
async function lowStockSkuCount(businessId: string, locationId: string | null): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM (
       SELECT i.id FROM inventory_items i
       JOIN locations l ON l.id = i.location_id
       LEFT JOIN stock_movements m ON m.inventory_item_id = i.id AND m.location_id = i.location_id
       WHERE l.business_id = $1 AND ($2::uuid IS NULL OR l.id = $2)
         AND i.is_active AND i.reorder_level IS NOT NULL
       GROUP BY i.id, i.reorder_level HAVING COALESCE(sum(m.quantity), 0) <= i.reorder_level
     ) stock`,
    [businessId, locationId],
  );
  return Number(rows[0]?.count ?? 0);
}

// Same open-and-held definition as listBranches.
async function openOrderCount(businessId: string, locationId: string | null): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM orders o JOIN locations l ON l.id = o.location_id
      WHERE l.business_id = $1 AND ($2::uuid IS NULL OR l.id = $2) AND o.status IN ('open', 'held')`,
    [businessId, locationId],
  );
  return Number(rows[0]?.count ?? 0);
}

// The messaging collector's unanswered-thread predicate without its sample cap.
async function unansweredInquiryCount(businessId: string): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM crm_conversations c
      WHERE c.business_id = $1 AND c.status <> 'resolved' AND c.last_inbound_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM crm_conversation_events e
                     WHERE e.business_id = c.business_id AND e.conversation_id = c.id
                       AND e.direction = 'inbound' AND e.kind = 'message' AND e.occurred_at = c.last_inbound_at)
        AND NOT EXISTS (SELECT 1 FROM crm_conversation_events e
                         WHERE e.business_id = c.business_id AND e.conversation_id = c.id
                           AND e.direction = 'outbound' AND e.kind = 'message' AND e.occurred_at >= c.last_inbound_at
                           AND e.delivery_state IN ('sent', 'delivered', 'read'))`,
    [businessId],
  );
  return Number(rows[0]?.count ?? 0);
}

/** Read only the reports needed by this rule. Aged-balance counts use the
 * reports' 31+ day buckets, not an assumed invoice due-date column. */
export async function gatherAutomationFacts(
  businessId: string,
  now: Date = new Date(),
  fields: ReadonlySet<AutomationField> = new Set(AUTOMATION_FIELDS),
  locationId: string | null = null,
): Promise<AutomationFacts> {
  const [ar, ap, valuation, timezone, stock, orders, inquiries, sync] = await Promise.all([
    (fields.has("receivableTotalRial") || fields.has("receivableAgedCustomerCount")) ? getArAging(businessId) : null,
    (fields.has("payableTotalRial") || fields.has("payableAgedSupplierCount")) ? getApAging(businessId) : null,
    fields.has("stockValuationRial") ? stockValuationTotalRial(businessId) : null,
    (fields.has("weekday") || fields.has("hour")) ? businessTimezone(businessId) : null,
    fields.has("lowStockSkuCount") ? lowStockSkuCount(businessId, locationId) : null,
    fields.has("openOrderCount") ? openOrderCount(businessId, locationId) : null,
    fields.has("unansweredInquiryCount") ? unansweredInquiryCount(businessId) : null,
    fields.has("failedWebsiteSyncCount") ? summarizeWebsiteQueue(businessId) : null,
  ]);
  const facts: AutomationFacts = {};
  if (ar && fields.has("receivableTotalRial")) facts.receivableTotalRial = Math.trunc(ar.totals.total);
  if (ar && fields.has("receivableAgedCustomerCount")) {
    facts.receivableAgedCustomerCount = ar.rows.filter((row) => row.customerId !== UNKNOWN_CUSTOMER_KEY &&
      (row.d31_60 > 0 || row.d61_90 > 0 || row.over90 > 0)).length;
  }
  if (ap && fields.has("payableTotalRial")) facts.payableTotalRial = Math.trunc(ap.totals.total);
  if (ap && fields.has("payableAgedSupplierCount")) {
    facts.payableAgedSupplierCount = new Set(ap.rows.filter((row) => row.supplierId !== UNKNOWN_SUPPLIER_KEY &&
      (row.d31_60 > 0 || row.d61_90 > 0 || row.over90 > 0)).map((row) => row.supplierId)).size;
  }
  if (timezone !== null) {
    const clock = localBusinessClock(now, timezone);
    if (fields.has("weekday")) facts.weekday = clock.weekday;
    if (fields.has("hour")) facts.hour = clock.hour;
  }
  if (valuation !== null) facts.stockValuationRial = valuation;
  if (stock !== null) facts.lowStockSkuCount = stock;
  if (orders !== null) facts.openOrderCount = orders;
  if (inquiries !== null) facts.unansweredInquiryCount = inquiries;
  if (sync !== null) facts.failedWebsiteSyncCount = sync.failed + sync.dead;
  return facts;
}

export type AutomationPreviewBlocker = "automation_disabled" | "unknown_action" | "invalid_configuration" |
  "fact_access_required" | "conditions_not_met" | "schedule_not_due" | "waiting_for_event" |
  "already_claimed" | "cooldown_active";

export interface AutomationPreview {
  facts: AutomationFacts;
  conditionsMet: boolean;
  evaluation: ReturnType<typeof explainAutomationConditions>;
  wouldFire: boolean;
  blockedBy: AutomationPreviewBlocker | null;
  cooldownMinutes: number;
  actionType: ActionType;
  actionPayload: Record<string, unknown>;
}

async function previewTriggerBlocker(
  businessId: string, automation: Automation, now: Date,
): Promise<AutomationPreviewBlocker | null> {
  if (automation.triggerKind === "event") {
    const { rows } = await query<{ ready: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM ai_coworker_events e
          WHERE e.business_id = $1 AND e.processed_at IS NULL AND e.kind = $3
            AND ($4::uuid IS NULL OR e.location_id = $4)
            AND (e.location_id IS NULL OR EXISTS (SELECT 1 FROM locations l
                  WHERE l.business_id = e.business_id AND l.id = e.location_id))
            AND NOT EXISTS (SELECT 1 FROM ai_automation_runs r
                  WHERE r.business_id = e.business_id AND r.automation_id = $2
                    AND r.dedupe_key = 'event:' || e.id::text)
       ) AS ready`,
      [businessId, automation.id, automation.eventKind, automation.locationId],
    );
    if (!rows[0]?.ready) return "waiting_for_event";
  } else if (automation.triggerKind === "schedule") {
    const clock = localBusinessClock(now, await businessTimezone(businessId));
    const key = scheduleDedupeKeyIfDue(automation, clock);
    if (!key) return "schedule_not_due";
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM ai_automation_runs WHERE business_id = $1 AND automation_id = $2 AND dedupe_key = $3`,
      [businessId, automation.id, key],
    );
    if (rows.length) return "already_claimed";
  }
  return await hasActiveCooldown(businessId, automation) ? "cooldown_active" : null;
}

/**
 * A dry run: gather the current facts, evaluate the automation's conditions and
 * report whether it WOULD propose its action right now — without proposing
 * anything. This is how the editor answers "would this fire today?".
 */
export async function previewAutomation(
  businessId: string,
  id: string,
  now: Date = new Date(),
  canUseBusinessFacts = false,
): Promise<AutomationPreview | null> {
  const automation = await getAutomation(businessId, id);
  if (!automation) return null;
  const canRead = canUseBusinessFacts || !hasBusinessConditions(automation.conditions);
  const facts = canRead && automation.configurationValid ? await gatherAutomationFacts(
    businessId, now, automationConditionFields(automation.conditions), automation.locationId,
  ) : {};
  const evaluation = explainAutomationConditions(automation.conditions, facts);
  const conditionsMet = canRead && automation.configurationValid && evaluation.conditionsMet;
  const blockedBy: AutomationPreviewBlocker | null = !canRead ? "fact_access_required"
    : !automation.enabled ? "automation_disabled"
    : !isKnownAction(automation.actionType) || ACTION_CATALOG[automation.actionType].coworkerOnly ? "unknown_action"
    : !automation.configurationValid ? "invalid_configuration"
    : !conditionsMet ? "conditions_not_met"
    : await previewTriggerBlocker(businessId, automation, now);
  return {
    facts,
    conditionsMet,
    evaluation: { ...evaluation, conditionsMet },
    wouldFire: blockedBy === null,
    blockedBy,
    cooldownMinutes: automation.cooldownMinutes,
    actionType: automation.actionType,
    actionPayload: automation.actionPayload,
  };
}

// ---------------------------------------------------------------------------
// Firing — turning a stored automation into a proposal on the same guarded path
// ---------------------------------------------------------------------------
//
// An automation is configuration; firing it must open NO new mutation surface.
// So firing reuses, without exception, the machinery the coworker and autopilot
// already use:
//   * `evaluateUnattendedAction` — the ONE named ceiling. An `auto` automation
//     still passes through the owner's per-category caps; an over-cap payload
//     is HELD for a human, not dropped and not forced through.
//   * `AUTOPILOT_EXECUTORS` — the same role-guarded executor a chat apply runs.
//   * `ai_action_audit` (source = 'automation') — the same history.
//   * `autopilotAmountContext` — caps are measured against DB-read numbers, not
//     the automation's own stored payload.
// The only thing the automation adds is the typed CONDITION deciding WHETHER to
// propose at all, evaluated against the same facts `previewAutomation` shows.

export type AutomationRunOutcome = "applied" | "pending_approval" | "skipped" | "failed";

export interface FireAutomationResult {
  runId: string;
  outcome: AutomationRunOutcome;
}

async function hasActiveCooldown(businessId: string, automation: Automation): Promise<boolean> {
  if (automation.cooldownMinutes === 0) return false;
  const { rows } = await query<{ active: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM ai_automation_runs
       WHERE business_id = $1 AND automation_id = $2
         AND created_at > statement_timestamp() - $3::int * interval '1 minute'
         AND error IS DISTINCT FROM 'cooldown_active') AS active`,
    [businessId, automation.id, automation.cooldownMinutes],
  );
  return rows[0]?.active === true;
}

type RunClaim = { ok: true; runId: string } |
  { ok: false; reason: "duplicate" | "cooldown_active" | "automation_changed" };

interface FireAutomationInput {
  businessId: string;
  automation: Automation;
  triggerSource: AutomationTriggerKind;
  dedupeKey: string;
  now?: Date;
}

/** A row lock serializes snapshot verification, dedupe and cooldown across
 * processes. The UNIQUE (automation_id, dedupe_key) constraint remains the
 * final idempotency guard; execution happens only after commit. */
async function claimAutomationRun(input: FireAutomationInput): Promise<RunClaim> {
  const { automation, businessId, triggerSource, dedupeKey } = input;
  const scope = getTenantScope();
  if (automation.businessId !== businessId || !automation.enabled || !automation.configurationValid ||
      (scope.kind === "business" && scope.businessId !== businessId)) {
    return { ok: false, reason: "automation_changed" };
  }
  return withTenantTransaction<RunClaim>(businessId, async () => {
    const locked = await query<{
      location_id: string | null; approval_mode: string; action_type: string;
      same_payload: boolean; same_version: boolean; active_location: boolean;
      same_rule: boolean; authorizer_is_owner: boolean;
    }>(
      `SELECT a.location_id, a.approval_mode, a.action_type,
              a.action_payload = $3::jsonb AS same_payload,
              extract(epoch FROM a.updated_at)::text = $4 AS same_version,
              a.location_id IS NOT DISTINCT FROM $5::uuid AS same_rule,
              (a.location_id IS NULL OR EXISTS (
                SELECT 1 FROM locations l
                 WHERE l.business_id = a.business_id AND l.id = a.location_id AND l.is_active
              )) AS active_location,
              EXISTS (
                SELECT 1 FROM users u
                 WHERE u.business_id = a.business_id AND u.id = a.authorized_by
                   AND u.is_active AND u.role = 'owner'
              ) AS authorizer_is_owner
         FROM ai_automations a
        WHERE a.business_id = $1 AND a.id = $2 AND a.enabled
        FOR UPDATE`,
      [businessId, automation.id, JSON.stringify(automation.actionPayload),
       automation.definitionVersion, automation.locationId],
    );
    const current = locked.rows[0];
    if (!current || !current.same_version || !current.same_payload ||
        !current.active_location || !current.same_rule ||
        current.location_id !== automation.locationId ||
        current.approval_mode !== automation.approvalMode ||
        current.action_type !== automation.actionType ||
        (automation.approvalMode === "auto" && (!automation.authorizedBy || !current.authorizer_is_owner))) {
      return { ok: false, reason: "automation_changed" };
    }

    // Replay wins over cooldown: a retried manual request must read its
    // original outcome instead of being misreported as throttled.
    const prior = await query<{ id: string }>(
      `SELECT id FROM ai_automation_runs
        WHERE business_id = $1 AND automation_id = $2 AND dedupe_key = $3`,
      [businessId, automation.id, dedupeKey],
    );
    if (prior.rows.length) return { ok: false, reason: "duplicate" };

    const cooling = await hasActiveCooldown(businessId, automation);
    // A manual retry keeps its request key and may retry after the window;
    // automatic triggers persist a skipped claim so a noisy source stays quiet.
    if (cooling && triggerSource === "manual") return { ok: false, reason: "cooldown_active" };
    const { rows } = await query<{ id: string }>(
      `INSERT INTO ai_automation_runs
         (business_id, automation_id, location_id, trigger_source, dedupe_key, status, error, created_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, 'skipped', $6, statement_timestamp(),
               CASE WHEN $6::text IS NOT NULL THEN statement_timestamp() END)
       ON CONFLICT (automation_id, dedupe_key) DO NOTHING
       RETURNING id`,
      [businessId, automation.id, automation.locationId, triggerSource, dedupeKey,
       cooling ? "cooldown_active" : null],
    );
    // A throttled firing is durably recorded as skipped without evaluating
    // facts or proposing anything, and does not extend the cooldown window.
    if (!rows[0]) return { ok: false, reason: "duplicate" };
    if (cooling) return { ok: false, reason: "cooldown_active" };
    return { ok: true, runId: rows[0].id };
  }, scope.kind === "business" ? { locationId: scope.locationId, userId: scope.userId } : {});
}

async function userName(businessId: string, userId: string | null): Promise<string> {
  if (!userId) return "نامشخص";
  const { rows } = await query<{ full_name: string | null }>(
    `SELECT full_name FROM users WHERE id = $1 AND business_id = $2`,
    [userId, businessId],
  );
  return rows[0]?.full_name?.trim() || "نامشخص";
}

/**
 * How many actions in this category have already been applied unattended today,
 * across ALL three unattended features. An automation shares the daily counter
 * with autopilot and the coworker on purpose: "money: at most 3 unattended
 * writes a day" is a statement about the business, not about one feature.
 */
async function appliedTodayInCategory(businessId: string, category: AutopilotCategory): Promise<number> {
  const { rows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM ai_action_audit
      WHERE business_id = $1 AND source IN ('autopilot', 'coworker', 'automation')
        AND autopilot_category = $2 AND status IN ('applied', 'reverted')
        AND created_at >= now() - interval '24 hours'`,
    [businessId, category],
  );
  return Number(rows[0]?.count ?? 0);
}

async function finishAutomationRun(input: {
  businessId: string;
  runId: string;
  status: AutomationRunOutcome;
  conditionsMet: boolean;
  actionType: ActionType | null;
  auditId: string | null;
  facts: AutomationFacts | null;
  summary: string;
  error?: string | null;
}): Promise<void> {
  await query(
    `UPDATE ai_automation_runs
        SET status = $3, conditions_met = $4, action_type = $5, audit_id = $6,
            facts = $7::jsonb, summary = $8, error = $9, finished_at = now()
      WHERE id = $1 AND business_id = $2`,
    [
      input.runId,
      input.businessId,
      input.status,
      input.conditionsMet,
      input.actionType,
      input.auditId,
      input.facts === null ? null : JSON.stringify(compactProactiveFacts(input.facts)),
      input.summary.slice(0, 2_000),
      input.error?.slice(0, 500) ?? null,
    ],
  );
}

/**
 * One firing of one automation, after its run has been claimed: gather the
 * facts, evaluate the conditions, and — only if they hold — record the action
 * as a proposal and either apply it (when the shared ceiling admits an `auto`
 * automation) or leave it pending for a human.
 *
 * Split from the tick so an integration test can drive it directly with a real
 * automation and a real database, no scheduler and no provider involved — the
 * guardrail equivalence with autopilot is exactly what must be proven.
 */
async function executeAutomationRun(input: {
  businessId: string;
  automation: Automation;
  runId: string;
  now: Date;
}): Promise<AutomationRunOutcome> {
  const { businessId, automation, runId, now } = input;
  try {
    // Stored rules can predate an action retirement. Preserve their history,
    // but do not generate a new audit proposal for an unavailable verb.
    if (!isKnownAction(automation.actionType)) {
      await finishAutomationRun({
        businessId, runId, status: "failed", conditionsMet: false,
        actionType: automation.actionType, auditId: null, facts: null,
        summary: `«${automation.name}»: این نوع اقدام دیگر قابل اجرا نیست.`,
        error: "unknown_action",
      });
      return "failed";
    }

    if (ACTION_CATALOG[automation.actionType].coworkerOnly || !automation.configurationValid) {
      await finishAutomationRun({
        businessId, runId, status: "failed", conditionsMet: false,
        actionType: automation.actionType, auditId: null, facts: null,
        summary: `«${automation.name}»: پیکربندی این اتوماسیون معتبر نیست.`,
        error: "invalid_configuration",
      });
      return "failed";
    }

    const facts = await gatherAutomationFacts(
      businessId, now, automationConditionFields(automation.conditions), automation.locationId,
    );
    const conditionsMet = evaluateConditions(automation.conditions, facts);

    if (!conditionsMet) {
      // A run that legitimately had nothing to do is 'skipped', not 'failed'.
      await finishAutomationRun({
        businessId, runId, status: "skipped", conditionsMet: false,
        actionType: null, auditId: null, facts,
        summary: `«${automation.name}»: شرط‌ها برقرار نبود؛ اقدامی انجام نشد.`,
      });
      return "skipped";
    }

    const proposal: ProposedAction = {
      type: automation.actionType,
      title: automation.name,
      summary: `اتوماسیون «${automation.name}»`,
      payload: automation.actionPayload,
    };
    const meta = ACTION_CATALOG[automation.actionType];
    const category = meta?.autopilotCategory ?? null;

    // Every firing is recorded in the shared audit trail, tagged 'automation',
    // exactly as a chat, autopilot or coworker write is — one history, five
    // authors.
    const authorizedByName = await userName(businessId, automation.authorizedBy);
    const auditId = await createAiActionAudit({
      businessId,
      actorUserId: automation.authorizedBy ?? "automation",
      actorName: `اتوماسیون (مجوز: ${authorizedByName})`,
      prompt: `اتوماسیون «${automation.name}»`,
      proposal,
    });
    await query(
      `UPDATE ai_action_audit SET source = 'automation', autopilot_category = $3
        WHERE id = $1 AND business_id = $2`,
      [auditId, businessId, category],
    );

    // The shared ceiling — the identical gate autopilot and the coworker use.
    const settings = await getAutopilotSettings(businessId);
    const decision = evaluateUnattendedAction({
      meta,
      payload: proposal.payload,
      approvalMode: automation.approvalMode,
      hasAuthorizer: Boolean(automation.authorizedBy),
      setting: category ? settings[category] ?? null : null,
      appliedTodayInCategory: category ? await appliedTodayInCategory(businessId, category) : 0,
      context: await autopilotAmountContext(businessId, proposal),
    });

    if (decision.decision === "needs_confirmation") {
      // Held for a human: the audit row stays 'proposed' and shows in the hub
      // as an ordinary clickable proposal, with the reason attached — never
      // dropped, never forced through.
      await query(
        `UPDATE ai_action_audit SET deferred_reason = $3
          WHERE id = $1 AND business_id = $2 AND status = 'proposed'`,
        [auditId, businessId, decision.reasonCode],
      );
      await finishAutomationRun({
        businessId, runId, status: "pending_approval", conditionsMet: true,
        actionType: automation.actionType, auditId, facts,
        summary: `«${automation.name}»: ${decision.reasonFa}`,
      });
      await recordNotification({
        businessId,
        locationId: automation.locationId,
        eventKey: "ai.automation.pending",
        severity: "important",
        title: `اتوماسیون «${automation.name}»: در انتظار تأیید شما`,
        body: decision.reasonFa,
        url: "/dashboard",
        dedupeKey: notificationDedupeKey("ai.automation.pending", runId),
        payload: { runId, automationId: automation.id },
      });
      return "pending_approval";
    }

    // auto_apply — through the same role-guarded executor a chat apply uses.
    if (!meta?.executor) {
      await query(
        `UPDATE ai_action_audit SET status = 'failed', result = $3::jsonb
          WHERE id = $1 AND business_id = $2 AND status = 'proposed'`,
        [auditId, businessId, JSON.stringify({ error: "automation_executor_missing" })],
      );
      await finishAutomationRun({
        businessId, runId, status: "failed", conditionsMet: true,
        actionType: automation.actionType, auditId, facts,
        summary: `«${automation.name}»: اجراکنندهٔ این اقدام موجود نیست.`,
        error: "automation_executor_missing",
      });
      return "failed";
    }

    const serviceGate = await aiActionServiceGate(businessId, automation.actionType);
    if (!serviceGate.allowed) {
      const summary =
        serviceGate.error === "service_disabled" || serviceGate.error === "workspace_not_available"
          ? `«${automation.name}»: سرویس مقصد غیرفعال است؛ اقدام برای تأیید دستی نگه داشته شد.`
          : `«${automation.name}»: بررسی سرویس مقصد در دسترس نیست؛ اقدام برای تلاش دوباره نگه داشته شد.`;
      await query(
        `UPDATE ai_action_audit SET deferred_reason = $3
          WHERE id = $1 AND business_id = $2 AND status = 'proposed'`,
        [auditId, businessId, serviceGate.error],
      );
      await finishAutomationRun({
        businessId, runId, status: "pending_approval", conditionsMet: true,
        actionType: automation.actionType, auditId, facts, summary,
      });
      return "pending_approval";
    }

    const result = await runAiExecutor({
      actionType: automation.actionType as ActionType,
      businessId,
      authorizedByUserId: automation.authorizedBy,
      payload: proposal.payload,
      auditId,
    });
    await query(
      `UPDATE ai_action_audit
          SET status = $3, result = $4::jsonb, prior_state = $5::jsonb,
              applied_at = CASE WHEN $3 = 'applied' THEN now() ELSE applied_at END
        WHERE id = $1 AND business_id = $2 AND status = 'proposed'`,
      [
        auditId,
        businessId,
        result.ok ? "applied" : "failed",
        JSON.stringify(compactProactiveFacts(result.result)),
        result.priorState === undefined ? null : JSON.stringify(compactProactiveFacts(result.priorState)),
      ],
    );

    if (result.ok) {
      await finishAutomationRun({
        businessId, runId, status: "applied", conditionsMet: true,
        actionType: automation.actionType, auditId, facts,
        summary: `«${automation.name}»: اقدام به‌صورت خودکار ثبت شد.`,
      });
      return "applied";
    }

    await finishAutomationRun({
      businessId, runId, status: "failed", conditionsMet: true,
      actionType: automation.actionType, auditId, facts,
      summary: `«${automation.name}»: اجرای اقدام ناموفق بود.`,
      error: result.errorCode ?? "execution_failed",
    });
    await recordNotification({
      businessId,
      locationId: automation.locationId,
      eventKey: "ai.automation.failed",
      severity: "important",
      title: `اتوماسیون «${automation.name}»: اجرا ناموفق بود`,
      body: result.errorCode ?? "execution_failed",
      url: "/dashboard",
      dedupeKey: notificationDedupeKey("ai.automation.failed", runId),
      payload: { runId, automationId: automation.id },
    });
    return "failed";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`automation ${automation.id} failed:`, message);
    await finishAutomationRun({
      businessId, runId, status: "failed", conditionsMet: false,
      actionType: automation.actionType, auditId: null, facts: null,
      summary: `«${automation.name}»: اجرای این اتوماسیون ناموفق بود.`,
      error: message,
    });
    await recordNotification({
      businessId,
      locationId: automation.locationId,
      eventKey: "ai.automation.failed",
      severity: "important",
      title: `اتوماسیون «${automation.name}»: اجرا ناموفق بود`,
      body: message.slice(0, 200),
      url: "/dashboard",
      dedupeKey: notificationDedupeKey("ai.automation.failed", runId),
      payload: { runId, automationId: automation.id },
    });
    return "failed";
  } finally {
    await query(`UPDATE ai_automations SET last_run_at = now() WHERE business_id = $1 AND id = $2`, [
      businessId,
      automation.id,
    ]);
  }
}

async function attemptAutomationFire(input: FireAutomationInput): Promise<
  { ok: true; run: FireAutomationResult } | Extract<RunClaim, { ok: false }>
> {
  const claim = await claimAutomationRun(input);
  if (!claim.ok) return claim;
  const outcome = await executeAutomationRun({
    businessId: input.businessId,
    automation: input.automation,
    runId: claim.runId,
    now: input.now ?? new Date(),
  });
  return { ok: true, run: { runId: claim.runId, outcome } };
}

/** Fire one automation now. A replay, a stale snapshot, or cooldown is a no-op. */
export async function fireAutomation(input: FireAutomationInput): Promise<FireAutomationResult | null> {
  const result = await attemptAutomationFire(input);
  return result.ok ? result.run : null;
}

/**
 * Run an owner's manual automation once, right now. The dedupe key is the
 * instant, so two rapid taps still produce two runs (a manual "run again" is a
 * deliberate act), but a retried request with the same instant does not.
 */
export async function runAutomationNow(
  businessId: string,
  id: string,
  now: Date = new Date(),
): Promise<FireAutomationResult | null> {
  const automation = await getAutomation(businessId, id);
  if (!automation || !automation.enabled) return null;
  return fireAutomation({
    businessId,
    automation,
    triggerSource: "manual",
    dedupeKey: dedupeKeyForManual(now),
    now,
  });
}

type ManualRun =
  | { ok: true; run: { runId: string; outcome: AutomationRunOutcome | "running" } }
  | { ok: false; error: "not_found" | "automation_disabled" | "owner_required" |
      "fact_access_required" | "cooldown_active" | "automation_changed" };

/** Runs the exact automation snapshot whose approval mode the member may trigger. */
export async function runAutomationForMember(input: {
  businessId: string;
  automationId: string;
  actorUserId: string;
  isOwner: boolean;
  requestKey: string | null;
}): Promise<ManualRun> {
  const automation = await getAutomation(input.businessId, input.automationId);
  if (!automation) return { ok: false, error: "not_found" };
  if (!automation.enabled) return { ok: false, error: "automation_disabled" };
  if (automation.approvalMode === "auto" && !input.isOwner) {
    return { ok: false, error: "owner_required" };
  }
  if (!input.isOwner && hasBusinessConditions(automation.conditions)) {
    return { ok: false, error: "fact_access_required" };
  }

  const now = new Date();
  const dedupeKey = input.requestKey
    ? `manual-request:${input.actorUserId}:${input.requestKey}`
    : dedupeKeyForManual(now);
  const result = await attemptAutomationFire({
    businessId: input.businessId, automation, triggerSource: "manual", dedupeKey, now,
  });
  if (result.ok) return { ok: true, run: result.run };
  if (result.reason === "automation_changed") return { ok: false, error: result.reason };
  if (result.reason === "cooldown_active") return { ok: false, error: result.reason };

  // The existing unique run claim already has an owner. Never execute it again
  // or report its initial database status as a completed outcome.
  const { rows } = await query<{ id: string; status: AutomationRunOutcome; finished_at: Date | null }>(
    `SELECT id, status, finished_at FROM ai_automation_runs
      WHERE business_id = $1 AND automation_id = $2 AND dedupe_key = $3`,
    [input.businessId, input.automationId, dedupeKey],
  );
  const prior = rows[0];
  return prior
    ? { ok: true, run: { runId: prior.id, outcome: prior.finished_at ? prior.status : "running" } }
    : { ok: false, error: "not_found" };
}

export interface AutomationEventTrigger {
  eventId: string;
  kind: AutomationEventKind;
  locationId: string | null;
  occurredAt?: Date;
}

/** Safe hook for an enqueuer that already persisted a coworker event. The
 * event id is the idempotency key; cooldown is claimed atomically per rule. */
export async function fireEventAutomations(
  businessId: string,
  event: AutomationEventTrigger,
): Promise<number> {
  if (!(await isFeatureEnabled(businessId, "ai_assistant"))) return 0;
  if (event.locationId !== null) {
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM locations WHERE business_id = $1 AND id = $2 AND is_active`,
      [businessId, event.locationId],
    );
    if (!rows.length) return 0;
  }
  const { rows: events } = await query<{ id: string }>(
    `SELECT id FROM ai_coworker_events
      WHERE business_id = $1 AND id = $2 AND kind = $3 AND processed_at IS NULL
        AND location_id IS NOT DISTINCT FROM $4::uuid`,
    [businessId, event.eventId, event.kind, event.locationId],
  );
  if (!events.length) return 0;
  const candidates = (await listAutomations(businessId)).filter((automation) =>
    automation.enabled && automation.triggerKind === "event" &&
    automation.eventKind === event.kind &&
    (automation.locationId === null || automation.locationId === event.locationId));
  let claimed = 0;
  for (const automation of candidates) {
    const result = await fireAutomation({
      businessId, automation, triggerSource: "event",
      dedupeKey: dedupeKeyForEvent(event.eventId),
      now: event.occurredAt ?? new Date(),
    });
    if (result) claimed += 1;
  }
  return claimed;
}

/**
 * The tick for one business, riding the proactive enumeration exactly as the
 * coworker and autopilot do (one tenant walk, not three). Fires every enabled
 * SCHEDULE automation that is due this local business day, and every enabled
 * EVENT automation matching an unprocessed coworker event.
 *
 * It deliberately does NOT mark events processed: the coworker tick owns that
 * (`markEventsProcessed`, in the same business pass). So this tick must run
 * BEFORE the coworker in `runBusinessProactiveJobs`, while the lifecycle events
 * are still unprocessed — the two features read the same rows, and the coworker
 * clears them afterwards. Idempotency across ticks is the per-event run claim
 * (`event:<id>`), not the processed flag.
 */
export async function runAutomationsTick(
  businessId: string,
  clock: LocalBusinessClock,
  now: Date = new Date(),
): Promise<number> {
  if (!(await isFeatureEnabled(businessId, "ai_assistant"))) return 0;

  const automations = (await listAutomations(businessId)).filter((a) => a.enabled);
  if (automations.length === 0) return 0;

  let fired = 0;

  // Scheduled: due once per local business day from its hour onwards.
  for (const automation of automations.filter((a) => a.triggerKind === "schedule")) {
    const baseKey = scheduleDedupeKeyIfDue(
      {
        triggerKind: "schedule",
        scheduleHour: automation.scheduleHour,
        scheduleWeekday: automation.scheduleWeekday,
        enabled: true,
      },
      clock,
    );
    if (!baseKey) continue;
    const result = await fireAutomation({
      businessId, automation, triggerSource: "schedule", dedupeKey: baseKey, now,
    });
    if (result) fired += 1;
  }

  // Event: match unprocessed coworker lifecycle events (shift_open/close,
  // day_close). Read-only here — the coworker tick clears the queue.
  const eventAutomations = automations.filter((a) => a.triggerKind === "event");
  if (eventAutomations.length > 0) {
    const { rows: events } = await query<{ id: string; location_id: string | null; kind: string }>(
      `SELECT id, location_id, kind FROM ai_coworker_events
        WHERE business_id = $1 AND processed_at IS NULL
        ORDER BY occurred_at LIMIT 100`,
      [businessId],
    );
    for (const event of events) {
      for (const automation of eventAutomations) {
        if (automation.eventKind !== event.kind) continue;
        if (automation.locationId !== null && automation.locationId !== event.location_id) continue;
        const result = await fireAutomation({
          businessId, automation, triggerSource: "event",
          dedupeKey: dedupeKeyForEvent(event.id), now,
        });
        if (result) fired += 1;
      }
    }
  }

  return fired;
}
