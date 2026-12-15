/**
 * Issue #1578 / ESH-225 — the audited write for business-type visibility.
 *
 * One call applies a whole bulk edit in one transaction: either every changed
 * type is stored and audited, or none is. The caller already holds
 * `signup.manage`; this module re-checks the one business rule that depends on
 * the *result* — public signup may not be left with zero selectable types while
 * it is open.
 *
 * Only public signup is affected. Nothing here touches `businesses.industry`,
 * an existing tenant, or the platform console's own provisioning path.
 */
import { withoutTenantScopeTransaction } from "../db";
import { platformAudit } from "../platform-auth";
import { ENABLED_INDUSTRIES } from "../industries";
import { loadSignupGate } from "./signup-controls";
import {
  catalogFromRecords,
  parseVisibilityUpdates,
  type SignupIndustryCatalog,
  type VisibilityUpdate,
} from "./signup-industry-policy";
import { readIndustryVisibility } from "./signup-industries";

export type SaveSignupIndustryVisibilityResult =
  | { ok: true; catalog: SignupIndustryCatalog }
  | {
      ok: false;
      error:
        | "no_updates"
        | "unknown_industry"
        | "invalid_visibility"
        | "duplicate_industry"
        | "no_visible_industries";
    };

export async function saveSignupIndustryVisibility(
  input: unknown,
  adminId: string,
): Promise<SaveSignupIndustryVisibilityResult> {
  const parsed = parseVisibilityUpdates(input);
  if (!parsed.ok) return parsed;

  return withoutTenantScopeTransaction("platform", async (client) => {
    // Serialise concurrent bulk edits so the zero-visible rule cannot be
    // evaded by two saves each leaving one type visible at read time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('signup_industry_visibility'))");

    const executor = {
      query: (sql: string, params?: unknown[]) => client.query(sql, params),
    };
    const before = await readIndustryVisibility(executor);

    const resulting = new Map(before.records);
    const changed: Array<{
      update: VisibilityUpdate;
      from: boolean;
      configuredBefore: boolean;
    }> = [];

    for (const update of parsed.updates) {
      const current = before.records.get(update.industry);
      const from = current?.visible ?? true;
      if (from === update.visible) continue;
      changed.push({ update, from, configuredBefore: current !== undefined });
      resulting.set(update.industry, {
        visible: update.visible,
        updatedAt: new Date().toISOString(),
        updatedByName: null,
      });
    }

    if (changed.length === 0) {
      return { ok: true as const, catalog: catalogFromRecords(resulting, before.readable) };
    }

    // "Prevent publishing zero visible types when public type selection is
    // mandatory; allow editing while public signup is globally disabled."
    // The effective gate is the same one the public doors enforce.
    const gate = await loadSignupGate();
    if (gate.enabled) {
      const visible = ENABLED_INDUSTRIES.filter(
        (industry) => resulting.get(industry)?.visible ?? true,
      ).length;
      if (visible === 0) {
        return { ok: false as const, error: "no_visible_industries" as const };
      }
    }

    const changedAt = new Date().toISOString();
    for (const { update } of changed) {
      await client.query(
        `INSERT INTO platform_signup_industry_visibility
           (industry, visible, updated_at, updated_by)
         VALUES ($1, $2, now(), $3)
         ON CONFLICT (industry) DO UPDATE
            SET visible = EXCLUDED.visible,
                updated_at = now(),
                updated_by = EXCLUDED.updated_by`,
        [update.industry, update.visible, adminId],
      );
    }

    // One audit row per changed type, inside the same transaction: the actor,
    // the old and new flag and the instant are one committed fact. A missing
    // stored row is reported as the default (`true`) rather than invented.
    for (const { update, from, configuredBefore } of changed) {
      await platformAudit(
        {
          adminId,
          action: "signup.industry_visibility.update",
          entity: "platform_signup_industry_visibility",
          entityId: update.industry,
          payload: {
            industry: update.industry,
            visible: { from, to: update.visible },
            configuredBefore,
            changedAt,
          },
        },
        client,
      );
    }

    const after = await readIndustryVisibility(executor);
    return { ok: true as const, catalog: catalogFromRecords(after.records, after.readable) };
  });
}
