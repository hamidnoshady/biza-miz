/**
 * Issue #1578 / ESH-225 — reading public-signup business-type visibility.
 *
 * The decisions live in `platform_signup_industry_visibility`; absence means
 * visible. This module is the **only** read path for the public catalogue and
 * for the server-side check every public provisioning door applies, so a hidden
 * type cannot be reached by bypassing the UI.
 *
 * A read failure is deliberately not a lockout: an older schema or a database
 * error leaves every type visible, exactly as the product behaved before this
 * feature. The failure is logged, and the console reports `readable: false` so
 * an operator can see that the stored decisions were not applied.
 */
import { query, withoutTenantScope } from "../db";
import { getTenantScope } from "../tenant-context";
import { INDUSTRY_LABELS, isIndustry, type Industry } from "../industries";
import {
  catalogFromRecords,
  industryVisibilityFromRows,
  isVisibleFromRecords,
  visibleIndustryKeys,
  type IndustryVisibilityRecord,
  type SignupIndustryCatalog,
} from "./signup-industry-policy";

/** A query surface: the pool, or a transaction client while one is open. */
export interface SignupIndustryQueryExecutor {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface IndustryVisibilityRead {
  records: Map<Industry, IndustryVisibilityRecord>;
  /** False when the settings table could not be read at all. */
  readable: boolean;
}

const READ_SQL = `
  SELECT v.industry, v.visible, v.updated_at, pa.full_name AS updated_by_name
    FROM platform_signup_industry_visibility v
    LEFT JOIN platform_admins pa ON pa.id = v.updated_by`;

async function readWith(executor: SignupIndustryQueryExecutor): Promise<IndustryVisibilityRead> {
  const { rows } = await executor.query(READ_SQL);
  return { records: industryVisibilityFromRows(rows), readable: true };
}

/**
 * Read every stored decision.
 *
 * `executor` is supplied by the onboarding provisioning transaction, so the
 * final visibility check is part of the same transaction that creates the
 * business. Without it the read uses the ambient bypass scope, or opens the
 * documented `platform` one.
 */
export async function readIndustryVisibility(
  executor?: SignupIndustryQueryExecutor,
): Promise<IndustryVisibilityRead> {
  try {
    if (executor) return await readWith(executor);

    const ambient: SignupIndustryQueryExecutor = {
      query: (sql, params) => query(sql, params),
    };
    if (getTenantScope().kind === "bypass") return await readWith(ambient);
    return await withoutTenantScope("platform", () => readWith(ambient));
  } catch (error) {
    console.error(
      "[signup-industries] could not read business-type visibility; every type stays visible",
      { error: error instanceof Error ? error.message : "unknown" },
    );
    return { records: new Map(), readable: false };
  }
}

/** The console's full catalogue: every canonical type plus its stored state. */
export async function loadSignupIndustryCatalog(): Promise<SignupIndustryCatalog> {
  const read = await readIndustryVisibility();
  return catalogFromRecords(read.records, read.readable);
}

/**
 * The one server-side answer every public provisioning door asks.
 *
 * A type that is not in the canonical registry is never selectable.
 */
export async function isIndustryVisibleForSignup(
  industry: string,
  executor?: SignupIndustryQueryExecutor,
): Promise<boolean> {
  if (!isIndustry(industry)) return false;
  const read = await readIndustryVisibility(executor);
  return isVisibleFromRecords(read.records, industry);
}

/** How many types public signup would offer right now. */
export async function countVisibleSignupIndustries(): Promise<number> {
  const read = await readIndustryVisibility();
  return visibleIndustryKeys(read.records).length;
}

/**
 * The public catalogue. Labels come from the canonical registry, and the order
 * is the registry's order, so the onboarding screen never invents a copy.
 */
export async function loadPublicSignupIndustries(): Promise<
  Array<{ key: Industry; label: string }>
> {
  const read = await readIndustryVisibility();
  return visibleIndustryKeys(read.records).map((key) => ({ key, label: INDUSTRY_LABELS[key] }));
}
