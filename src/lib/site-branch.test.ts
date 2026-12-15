/**
 * #1573 — a paired Hybrid / Full-Offline site is exactly one branch, and its
 * queue may only ever be pushed as that branch. `resolveSiteBranch` is the
 * pure half of the guard `runServerPush` now applies before anything leaves
 * the machine.
 */
import { describe, expect, it } from "vitest";
import {
  decideSiteBranchSwitch,
  eventAllowedForSiteBranch,
  resolveLocalSiteBranch,
  resolveSiteBranch,
} from "./site-branch";

const BRANCH = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("resolveSiteBranch", () => {
  it("leaves an unpaired, business-wide-token install alone", () => {
    expect(resolveSiteBranch({ locationId: BRANCH }, [BRANCH])).toEqual({ paired: false });
    expect(resolveSiteBranch(null, [])).toEqual({ paired: false });
  });

  it("resolves the branch pairing wrote into the sync config", () => {
    expect(resolveSiteBranch({ siteDeviceId: "device-1", locationId: BRANCH }, [OTHER, BRANCH]))
      .toEqual({ paired: true, ok: true, locationId: BRANCH });
  });

  it("fails closed when a paired site has no branch", () => {
    // The old behaviour treated this as "every local branch" and sent the whole
    // queue, which the cloud refused as site_location_mismatch.
    expect(resolveSiteBranch({ siteDeviceId: "device-1", locationId: null }, [BRANCH]))
      .toEqual({ paired: true, ok: false, reason: "branch_unresolved" });
    expect(resolveSiteBranch({ siteDeviceId: "device-1" }, [BRANCH]))
      .toEqual({ paired: true, ok: false, reason: "branch_unresolved" });
    expect(resolveSiteBranch({ siteDeviceId: "device-1", locationId: "   " }, [BRANCH]))
      .toEqual({ paired: true, ok: false, reason: "branch_unresolved" });
  });

  it("refuses a branch that does not exist on this machine", () => {
    expect(resolveSiteBranch({ siteDeviceId: "device-1", locationId: OTHER }, [BRANCH]))
      .toEqual({ paired: true, ok: false, reason: "branch_not_local" });
  });
});

describe("eventAllowedForSiteBranch", () => {
  it("lets only the paired branch's events be pushed", () => {
    const resolved = resolveSiteBranch({ siteDeviceId: "device-1", locationId: BRANCH }, [BRANCH, OTHER]);
    expect(eventAllowedForSiteBranch(resolved, BRANCH)).toBe(true);
    // A second branch's queued sale is never sent under this site's credential.
    expect(eventAllowedForSiteBranch(resolved, OTHER)).toBe(false);
  });

  it("lets nothing through while the branch is unresolved", () => {
    const unresolved = resolveSiteBranch({ siteDeviceId: "device-1", locationId: null }, [BRANCH]);
    expect(eventAllowedForSiteBranch(unresolved, BRANCH)).toBe(false);
  });

  it("does not constrain an install with no site pairing", () => {
    expect(eventAllowedForSiteBranch(resolveSiteBranch(null, []), BRANCH)).toBe(true);
  });
});

describe("resolveLocalSiteBranch", () => {
  it("never pins a central process or a cloud business", () => {
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "central",
        profile: "hybrid",
        config: { siteDeviceId: "device-1", locationId: BRANCH },
        localLocationIds: [BRANCH, OTHER],
      }),
    ).toEqual({ paired: false });
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "cloud",
        config: { siteDeviceId: "device-1", locationId: BRANCH },
        localLocationIds: [BRANCH, OTHER],
      }),
    ).toEqual({ paired: false });
  });

  it("pins a paired Hybrid site to the branch pairing wrote", () => {
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "hybrid",
        config: { siteDeviceId: "device-1", locationId: BRANCH },
        localLocationIds: [OTHER, BRANCH],
      }),
    ).toEqual({ paired: true, ok: true, locationId: BRANCH });
  });

  it("fails closed when a paired Hybrid config lost or misnames its branch", () => {
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "hybrid",
        config: { siteDeviceId: "device-1", locationId: null },
        localLocationIds: [BRANCH],
      }),
    ).toEqual({ paired: true, ok: false, reason: "branch_unresolved" });
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "hybrid",
        config: { siteDeviceId: "device-1", locationId: OTHER },
        localLocationIds: [BRANCH],
      }),
    ).toEqual({ paired: true, ok: false, reason: "branch_not_local" });
  });

  it("leaves an unpaired legacy Hybrid config alone", () => {
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "hybrid",
        config: { locationId: BRANCH },
        localLocationIds: [BRANCH, OTHER],
      }),
    ).toEqual({ paired: false });
  });

  it("pins an enrolled Full Offline install to its bound local branch", () => {
    // The activation stores the Cloud's location id. When pairing seeded the
    // local row it is the same id; otherwise the bundle updates the oldest row.
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "local",
        enrolled: true,
        cloudLocationId: BRANCH,
        localLocationIds: [OTHER, BRANCH],
      }),
    ).toEqual({ paired: true, ok: true, locationId: BRANCH });
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "local",
        enrolled: true,
        cloudLocationId: "33333333-3333-4333-8333-333333333333",
        localLocationIds: [BRANCH, OTHER],
      }),
    ).toEqual({ paired: true, ok: true, locationId: BRANCH });
  });

  it("pins an unenrolled local install only when it has a single branch", () => {
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "local",
        enrolled: false,
        localLocationIds: [BRANCH],
      }),
    ).toEqual({ paired: true, ok: true, locationId: BRANCH });
    expect(
      resolveLocalSiteBranch({
        runtimeRole: "site",
        profile: "local",
        enrolled: false,
        localLocationIds: [BRANCH, OTHER],
      }),
    ).toEqual({ paired: false });
  });
});

describe("decideSiteBranchSwitch", () => {
  const resolution = resolveSiteBranch(
    { siteDeviceId: "device-1", locationId: BRANCH },
    [BRANCH, OTHER],
  );

  it("allows any switch when the process is not a paired site", () => {
    expect(decideSiteBranchSwitch({ paired: false }, OTHER)).toEqual({ ok: true });
  });

  it("refuses a move to another branch with a mismatch", () => {
    expect(decideSiteBranchSwitch(resolution, OTHER)).toEqual({
      ok: false,
      error: "site_branch_mismatch",
      locationId: BRANCH,
    });
  });

  it("allows the paired branch itself", () => {
    expect(decideSiteBranchSwitch(resolution, BRANCH)).toEqual({ ok: true });
  });

  it("refuses every move while the paired branch cannot be resolved", () => {
    const unresolved = resolveSiteBranch(
      { siteDeviceId: "device-1", locationId: null },
      [BRANCH],
    );
    expect(decideSiteBranchSwitch(unresolved, BRANCH)).toEqual({
      ok: false,
      error: "site_branch_unresolved",
      reason: "branch_unresolved",
    });
  });
});
