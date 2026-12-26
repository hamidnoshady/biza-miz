import { beforeEach, describe, expect, it, vi } from "vitest";
import { listRecommendedAiWidgets } from "./ai-widgets";
import { PERMISSIONS, type Permission } from "./permissions";

const mocks = vi.hoisted(() => ({ query: vi.fn(), tenant: vi.fn(), apps: vi.fn(), workspace: vi.fn() }));
vi.mock("./db", () => ({ query: mocks.query }));
vi.mock("./tenant-context", () => ({ getTenantBusinessId: mocks.tenant }));
vi.mock("./app-availability-service", () => ({ effectiveAppAvailability: mocks.apps }));
vi.mock("./workspace-access", () => ({ workspaceAccessFor: mocks.workspace }));

const permissions = new Set<Permission>([PERMISSIONS.aiUse, PERMISSIONS.workspaceView, PERMISSIONS.ledgerView]);
const base = { name: "قالب نمونه", description: "", industry: "all", source_app: "all", prompt: "پرسش", output_format: "metric",
  required_permissions: [], default_width: 1, default_height: 1 };
const offers = [
  { ...base, id: "general" },
  { ...base, id: "app", source_app: "accounting" },
  { ...base, id: "feature", source_app: "workspace" },
  { ...base, id: "wrongIndustry", industry: "food_service" },
  { ...base, id: "badPermission", required_permissions: ["fake.permission"] },
  { ...base, id: "missingPermission", required_permissions: ["workspace.approve"] },
  { ...base, id: "badSource", source_app: "made-up-source" },
];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tenant.mockReturnValue("business-a");
  mocks.query.mockResolvedValue({ rows: offers });
  mocks.apps.mockResolvedValue({ accounting: { usable: true } });
  mocks.workspace.mockResolvedValue({ eligible: true, serviceEnabled: true, deploymentSupported: true });
});

describe("recommendation filtering under tenant scope", () => {
  it("checks live prerequisites once, rejecting unknown stored keys instead of silently dropping them", async () => {
    const rows = await listRecommendedAiWidgets("architecture_construction", permissions);
    expect(rows.map((row) => row.id)).toEqual(["general", "app", "feature"]);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("business_id IS NULL"), ["architecture_construction"]);
    expect(mocks.apps).toHaveBeenCalledWith("business-a");
    expect(mocks.workspace).toHaveBeenCalledWith("business-a", permissions);
  });

  it("withholds affected offers on a failed availability read or a disabled feature", async () => {
    mocks.apps.mockRejectedValueOnce(new Error("unavailable"));
    mocks.workspace.mockResolvedValueOnce({ eligible: true, serviceEnabled: false, deploymentSupported: true });
    const rows = await listRecommendedAiWidgets("architecture_construction", permissions);
    expect(rows.map((row) => row.id)).toEqual(["general"]);
  });

  it("does not read tenant data without an active scope or resolve unused gates", async () => {
    mocks.tenant.mockReturnValueOnce(null);
    expect(await listRecommendedAiWidgets("food_service", permissions)).toEqual([]);
    expect(mocks.query).not.toHaveBeenCalled();
    mocks.query.mockResolvedValueOnce({ rows: [offers[0]] });
    expect(await listRecommendedAiWidgets("food_service", permissions)).toHaveLength(1);
    expect(mocks.workspace).not.toHaveBeenCalled();
    expect(mocks.apps).not.toHaveBeenCalled();
  });
});
