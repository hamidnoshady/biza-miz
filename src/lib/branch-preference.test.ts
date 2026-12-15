/**
 * #1573 — the post-login branch decision and the remembered preference.
 */
import { describe, expect, it } from "vitest";
import {
  branchPreferenceKey,
  forgetRememberedBranch,
  pickRememberedBranch,
  planPostLoginBranch,
  readRememberedBranch,
  rememberBranch,
  type BranchPreferenceStorage,
} from "./branch-preference";

const MAIN = "11111111-1111-4111-8111-111111111111";
const NORTH = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function memoryStorage(): BranchPreferenceStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

describe("remembered branch preference", () => {
  it("keys by the signed-in account so two members never share a choice", () => {
    const storage = memoryStorage();
    rememberBranch(storage, `${ACCOUNT}:other`, NORTH);
    expect(storage.data.has(branchPreferenceKey(ACCOUNT))).toBe(false);
    expect(readRememberedBranch(storage, ACCOUNT)).toBeNull();
    expect(readRememberedBranch(storage, `${ACCOUNT}:other`)).toBe(NORTH);
  });

  it("stores a valid id, ignores a junk id, and can forget it", () => {
    const storage = memoryStorage();
    rememberBranch(storage, ACCOUNT, "not-a-branch");
    expect(readRememberedBranch(storage, ACCOUNT)).toBeNull();

    rememberBranch(storage, ACCOUNT, NORTH);
    expect(readRememberedBranch(storage, ACCOUNT)).toBe(NORTH);

    forgetRememberedBranch(storage, ACCOUNT);
    expect(readRememberedBranch(storage, ACCOUNT)).toBeNull();
  });

  it("survives a throwing storage without failing the login", () => {
    const broken: BranchPreferenceStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => rememberBranch(broken, ACCOUNT, NORTH)).not.toThrow();
    expect(readRememberedBranch(broken, ACCOUNT)).toBeNull();
    expect(() => forgetRememberedBranch(broken, ACCOUNT)).not.toThrow();
  });
});

describe("pickRememberedBranch", () => {
  it("returns the remembered id only while it is still reachable", () => {
    expect(pickRememberedBranch([MAIN, NORTH], NORTH)).toBe(NORTH);
    expect(pickRememberedBranch([MAIN], NORTH)).toBeNull();
    expect(pickRememberedBranch([MAIN, NORTH], null)).toBeNull();
  });
});

describe("planPostLoginBranch", () => {
  it("continues straight through when only one branch is reachable", () => {
    expect(
      planPostLoginBranch({ locations: [{ id: MAIN }], remembered: NORTH }),
    ).toEqual({ kind: "continue" });
  });

  it("switches to a still-reachable remembered branch", () => {
    expect(
      planPostLoginBranch({
        locations: [{ id: MAIN }, { id: NORTH }],
        remembered: NORTH,
      }),
    ).toEqual({ kind: "switch", locationId: NORTH });
  });

  it("asks when there is no memory, or the remembered branch was revoked", () => {
    expect(
      planPostLoginBranch({
        locations: [{ id: MAIN }, { id: NORTH }],
        remembered: null,
      }),
    ).toEqual({ kind: "choose" });
    expect(
      planPostLoginBranch({
        locations: [{ id: MAIN }, { id: NORTH }],
        remembered: "33333333-3333-4333-8333-333333333333",
      }),
    ).toEqual({ kind: "choose" });
  });

  it("never picks a branch when a paired site's branch is unavailable", () => {
    expect(
      planPostLoginBranch({
        locations: [],
        sitePinned: true,
        siteBranchError: "branch_not_local",
        remembered: MAIN,
      }),
    ).toEqual({ kind: "blocked", reason: "branch_not_local" });
    expect(
      planPostLoginBranch({
        locations: [{ id: MAIN }, { id: NORTH }],
        sitePinned: true,
        siteBranchError: "branch_not_accessible",
        remembered: NORTH,
      }),
    ).toEqual({ kind: "blocked", reason: "branch_not_accessible" });
  });

  it("blocks when the member has no reachable branch", () => {
    expect(planPostLoginBranch({ locations: [], remembered: null })).toEqual({
      kind: "blocked",
      reason: "no_accessible_branch",
    });
  });
});
