import { describe, expect, it } from "vitest";
import {
  DEFAULT_POS_DISCOUNT_PRESETS,
  MAX_POS_DISCOUNT_PRESETS,
  normalizePosDiscountPresets,
  parsePosDiscountPresets,
} from "./pos-discount-presets";

describe("pos-discount-presets", () => {
  it("falls back to [0, 5, 10]% when absent or invalid, while preserving an explicitly saved empty list", () => {
    expect(parsePosDiscountPresets(null)).toEqual(DEFAULT_POS_DISCOUNT_PRESETS);
    expect(parsePosDiscountPresets(undefined)).toEqual(DEFAULT_POS_DISCOUNT_PRESETS);
    expect(parsePosDiscountPresets("bad")).toEqual(DEFAULT_POS_DISCOUNT_PRESETS);
    expect(parsePosDiscountPresets({ presets: [] })).toEqual([]);
    expect(parsePosDiscountPresets([])).toEqual([]);
  });

  it("validates percent (0..100) and amount (>0 integer Rial), rejects duplicates and >max items", () => {
    const valid = normalizePosDiscountPresets([
      { kind: "percent", value: 5 },
      { kind: "amount", value: 250_000 },
    ]);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.presets).toHaveLength(2);
      expect(valid.presets[1].value).toBe(250_000);
    }

    expect(normalizePosDiscountPresets([{ kind: "percent", value: 101 }])).toEqual({
      ok: false,
      error: "invalid_preset_value",
    });
    expect(normalizePosDiscountPresets([{ kind: "percent", value: -1 }])).toEqual({
      ok: false,
      error: "invalid_preset_value",
    });
    expect(normalizePosDiscountPresets([{ kind: "amount", value: 0 }])).toEqual({
      ok: false,
      error: "invalid_preset_value",
    });
    expect(normalizePosDiscountPresets([{ kind: "amount", value: 12.5 }])).toEqual({
      ok: false,
      error: "invalid_preset_value",
    });
    expect(
      normalizePosDiscountPresets([
        { kind: "percent", value: 10 },
        { kind: "percent", value: 10 },
      ]),
    ).toEqual({
      ok: false,
      error: "duplicate_preset",
    });

    const tooMany = Array.from({ length: MAX_POS_DISCOUNT_PRESETS + 1 }, (_, i) => ({
      kind: "percent",
      value: i,
    }));
    expect(normalizePosDiscountPresets(tooMany)).toEqual({
      ok: false,
      error: "too_many_presets",
    });
  });
});
