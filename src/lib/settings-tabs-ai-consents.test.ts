import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "./permissions";
import { visibleSettingsTabs } from "./settings-tabs";
import { settingsTabForSlug, settingsTabHref } from "./settings-routes";

describe("AI standing consent settings section", () => {
  it("is reachable only with ai.use and has a canonical settings URL", () => {
    expect(visibleSettingsTabs([PERMISSIONS.aiUse]).map((tab) => tab.key)).toContain("ai-consents");
    expect(visibleSettingsTabs([PERMISSIONS.settingsManage]).map((tab) => tab.key)).not.toContain("ai-consents");
    expect(visibleSettingsTabs([]).map((tab) => tab.key)).not.toContain("ai-consents");
    expect(settingsTabForSlug("ai-consents")).toBe("ai-consents");
    expect(settingsTabHref("ai-consents")).toBe("/settings/ai-consents");
  });
});
