/**
 * The hierarchy contract behind دفتر کل / دفتر معین / گردش حساب تفصیلی
 * (issue #1319). Framework-free and database-free so the API routes, the
 * reporting service, the screens and the unit tests all share one definition
 * of what "consolidated" means and how a parent's balance rolls up.
 *
 * Two explicit scopes, never implicit:
 *
 *  - `direct` — movements posted directly to the selected account only. This
 *    is the historical account-statement / trial-balance semantics.
 *  - `consolidated` — the selected account plus every descendant account,
 *    recursively, in the same tenant and the same month/date and dimension
 *    scope. A leaf account's direct and consolidated results are identical.
 *
 * All amount arithmetic here is `BigInt`; no Rial amount ever passes through
 * JavaScript `Number`.
 */
import type { AccountLevel } from "./coa-template";

export type LedgerBalanceScope = "direct" | "consolidated";

export const LEDGER_BALANCE_SCOPES: readonly LedgerBalanceScope[] = ["direct", "consolidated"];

export const LEDGER_BALANCE_SCOPE_LABELS: Record<LedgerBalanceScope, string> = {
  direct: "مستقیم",
  consolidated: "تجمیعی",
};

export const LEDGER_BALANCE_SCOPE_DESCRIPTIONS: Record<LedgerBalanceScope, string> = {
  direct: "فقط ثبت‌های مستقیم روی همین حساب",
  consolidated: "ثبت‌های مستقیم همین حساب به‌اضافهٔ همهٔ زیرمجموعه‌ها",
};

/**
 * Reads `?scope=`. Absent means `direct`, preserving every existing caller and
 * export. Anything else is refused (`null`) rather than silently downgraded.
 */
export function parseLedgerBalanceScope(value: string | null | undefined): LedgerBalanceScope | null {
  if (value === null || value === undefined || value === "") return "direct";
  if (value === "direct" || value === "consolidated") return value;
  return null;
}

/** The effective normal side of an account: a contra account mirrors its type. */
export function effectiveAccountNormalBalance(
  normalBalance: "debit" | "credit",
  isContra: boolean,
): "debit" | "credit" {
  if (!isContra) return normalBalance;
  return normalBalance === "debit" ? "credit" : "debit";
}

export interface HierarchyAccountNode {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  level?: AccountLevel;
}

function compareCodes(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

/** Root → selected account path (including the selected account). `[]` if missing. */
export function accountAncestorPath<T extends HierarchyAccountNode>(
  accounts: readonly T[],
  accountId: string,
): T[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const path: T[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(accountId);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    path.push(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return path.reverse();
}

/**
 * The subtree rooted at `rootId`, parents before children, siblings in code
 * order, cycle-safe. Includes the root itself at depth 0; an account whose
 * parent chain contains a cycle is still visited exactly once.
 */
export function accountSubtreeOrdered<T extends HierarchyAccountNode>(
  accounts: readonly T[],
  rootId: string,
): Array<{ account: T; depth: number }> {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  if (!byId.has(rootId)) return [];
  const childrenByParent = new Map<string, T[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const siblings = childrenByParent.get(account.parentId);
    if (siblings) siblings.push(account);
    else childrenByParent.set(account.parentId, [account]);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => compareCodes(a.code, b.code));
  }
  const rows: Array<{ account: T; depth: number }> = [];
  const visited = new Set<string>();
  const walk = (account: T, depth: number) => {
    if (visited.has(account.id)) return;
    visited.add(account.id);
    rows.push({ account, depth });
    for (const child of childrenByParent.get(account.id) ?? []) walk(child, depth + 1);
  };
  walk(byId.get(rootId)!, 0);
  return rows;
}

/** Every account id in the subtree rooted at `rootId`, including the root. Cycle-safe. */
export function accountSubtreeIds<T extends { id: string; parentId: string | null }>(
  accounts: readonly T[],
  rootId: string,
): Set<string> {
  const ids = new Set<string>();
  const byParent = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const list = byParent.get(account.parentId);
    if (list) list.push(account.id);
    else byParent.set(account.parentId, [account.id]);
  }
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    for (const child of byParent.get(id) ?? []) stack.push(child);
  }
  return ids;
}

export interface AccountMovementBuckets {
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
}

export const ZERO_ACCOUNT_MOVEMENT_BUCKETS: AccountMovementBuckets = {
  openingDebit: "0",
  openingCredit: "0",
  periodDebit: "0",
  periodCredit: "0",
};

function addBuckets(a: AccountMovementBuckets, b: AccountMovementBuckets): AccountMovementBuckets {
  return {
    openingDebit: (BigInt(a.openingDebit) + BigInt(b.openingDebit)).toString(),
    openingCredit: (BigInt(a.openingCredit) + BigInt(b.openingCredit)).toString(),
    periodDebit: (BigInt(a.periodDebit) + BigInt(b.periodDebit)).toString(),
    periodCredit: (BigInt(a.periodCredit) + BigInt(b.periodCredit)).toString(),
  };
}

/**
 * Per-account direct buckets in, per-account scoped buckets out.
 *
 * `direct` is the identity when scope is `direct`. Under `consolidated`, each
 * account sums its own direct buckets plus every descendant's direct buckets,
 * each descendant visited exactly once (a tree, so no double counting even
 * when a parent has direct postings of its own). Cycle-safe via the visiting
 * guard so malformed legacy charts cannot hang the report.
 */
export function rollupAccountMovements<T extends { id: string; parentId: string | null }>(
  accounts: readonly T[],
  direct: ReadonlyMap<string, AccountMovementBuckets>,
  scope: LedgerBalanceScope,
): Map<string, AccountMovementBuckets> {
  const result = new Map<string, AccountMovementBuckets>();
  if (scope === "direct") {
    for (const account of accounts) {
      result.set(account.id, direct.get(account.id) ?? ZERO_ACCOUNT_MOVEMENT_BUCKETS);
    }
    return result;
  }

  const childrenByParent = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const siblings = childrenByParent.get(account.parentId);
    if (siblings) siblings.push(account.id);
    else childrenByParent.set(account.parentId, [account.id]);
  }
  const memo = new Map<string, AccountMovementBuckets>();
  const visiting = new Set<string>();
  const compute = (id: string): AccountMovementBuckets => {
    const cached = memo.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return ZERO_ACCOUNT_MOVEMENT_BUCKETS;
    visiting.add(id);
    let total = direct.get(id) ?? ZERO_ACCOUNT_MOVEMENT_BUCKETS;
    for (const child of childrenByParent.get(id) ?? []) {
      total = addBuckets(total, compute(child));
    }
    visiting.delete(id);
    memo.set(id, total);
    return total;
  };
  for (const account of accounts) result.set(account.id, compute(account.id));
  return result;
}

/** Signed net movement on an account's effective normal side, exact string. */
export function signedMovement(
  debit: string,
  credit: string,
  normalBalance: "debit" | "credit",
): string {
  const net = BigInt(debit) - BigInt(credit);
  const signed = normalBalance === "debit" ? net : -net;
  return signed.toString();
}
