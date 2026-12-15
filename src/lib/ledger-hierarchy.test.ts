import { describe, expect, it } from "vitest";
import {
  accountAncestorPath,
  accountSubtreeIds,
  accountSubtreeOrdered,
  effectiveAccountNormalBalance,
  parseLedgerBalanceScope,
  rollupAccountMovements,
  signedMovement,
  type AccountMovementBuckets,
} from "./ledger-hierarchy";

interface Node {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  level?: "group" | "kol" | "moein" | "tafsili";
}

const accounts: Node[] = [
  { id: "g", code: "1000", name: "دارایی", parentId: null, level: "group" },
  { id: "k", code: "1100", name: "کل", parentId: "g", level: "kol" },
  { id: "m1", code: "1110", name: "معین ۱", parentId: "k", level: "moein" },
  { id: "m2", code: "1120", name: "معین ۲", parentId: "k", level: "moein" },
  { id: "t1", code: "1111", name: "تفصیلی ۱", parentId: "m1", level: "tafsili" },
  { id: "t2", code: "1112", name: "تفصیلی ۲", parentId: "m1", level: "tafsili" },
];

const buckets = (o: Partial<AccountMovementBuckets> = {}): AccountMovementBuckets => ({
  openingDebit: "0",
  openingCredit: "0",
  periodDebit: "0",
  periodCredit: "0",
  ...o,
});

describe("parseLedgerBalanceScope", () => {
  it("defaults to direct and refuses unknown values", () => {
    expect(parseLedgerBalanceScope(null)).toBe("direct");
    expect(parseLedgerBalanceScope(undefined)).toBe("direct");
    expect(parseLedgerBalanceScope("")).toBe("direct");
    expect(parseLedgerBalanceScope("direct")).toBe("direct");
    expect(parseLedgerBalanceScope("consolidated")).toBe("consolidated");
    expect(parseLedgerBalanceScope("all")).toBeNull();
    expect(parseLedgerBalanceScope("summary")).toBeNull();
  });
});

describe("effective normal side and signed movement", () => {
  it("flips a contra account's side and keeps amounts exact", () => {
    expect(effectiveAccountNormalBalance("debit", false)).toBe("debit");
    expect(effectiveAccountNormalBalance("credit", false)).toBe("credit");
    expect(effectiveAccountNormalBalance("debit", true)).toBe("credit");
    expect(effectiveAccountNormalBalance("credit", true)).toBe("debit");
    expect(signedMovement("1000000000000000001", "1", "debit")).toBe("1000000000000000000");
    expect(signedMovement("1000000000000000001", "1", "credit")).toBe("-1000000000000000000");
  });
});

describe("account hierarchy traversal", () => {
  it("returns the root-to-account path", () => {
    expect(accountAncestorPath(accounts, "t1").map((a) => a.id)).toEqual(["g", "k", "m1", "t1"]);
    expect(accountAncestorPath(accounts, "missing")).toEqual([]);
  });

  it("returns the subtree parents-first, siblings in code order, including the root", () => {
    expect(accountSubtreeOrdered(accounts, "k").map((row) => [row.account.id, row.depth])).toEqual([
      ["k", 0],
      ["m1", 1],
      ["t1", 2],
      ["t2", 2],
      ["m2", 1],
    ]);
    expect(accountSubtreeIds(accounts, "k")).toEqual(new Set(["k", "m1", "t1", "t2", "m2"]));
  });

  it("survives a malformed cycle without infinite recursion", () => {
    const cyclic: Node[] = [
      { id: "a", code: "1", name: "A", parentId: "b" },
      { id: "b", code: "2", name: "B", parentId: "a" },
      { id: "c", code: "3", name: "C", parentId: "b" },
    ];
    expect(accountSubtreeOrdered(cyclic, "a").map((row) => row.account.id)).toEqual(["a", "b", "c"]);
    expect(accountSubtreeIds(cyclic, "a")).toEqual(new Set(["a", "b", "c"]));
  });
});

describe("rollupAccountMovements", () => {
  const direct = new Map<string, AccountMovementBuckets>([
    ["k", buckets({ periodDebit: "100" })],
    ["m1", buckets({ openingDebit: "20", periodDebit: "5" })],
    ["t1", buckets({ periodDebit: "7" })],
    ["t2", buckets({ periodDebit: "3" })],
    ["m2", buckets({ openingCredit: "10", periodDebit: "9" })],
  ]);

  it("is the identity in direct mode and keeps a leaf's result identical in consolidated mode", () => {
    const directRoll = rollupAccountMovements(accounts, direct, "direct");
    const consolidated = rollupAccountMovements(accounts, direct, "consolidated");
    expect(directRoll.get("t1")).toEqual(buckets({ periodDebit: "7" }));
    expect(consolidated.get("t1")).toEqual(directRoll.get("t1"));
    expect(consolidated.get("m2")).toEqual(directRoll.get("m2"));
  });

  it("includes direct postings plus every descendant exactly once at every ancestor", () => {
    const rolled = rollupAccountMovements(accounts, direct, "consolidated");
    // m1 = own (opening 20, period 5) + t1 (7) + t2 (3)
    expect(rolled.get("m1")).toEqual(buckets({ openingDebit: "20", periodDebit: "15" }));
    // k = own (period 100) + m1 subtree (15) + m2 (opening credit 10, period 9)
    expect(rolled.get("k")).toEqual(buckets({ openingDebit: "20", openingCredit: "10", periodDebit: "124" }));
    // group includes everything under it, and nothing is counted twice
    expect(rolled.get("g")?.periodDebit).toBe("124");
  });

  it("keeps amounts beyond Number.MAX_SAFE_INTEGER exact", () => {
    const huge = "9007199254740993";
    const rolled = rollupAccountMovements(
      accounts,
      new Map([
        ["m1", buckets({ periodDebit: huge })],
        ["t1", buckets({ periodDebit: "1" })],
      ]),
      "consolidated",
    );
    expect(rolled.get("m1")?.periodDebit).toBe("9007199254740994");
    expect(rolled.get("k")?.periodDebit).toBe("9007199254740994");
  });
});
