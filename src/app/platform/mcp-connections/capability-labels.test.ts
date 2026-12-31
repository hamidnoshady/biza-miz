import { describe, expect, it } from "vitest";
import {
  CAPABILITIES_FOR,
  PLATFORM_ADMIN_ROLES,
  type PlatformCapability,
} from "@/lib/platform-admin";
import {
  PLATFORM_CAPABILITY_LABELS,
  POWERFUL_PLATFORM_CAPABILITIES,
  platformCapabilityLabel,
} from "./capability-labels";

describe("platform capability labels", () => {
  it("labels every capability held by any role, including the Demo capabilities", () => {
    const all = new Set<PlatformCapability>();
    for (const role of PLATFORM_ADMIN_ROLES) {
      for (const cap of CAPABILITIES_FOR(role)) all.add(cap);
    }
    for (const cap of all) {
      expect(PLATFORM_CAPABILITY_LABELS[cap], cap).toBeTruthy();
      expect(platformCapabilityLabel(cap), cap).toBe(PLATFORM_CAPABILITY_LABELS[cap]);
      expect(platformCapabilityLabel(cap).trim(), cap).not.toBe("");
    }
    expect(PLATFORM_CAPABILITY_LABELS["demo.read"]).toContain("دمو");
    expect(PLATFORM_CAPABILITY_LABELS["demo.manage"]).toContain("دمو");
    expect(POWERFUL_PLATFORM_CAPABILITIES.has("demo.manage")).toBe(true);
  });

  it("falls back to the raw key for a capability from a newer server", () => {
    expect(platformCapabilityLabel("future.capability")).toBe("future.capability");
  });
});
