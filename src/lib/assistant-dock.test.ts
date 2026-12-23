import { describe, expect, it } from "vitest";
import { isDenseAssistantRoute } from "./assistant-dock";

describe("isDenseAssistantRoute", () => {
  it.each([
    "/dashboard",
    "/dashboard/",
    "/accounting/pos",
    "/accounting/pos/",
    "/accounting/orders/history",
    "/accounting/orders/history/",
  ])("minimizes the assistant on %s", (route) => {
    expect(isDenseAssistantRoute(route)).toBe(true);
  });

  it.each([
    "/accounting/inventory",
    "/accounting/orders",
    "/accounting/products",
    "/crm",
    "/dashboard/old-report",
    "",
    null,
    undefined,
  ])("keeps the normal dock on %s", (route) => {
    expect(isDenseAssistantRoute(route)).toBe(false);
  });
});
