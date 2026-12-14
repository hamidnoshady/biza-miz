/**
 * Issue #1578 / ESH-225 — the public-signup business-type visibility policy.
 *
 * Client-safe on purpose (no `db`, no `next`): the Superadmin page uses the
 * types and the pure search/preview helpers, while `signup-industries.ts` adds
 * the database reads and `signup-industries-service.ts` the audited write.
 *
 * The canonical catalogue is the flat `ENABLED_INDUSTRIES` registry in
 * `src/lib/industries.ts`. It has **no hierarchy** — no type is a parent of
 * another — so "own" and "effective" visibility are the same value. The two
 * fields are still reported separately so a future hierarchy can be added
 * without changing the console contract. A missing stored decision means
 * visible: that is both the pre-#1578 behaviour and the rule for a newly
 * introduced trade.
 */
import {
  ENABLED_INDUSTRIES,
  INDUSTRY_LABELS,
  industryFamily,
  isIndustry,
  type Industry,
  type IndustryFamily,
} from "../industries";

/** The four display groups the console uses; never a gate. */
export const INDUSTRY_FAMILY_LABELS: Record<IndustryFamily, string> = {
  food_service: "کافه و رستوران",
  retail: "خرده‌فروشی و کالا",
  project_based: "پروژه‌محور",
  service: "خدمات",
};

/** A stored decision about one type. A missing decision is `true`. */
export interface IndustryVisibilityRecord {
  visible: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
}

/** One canonical type, as the console and the public catalogue read it. */
export interface SignupIndustryCatalogEntry {
  key: Industry;
  label: string;
  family: IndustryFamily;
  familyLabel: string;
  /** The flag stored for this type (defaults to true). */
  ownVisible: boolean;
  /** What public signup actually applies. Equal to `ownVisible` while flat. */
  effectiveVisible: boolean;
  /** True when a Superadmin has ever saved a decision for this type. */
  configured: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
}

export interface SignupIndustryCatalog {
  industries: SignupIndustryCatalogEntry[];
  total: number;
  visible: number;
  /** False when the settings table could not be read; every type is visible. */
  readable: boolean;
}

export interface VisibilityUpdate {
  industry: Industry;
  visible: boolean;
}

export type ParseVisibilityUpdatesResult =
  | { ok: true; updates: VisibilityUpdate[] }
  | {
      ok: false;
      error:
        | "no_updates"
        | "unknown_industry"
        | "invalid_visibility"
        | "duplicate_industry";
    };

/** Default visibility for a type with no stored decision. */
export function isVisibleFromRecords(
  records: ReadonlyMap<Industry, IndustryVisibilityRecord>,
  industry: Industry,
): boolean {
  return records.get(industry)?.visible ?? true;
}

/**
 * Map stored rows to the typed record map.
 *
 * An unknown or retired key is ignored, and a malformed row is skipped rather
 * than allowed to hide a trade — the absent row means visible.
 */
export function industryVisibilityFromRows(
  rows: ReadonlyArray<Record<string, unknown>>,
): Map<Industry, IndustryVisibilityRecord> {
  const records = new Map<Industry, IndustryVisibilityRecord>();
  for (const row of rows) {
    const industry = row.industry;
    if (typeof industry !== "string" || !isIndustry(industry)) continue;
    if (typeof row.visible !== "boolean") continue;
    const updatedAt = row.updated_at;
    records.set(industry, {
      visible: row.visible,
      updatedAt:
        updatedAt instanceof Date
          ? updatedAt.toISOString()
          : typeof updatedAt === "string"
            ? updatedAt
            : null,
      updatedByName: typeof row.updated_by_name === "string" ? row.updated_by_name : null,
    });
  }
  return records;
}

/** The public catalogue's keys, in canonical order. */
export function visibleIndustryKeys(
  records: ReadonlyMap<Industry, IndustryVisibilityRecord>,
): Industry[] {
  return ENABLED_INDUSTRIES.filter((industry) => isVisibleFromRecords(records, industry));
}

/** Build the full console catalogue (visible and hidden) from stored rows. */
export function catalogFromRecords(
  records: ReadonlyMap<Industry, IndustryVisibilityRecord>,
  readable: boolean,
): SignupIndustryCatalog {
  const industries = ENABLED_INDUSTRIES.map((key) => {
    const record = records.get(key);
    const visible = record?.visible ?? true;
    const family = industryFamily(key) ?? "service";
    return {
      key,
      label: INDUSTRY_LABELS[key],
      family,
      familyLabel: INDUSTRY_FAMILY_LABELS[family],
      // The canonical catalogue is flat, so the effective answer is the type's
      // own answer. Kept as a separate field for a future hierarchy.
      ownVisible: visible,
      effectiveVisible: visible,
      configured: record !== undefined,
      updatedAt: record?.updatedAt ?? null,
      updatedByName: record?.updatedByName ?? null,
    };
  });

  return {
    industries,
    total: industries.length,
    visible: industries.filter((entry) => entry.effectiveVisible).length,
    readable,
  };
}

/** Case-insensitive search over the type's name, key and display group. */
export function filterSignupIndustryEntries(
  entries: readonly SignupIndustryCatalogEntry[],
  query: string,
): SignupIndustryCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) =>
    [entry.label, entry.key, entry.familyLabel].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
}

/** The end-user list a save would publish, used by the console preview. */
export function previewSignupIndustryEntries(
  entries: readonly SignupIndustryCatalogEntry[],
  draft: Partial<Record<Industry, boolean>>,
): SignupIndustryCatalogEntry[] {
  return entries.filter((entry) => draft[entry.key] ?? entry.ownVisible);
}

/**
 * Validate an incoming bulk edit. Kept pure so the route, the service and the
 * unit test share one interpretation of "a valid update".
 */
export function parseVisibilityUpdates(input: unknown): ParseVisibilityUpdatesResult {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "no_updates" };
  }

  const seen = new Set<string>();
  const updates: VisibilityUpdate[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "unknown_industry" };
    const { industry, visible } = raw as { industry?: unknown; visible?: unknown };
    if (typeof industry !== "string" || !isIndustry(industry)) {
      return { ok: false, error: "unknown_industry" };
    }
    if (typeof visible !== "boolean") {
      return { ok: false, error: "invalid_visibility" };
    }
    if (seen.has(industry)) {
      return { ok: false, error: "duplicate_industry" };
    }
    seen.add(industry);
    updates.push({ industry, visible });
  }

  return { ok: true, updates };
}
