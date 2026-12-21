import { describe, expect, it } from "vitest";
import {
  SPECIAL_V20_ROUTES,
  isSpecialV20Pathname,
  specialV20RouteMeta,
} from "./special-v20-shell";

describe("special-v20-shell pathname predicate", () => {
  it("matches all 9 special-business routes with or without trailing slash", () => {
    expect(SPECIAL_V20_ROUTES).toHaveLength(9);
    for (const route of SPECIAL_V20_ROUTES) {
      expect(isSpecialV20Pathname(route.path)).toBe(true);
      expect(isSpecialV20Pathname(`${route.path}/`)).toBe(true);
      expect(specialV20RouteMeta(route.path)?.label).toBe(route.label);
    }
  });

  it("rejects unrelated routes and nested subroutes", () => {
    for (const path of [
      null,
      undefined,
      "",
      "/accounting",
      "/accounting/overview",
      "/accounting/inventory",
      "/accounting/products",
      "/accounting/jewelry/extra",
      "/accounting/watch/repairs",
      "/dashboard",
    ]) {
      expect(isSpecialV20Pathname(path)).toBe(false);
      expect(specialV20RouteMeta(path)).toBeNull();
    }
  });
});
