/**
 * Issue #1673 — the per-plan backup-policy console read, shared by the route
 * and the platform MCP tool so both answer from the same fleet policy, plan
 * catalogue and policy rows.
 */
import { query, withoutTenantScope } from "./db";
import { listBackupPlanPolicies, type BackupPlanPolicyValues } from "./tenant-backup-plan-policy";
import { resolveTenantBackupPolicy, type TenantBackupPolicy } from "./tenant-backup-storage";

export interface TenantBackupPlanPolicyOverview {
  fleet: TenantBackupPolicy;
  plans: { planKey: string; name: string; policy: BackupPlanPolicyValues | null }[];
  policies: Record<string, BackupPlanPolicyValues>;
}

export async function readTenantBackupPlanPolicyOverview(): Promise<TenantBackupPlanPolicyOverview> {
  const [policies, fleet, plans] = await Promise.all([
    listBackupPlanPolicies(),
    resolveTenantBackupPolicy(),
    withoutTenantScope("tenant-backup-plan-policy", async () => {
      const { rows } = await query<{ key: string; name: string }>(
        `SELECT key, name FROM billing_plans ORDER BY sort_order, key`,
        [],
      );
      return rows;
    }).catch(() => [] as { key: string; name: string }[]),
  ]);

  return {
    fleet,
    // Every plan in the catalogue, with its policy when it has one. A plan with
    // no row is listed too: "this plan inherits everything" is an answer an
    // operator needs, and leaving it out would make the set look complete when
    // the important question is which plans were never decided.
    plans: plans.map((plan) => ({
      planKey: plan.key,
      name: plan.name,
      policy: policies[plan.key] ?? null,
    })),
    // A policy row whose plan has since been deleted cannot exist (the FK is
    // ON DELETE CASCADE), so this is only ever the catalogue's own set.
    policies,
  };
}
