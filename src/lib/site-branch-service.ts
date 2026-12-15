/**
 * Issue #1573 — the database half of "which branch may this site act as".
 *
 * `src/lib/site-branch.ts` owns the decision; this module only reads the two
 * facts it needs. It is deliberately small and has no cache: the pin is read
 * on every branch resolution so that un-pairing, re-pairing or deactivating
 * the paired branch takes effect immediately, exactly like the push guard.
 */
import { query } from "./db";
import { readDeploymentProfile } from "./deployment-mode";
import { deploymentRole } from "./deployment-role";
import { getSetting, SETTING_KEYS } from "./settings";
import { resolveLocalSiteBranch, type SiteBranchResolution } from "./site-branch";
import type { ServerSyncConfig } from "./server-sync-config";

/**
 * Resolve the branch this process is pinned to, if any.
 *
 * Central processes answer `{ paired: false }` without a query: the cloud is
 * not a site and must keep resolving the caller's branch normally. A local
 * Hybrid site reads its stored sync pairing; a Full Offline site reads its
 * Cloud activation record. `localLocationIds` must be every local branch in
 * `created_at` order (the order `businessLocations` returns).
 */
export async function localSiteBranch(
  businessId: string,
  localLocationIds: readonly string[],
): Promise<SiteBranchResolution> {
  const runtimeRole = deploymentRole();
  if (runtimeRole !== "site") return { paired: false };

  const deployment = await readDeploymentProfile(businessId, runtimeRole);
  if (deployment.profile === "cloud") return { paired: false };

  if (deployment.profile === "hybrid") {
    const config = await getSetting<ServerSyncConfig>(businessId, SETTING_KEYS.serverSyncConfig);
    return resolveLocalSiteBranch({
      runtimeRole,
      profile: "hybrid",
      config,
      localLocationIds,
    });
  }

  const { rows } = await query<{ cloud_location_id: string | null }>(
    `SELECT cloud_location_id FROM local_cloud_activations WHERE business_id = $1`,
    [businessId],
  );
  const activation = rows[0];
  return resolveLocalSiteBranch({
    runtimeRole,
    profile: "local",
    enrolled: Boolean(activation),
    cloudLocationId: activation?.cloud_location_id ?? null,
    localLocationIds,
  });
}
