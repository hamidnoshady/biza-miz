import { describe, expect, it } from "vitest";
import {
  buildProductDescriptionInstruction,
  DEFAULT_AI_WRITING_SETTINGS,
  describeAiWritingSettings,
  parseAiWritingSettings,
  summarizeAiWritingSettings,
} from "./ai-settings";

describe("AI writing settings", () => {
  it("falls back to defaults for damaged or missing values", () => {
    expect(parseAiWritingSettings(null)).toEqual(DEFAULT_AI_WRITING_SETTINGS);
    expect(parseAiWritingSettings({ tone: 12, rules: [] })).toMatchObject({
      tone: DEFAULT_AI_WRITING_SETTINGS.tone,
      rules: "",
    });
  });

  it("keeps the compact instruction inside the endpoint's 200-character bound", () => {
    const instruction = buildProductDescriptionInstruction({
      ...DEFAULT_AI_WRITING_SETTINGS,
      instruction: "x".repeat(190),
      rules: "y".repeat(400),
    });
    expect(instruction.length).toBeLessThanOrEqual(200);
    expect(buildProductDescriptionInstruction({ ...DEFAULT_AI_WRITING_SETTINGS, tone: "لوکس و ظریف", rules: "قیمت ننویس" }))
      .toContain("لحن: لوکس و ظریف");
  });

  it("describes saved and summary rules in Persian", () => {
    const settings = { ...DEFAULT_AI_WRITING_SETTINGS, instruction: "برای عمده", rules: "بدون اغراق" };
    expect(describeAiWritingSettings(settings)).toContain("دستور «برای عمده»");
    expect(summarizeAiWritingSettings(settings)).toContain("قواعد برند");
  });
});
