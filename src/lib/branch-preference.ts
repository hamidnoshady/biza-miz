/**
 * Issue #1573 — the branch a member last chose, remembered per business and
 * user on this device.
 *
 * This is a *preference*, never an authority. It only shortens the post-login
 * picker; the server re-reads the member's live access set on every login and
 * `/api/auth/switch-location` re-checks the membership, the branch assignment
 * and the device's site pairing before it re-issues the session. A remembered
 * id that is no longer reachable is ignored (and forgotten), so a revoked
 * assignment or a deactivated branch can never remain selected.
 *
 * The key includes the account (`businessId:userId`), so two members sharing
 * a till — or two businesses sharing an origin — never inherit each other's
 * choice. `storage` is injected so the decision is unit-testable without a
 * browser; the components pass `window.localStorage`.
 */

export interface BranchPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = "bizamiz:branch:";

export function branchPreferenceKey(account: string): string {
  return `${PREFIX}${account}`;
}

function isLocationId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export function readRememberedBranch(
  storage: BranchPreferenceStorage,
  account: string,
): string | null {
  try {
    const value = storage.getItem(branchPreferenceKey(account));
    return isLocationId(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberBranch(
  storage: BranchPreferenceStorage,
  account: string,
  locationId: string,
): void {
  if (!isLocationId(locationId)) return;
  try {
    storage.setItem(branchPreferenceKey(account), locationId);
  } catch {
    // Storage can be unavailable (private mode, quota). The preference is a
    // shortcut; losing it only means the picker asks again.
  }
}

export function forgetRememberedBranch(
  storage: BranchPreferenceStorage,
  account: string,
): void {
  try {
    storage.removeItem(branchPreferenceKey(account));
  } catch {
    // Same as above.
  }
}

/** The remembered branch, but only while the live access set still contains it. */
export function pickRememberedBranch(
  accessibleIds: readonly string[],
  remembered: string | null,
): string | null {
  return remembered && accessibleIds.includes(remembered) ? remembered : null;
}

export type PostLoginBranchPlan =
  | { kind: "continue" }
  | { kind: "switch"; locationId: string }
  | { kind: "choose" }
  | {
      kind: "blocked";
      reason:
        | "no_accessible_branch"
        | "branch_unresolved"
        | "branch_not_local"
        | "branch_not_accessible";
    };

/**
 * What the post-login step should do, decided before it renders anything.
 *
 *   - one reachable branch → go straight in; there is nothing to choose and
 *     the session already resolves to it;
 *   - more than one, with a still-reachable remembered branch → switch to it
 *     (the server validates that again);
 *   - more than one with no usable memory → show the picker;
 *   - none, or a paired site whose branch is unavailable → explain, never
 *     pick a second branch as a fallback.
 */
export function planPostLoginBranch(input: {
  locations: readonly { id: string }[];
  sitePinned?: boolean;
  siteBranchError?: string | null;
  remembered: string | null;
}): PostLoginBranchPlan {
  if (input.sitePinned && input.siteBranchError) {
    const reason =
      input.siteBranchError === "branch_unresolved" ||
      input.siteBranchError === "branch_not_local" ||
      input.siteBranchError === "branch_not_accessible"
        ? input.siteBranchError
        : "no_accessible_branch";
    return { kind: "blocked", reason };
  }
  if (input.locations.length === 0) {
    return { kind: "blocked", reason: "no_accessible_branch" };
  }
  if (input.locations.length === 1) return { kind: "continue" };
  const remembered = pickRememberedBranch(
    input.locations.map((location) => location.id),
    input.remembered,
  );
  return remembered ? { kind: "switch", locationId: remembered } : { kind: "choose" };
}
