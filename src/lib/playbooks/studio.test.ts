import { describe, it, expect } from "vitest";
import { canPublish, canRollback, diffVersions, nextVersion, simulateTemplate, simulationProblems, standardScenarios, validateForPublish } from "./studio";
import { playbookByKey } from "./catalog";

const lead = playbookByKey("crm.follow_up_new_lead")!;

describe("Template Studio governance", () => {
  it("published catalog templates are publishable", () => {
    expect(canPublish(lead)).toBe(true);
    expect(validateForPublish(lead)).toEqual([]);
  });

  it("an invalid template can never appear as executable", () => {
    const broken = { ...lead, version: "not-semver" };
    expect(canPublish(broken)).toBe(false);
    expect(validateForPublish(broken).length).toBeGreaterThan(0);
  });

  it("semantic version bumps", () => {
    expect(nextVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(nextVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(nextVersion("1.2.3", "major")).toBe("2.0.0");
    expect(() => nextVersion("x")).toThrow();
  });

  it("version diff is structural and side-effect free", () => {
    const next = { ...lead, version: "1.0.1", localized: { ...lead.localized, titleFa: "عنوان جدید" } };
    const diff = diffVersions(lead, next);
    expect(diff.some((d) => d.path === "version")).toBe(true);
    expect(diff.some((d) => d.path === "localized.titleFa")).toBe(true);
  });

  it("simulation across solo/small/large × industry × restricted role writes nothing", () => {
    const rows = simulateTemplate(lead, standardScenarios());
    expect(rows.length).toBeGreaterThan(8);
    expect(rows.some((r) => r.scenarioId === "restricted:crm_view_only" && !r.launchable)).toBe(true);
    expect(simulationProblems(rows)).toEqual([]);
  });

  it("no-messaging scenario disables Growth outbound", () => {
    const g = playbookByKey("growth.winback_inactive")!;
    const rows = simulateTemplate(g, standardScenarios());
    const noMsg = rows.find((r) => r.scenarioId === "no:messaging")!;
    expect(noMsg.visible).toBe(true);
    expect(noMsg.launchable).toBe(false);
  });

  it("rollback only to an earlier published version", () => {
    const history = [
      { version: "1.0.2", publishedAt: "2026-01-03T00:00:00Z" },
      { version: "1.0.1", publishedAt: "2026-01-02T00:00:00Z" },
      { version: "1.0.0", publishedAt: "2026-01-01T00:00:00Z" },
    ];
    expect(canRollback(history, "1.0.1")).toBe(true);
    expect(canRollback(history, "1.0.2")).toBe(false); // current
    expect(canRollback(history, "9.9.9")).toBe(false);
  });
});
