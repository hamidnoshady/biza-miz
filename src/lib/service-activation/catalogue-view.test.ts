import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listServicePrices: vi.fn(),
  listRetentionPolicies: vi.fn(),
  listSystemAgents: vi.fn(),
}));

vi.mock("./pricing-service", () => ({ listServicePrices: mocks.listServicePrices }));
vi.mock("./retention-service", () => ({ listRetentionPolicies: mocks.listRetentionPolicies }));
vi.mock("../ai-system-agents", () => ({ listSystemAgents: mocks.listSystemAgents }));

import { readServiceAdminCatalogue } from "./catalogue-view";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readServiceAdminCatalogue", () => {
  it("merges the current published tariff, setup fee, retention and eligibility per service", async () => {
    const publishedTariff = {
      id: "price-accounting-2",
      serviceKind: "app",
      serviceKey: "accounting",
      version: 2,
      published: true,
      setupMode: "fixed",
      setupFixedRial: 500_000,
      setupEquivalentHours: 0,
      hourlyRateRial: 120_000,
      current: true,
    };
    const draftTariff = {
      id: "price-crm-1",
      serviceKind: "app",
      serviceKey: "crm",
      version: 1,
      published: false,
      setupMode: "hour_equivalent",
      setupFixedRial: 0,
      setupEquivalentHours: 2,
      hourlyRateRial: 50_000,
      current: true,
    };
    const agentTariff = {
      id: "price-agent-1",
      serviceKind: "agent",
      serviceKey: "support-bot",
      version: 1,
      published: true,
      setupMode: "hour_equivalent",
      setupFixedRial: 0,
      setupEquivalentHours: 2,
      hourlyRateRial: 50_000,
      current: true,
    };
    const prices = [publishedTariff, draftTariff, agentTariff];
    const retention = [
      { kind: "app", key: "accounting", autoPurgeEnabled: true, retentionDays: 30 },
    ];
    mocks.listServicePrices.mockResolvedValue(prices);
    mocks.listRetentionPolicies.mockResolvedValue(retention);
    mocks.listSystemAgents.mockResolvedValue([
      { agentKey: "support-bot", name: "ربات پشتیبانی" },
    ]);

    const view = await readServiceAdminCatalogue();

    expect(mocks.listSystemAgents).toHaveBeenCalledWith("published");
    expect(view.priceVersions).toBe(prices);
    const accounting = view.services.find((s) => s.kind === "app" && s.key === "accounting");
    expect(accounting).toMatchObject({
      tariff: publishedTariff,
      setupRial: 500_000,
      retention: retention[0],
      eligible: true,
    });
    // A draft/unpublished tariff is present in history but never eligible and
    // never valued as a setup fee.
    const crm = view.services.find((s) => s.kind === "app" && s.key === "crm");
    expect(crm).toMatchObject({ tariff: draftTariff, setupRial: 0, eligible: false });
    // Published agents are dynamic and priceable even before their first tariff.
    const agent = view.services.find((s) => s.kind === "agent" && s.key === "support-bot");
    expect(agent).toMatchObject({
      label: "ربات پشتیبانی",
      tariff: agentTariff,
      setupRial: 100_000,
      eligible: true,
    });
    // A service with no tariff row is fail-closed, not free.
    const projects = view.services.find((s) => s.kind === "workspace" && s.key === "projects");
    expect(projects).toMatchObject({ tariff: null, setupRial: 0, eligible: false });
  });
});
