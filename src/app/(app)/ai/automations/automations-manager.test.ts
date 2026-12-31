// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { parseConditionValue, parseValueList } from "./automations-manager";

describe("automation condition value parsing", () => {
  it("parses localized integer lists strictly and rejects any invalid token", () => {
    expect(parseValueList("۱، 2 , ۳")).toEqual([1, 2, 3]);
    expect(parseValueList("-4, 0")).toEqual([-4, 0]);
    expect(parseValueList("12.5, 5")).toBeNull();
    expect(parseValueList("abc, 5")).toBeNull();
    expect(parseValueList("5, 9007199254740993")).toBeNull();
    expect(parseValueList(" , ")).toBeNull();
  });

  it("rejects blank or invalid between bounds instead of coercing them to zero", () => {
    expect(parseConditionValue("between", "1", "10")).toEqual({ ok: true, value: [1, 10] });
    expect(parseConditionValue("between", "", "10").ok).toBe(false);
    expect(parseConditionValue("between", "1", "").ok).toBe(false);
    expect(parseConditionValue("between", "1.5", "10").ok).toBe(false);
    expect(parseConditionValue("between", "10", "1").ok).toBe(false);
  });

  it("rejects blank single values and decimal lists", () => {
    expect(parseConditionValue("gte", "", "").ok).toBe(false);
    expect(parseConditionValue("gte", "-۲", "")).toEqual({ ok: true, value: -2 });
    expect(parseConditionValue("in", "1.5, 2", "").ok).toBe(false);
  });
});
