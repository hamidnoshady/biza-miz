/**
 * Business-level POS quick-discount presets (`settings` key `pos.discount_presets`).
 *
 * Stored as Rial integers for fixed-amount presets and 0..100 numbers for
 * percent presets. Framework-free so both client settings/POS components and
 * server API routes validate with the exact same rules.
 */

export type PosDiscountPresetKind = "percent" | "amount";

export interface PosDiscountPreset {
  id: string;
  kind: PosDiscountPresetKind;
  /** Percent (0..100) when kind="percent"; positive integer Rial when kind="amount". */
  value: number;
}

export const MAX_POS_DISCOUNT_PRESETS = 8;

export const DEFAULT_POS_DISCOUNT_PRESETS: readonly PosDiscountPreset[] = [
  { id: "preset-percent-0", kind: "percent", value: 0 },
  { id: "preset-percent-5", kind: "percent", value: 5 },
  { id: "preset-percent-10", kind: "percent", value: 10 },
];

function presetIdFor(kind: PosDiscountPresetKind, value: number): string {
  return `preset-${kind}-${String(value).replace(".", "_")}`;
}

export type NormalizePosDiscountPresetsResult =
  | { ok: true; presets: PosDiscountPreset[] }
  | { ok: false; error: "invalid_presets" | "too_many_presets" | "invalid_preset_value" | "duplicate_preset" };

/**
 * Validates and normalizes an incoming preset list from a settings write.
 * Rejects non-arrays, >8 items, invalid values, and duplicate (kind, value) pairs.
 * An empty array `[]` is valid (leaves manual discount active in POS).
 */
export function normalizePosDiscountPresets(raw: unknown): NormalizePosDiscountPresetsResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "invalid_presets" };
  }
  if (raw.length > MAX_POS_DISCOUNT_PRESETS) {
    return { ok: false, error: "too_many_presets" };
  }

  const seen = new Set<string>();
  const normalized: PosDiscountPreset[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: "invalid_presets" };
    }
    const candidate = entry as Record<string, unknown>;
    const kind = candidate.kind;
    if (kind !== "percent" && kind !== "amount") {
      return { ok: false, error: "invalid_preset_value" };
    }
    const numeric = typeof candidate.value === "number" ? candidate.value : Number(candidate.value);
    if (!Number.isFinite(numeric)) {
      return { ok: false, error: "invalid_preset_value" };
    }

    let value: number;
    if (kind === "percent") {
      if (numeric < 0 || numeric > 100) {
        return { ok: false, error: "invalid_preset_value" };
      }
      value = Math.round(numeric * 100) / 100;
    } else {
      if (!Number.isSafeInteger(numeric) || numeric <= 0) {
        return { ok: false, error: "invalid_preset_value" };
      }
      value = numeric;
    }

    const dedupeKey = `${kind}:${value}`;
    if (seen.has(dedupeKey)) {
      return { ok: false, error: "duplicate_preset" };
    }
    seen.add(dedupeKey);

    const rawId = typeof candidate.id === "string" ? candidate.id.trim().slice(0, 64) : "";
    normalized.push({
      id: rawId || presetIdFor(kind, value),
      kind,
      value,
    });
  }

  return { ok: true, presets: normalized };
}

/**
 * Reads a stored `pos.discount_presets` setting row safely.
 * Falls back to `DEFAULT_POS_DISCOUNT_PRESETS` when absent or malformed,
 * while preserving an explicitly saved empty list `[]`.
 */
export function parsePosDiscountPresets(raw: unknown): PosDiscountPreset[] {
  if (raw === null || raw === undefined) {
    return DEFAULT_POS_DISCOUNT_PRESETS.map((preset) => ({ ...preset }));
  }
  const source =
    typeof raw === "object" && !Array.isArray(raw) && Array.isArray((raw as Record<string, unknown>).presets)
      ? (raw as Record<string, unknown>).presets
      : raw;
  const result = normalizePosDiscountPresets(source);
  if (!result.ok) {
    return DEFAULT_POS_DISCOUNT_PRESETS.map((preset) => ({ ...preset }));
  }
  return result.presets;
}
