/**
 * Which branch a paired Hybrid / Full-Offline site may act as (issue #1573).
 *
 * A site install is paired to **one** branch, and the cloud says so in three
 * places that are written together by `pairing-apply.ts`:
 *
 *   - `server_sync` config `locationId` — the value the push query already
 *     filters on;
 *   - the local `site_devices.location_id` row;
 *   - the cloud credential the bearer token resolves to, which is what
 *     `/api/server-sync/push` enforces against (`site_location_mismatch`).
 *
 * `repairPairingSnapshot` re-writes the same three together, and
 * `resolveConfigUpdate` carries an existing `locationId` forward, so the id
 * cannot be lost by editing the sync settings. Resolution is therefore not
 * ambiguous: it is one value, set once by pairing.
 *
 * What *is* unsafe is its **absence**. The push query treats a missing
 * `locationId` as "every local branch", so a paired install that somehow lost
 * the value would send its whole queue, and the cloud would refuse the entire
 * request — stalling the branch that was correctly paired too. This guard
 * fails closed before anything leaves the machine, and keeps an unpaired
 * business-wide-token install on its previous behaviour.
 */

export interface SiteBranchConfig {
  siteDeviceId?: string | null;
  locationId?: string | null;
}

/** The three deployment profiles (`src/lib/deployment-mode.ts`). */
export type LocalSiteProfile = "cloud" | "hybrid" | "local";

/**
 * The local branch a site process may act as, decided from the same facts the
 * sync push guard reads — and, for a Full Offline install, from its Cloud
 * activation record.
 *
 * This is the write-side half of #1573. `resolveSiteBranch` above answers
 * "which branch may this site *push*"; this answers "which branch may this
 * site *act* as at all" for orders, payments, shifts, stock and print jobs.
 * The two must agree, so both build on `resolveSiteBranch` for Hybrid.
 *
 * A Full Offline install is enrolled against a Cloud location, but that
 * activation stores the *Cloud's* location id — which is only the same id as a
 * local branch when the install was seeded by pairing. The branch the Cloud
 * bundle actually updates is the local row whose id matches, otherwise the
 * oldest local row (`applyCloudAuthoritativeBusinessBundleLocally`), so that
 * is the rule used here. An unenrolled local install is not tied to a Cloud
 * location at all and keeps its previous behaviour unless it has exactly one
 * branch, in which case pinning it changes nothing.
 */
export interface LocalSiteBranchInput {
  /** `deploymentRole()` — a central server is never pinned. */
  runtimeRole: "central" | "site";
  /** `readDeploymentProfile(...).profile`. */
  profile: LocalSiteProfile;
  /** Hybrid: the stored `server_sync.config`. */
  config?: SiteBranchConfig | null;
  /** Full Offline: whether `local_cloud_activations` has a row for this business. */
  enrolled?: boolean;
  /** Full Offline: that row's `cloud_location_id` (may not name a local branch). */
  cloudLocationId?: string | null;
  /** Every local location id, oldest first (`businessLocations` order). */
  localLocationIds: readonly string[];
}

export function resolveLocalSiteBranch(input: LocalSiteBranchInput): SiteBranchResolution {
  if (input.runtimeRole !== "site" || input.profile === "cloud") return { paired: false };

  if (input.profile === "hybrid") {
    return resolveSiteBranch(input.config ?? null, input.localLocationIds);
  }

  // Full Offline (profile 'local').
  const localIds = input.localLocationIds;
  if (!input.enrolled) {
    return localIds.length === 1
      ? { paired: true, ok: true, locationId: localIds[0] }
      : { paired: false };
  }
  const cloudId = typeof input.cloudLocationId === "string" ? input.cloudLocationId.trim() : "";
  const locationId = cloudId && localIds.includes(cloudId) ? cloudId : localIds[0] ?? null;
  if (!locationId) return { paired: true, ok: false, reason: "branch_unresolved" };
  return { paired: true, ok: true, locationId };
}

export type SiteBranchResolution =
  /** Not a paired site (legacy business-wide token): nothing to enforce here. */
  | { paired: false }
  | { paired: true; ok: true; locationId: string }
  | {
      paired: true;
      ok: false;
      reason: "branch_unresolved" | "branch_not_local";
    };

/**
 * Resolve the branch this site is paired to, against the branches that exist
 * locally. `localLocationIds` is every `locations.id` of the local business.
 */
export function resolveSiteBranch(
  config: SiteBranchConfig | null | undefined,
  localLocationIds: readonly string[],
): SiteBranchResolution {
  if (!config?.siteDeviceId) return { paired: false };
  const locationId = typeof config.locationId === "string" ? config.locationId.trim() : "";
  if (!locationId) return { paired: true, ok: false, reason: "branch_unresolved" };
  if (!localLocationIds.includes(locationId)) {
    return { paired: true, ok: false, reason: "branch_not_local" };
  }
  return { paired: true, ok: true, locationId };
}

/**
 * Whether a queued event may be sent as this site. Only a resolved branch may
 * carry events, and only its own: a paired till is never a second branch's
 * sync origin, whatever the local queue holds.
 */
export function eventAllowedForSiteBranch(
  resolution: SiteBranchResolution,
  locationId: string,
): boolean {
  if (!resolution.paired) return true;
  return resolution.ok && resolution.locationId === locationId;
}

export type SiteBranchSwitchDecision =
  | { ok: true }
  | {
      ok: false;
      error: "site_branch_unresolved";
      reason: "branch_unresolved" | "branch_not_local";
    }
  | { ok: false; error: "site_branch_mismatch"; locationId: string };

/**
 * Whether a branch-switch request may move this session to `targetLocationId`.
 * Kept here so the route and its tests read the same rule the sync guard uses.
 */
export function decideSiteBranchSwitch(
  resolution: SiteBranchResolution,
  targetLocationId: string,
): SiteBranchSwitchDecision {
  if (!resolution.paired) return { ok: true };
  if (!resolution.ok) {
    return { ok: false, error: "site_branch_unresolved", reason: resolution.reason };
  }
  if (resolution.locationId !== targetLocationId) {
    return { ok: false, error: "site_branch_mismatch", locationId: resolution.locationId };
  }
  return { ok: true };
}
