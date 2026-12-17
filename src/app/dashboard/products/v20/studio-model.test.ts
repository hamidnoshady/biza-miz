import { describe, expect, it } from "vitest";
import { EMPTY_FORM, hasContent } from "./studio-model";

describe("studio-model hasContent", () => {
  it("treats an untouched form as empty even though publishStatus defaults to published", () => {
    expect(hasContent(EMPTY_FORM)).toBe(false);
    expect(hasContent({ ...EMPTY_FORM, name: "   " })).toBe(false);
  });

  it("counts real entered values and toggles as content", () => {
    expect(hasContent({ ...EMPTY_FORM, name: "پیراهن" })).toBe(true);
    expect(hasContent({ ...EMPTY_FORM, sellPrice: "120000" })).toBe(true);
    expect(hasContent({ ...EMPTY_FORM, notSellable: true })).toBe(true);
    expect(hasContent({ ...EMPTY_FORM, coverMediaId: "media-1" })).toBe(true);
  });
});
