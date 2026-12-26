/**
 * Regression coverage for the real `workspaceAccessFor` decision shape on a
 * site/local test runtime: the deployment axis is false while the industry
 * and service axes are true. Recommendations must still reach an eligible
 * Workspace tenant, while universal Workspace offers stay withheld from an
 * ineligible industry or a caller without `workspace.view`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listRecommendedAiWidgets } from "./ai-widgets";
import { PERMISSIONS, type Permission } from "./permissions";
import { resolveWorkspaceAccessDecision } from "./workspace-access";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tenant: vi.fn(),
  apps: vi.fn(),
  workspace: vi.fn(),
}));
vi.mock("./db", () => ({ query: mocks.query }));
vi.mock("./tenant-context", () => ({ getTenantBusinessId: mocks.tenant }));
vi.mock("./app-availability-service", () => ({ effectiveAppAvailability: mocks.apps }));
vi.mock("./workspace-access", async () => {
  const actual = await vi.importActual<typeof import("./workspace-access")>("./workspace-access");
  return { ...actual, workspaceAccessFor: mocks.workspace };
});

const permissions = new Set<Permission>([
  PERMISSIONS.aiUse,
  PERMISSIONS.workspaceView,
]);
const universalWorkspaceOffer = {
  id: "workspace-universal",
  name: "ویجت میز کار",
  description: "",
  industry: "all",
  source_app: "workspace",
  prompt: "پرسش",
  output_format: "summary",
  required_permissions: ["workspace.view"],
  default_width: 1,
  default_height: 1,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tenant.mockReturnValue("business-a");
  mocks.query.mockResolvedValue({ rows: [universalWorkspaceOffer] });
  mocks.apps.mockResolvedValue({});
});

describe("recommended widgets with the real Workspace access decision", () => {
  it("offers a universal Workspace widget when only the deployment axis is false", async () => {
    const decision = resolveWorkspaceAccessDecision({
      industry: "architecture_construction",
      deploymentProfile: "local",
      runtimeRole: "site",
      serviceEnabled: true,
      permissions,
    });
    expect(decision).toMatchObject({
      eligible: true,
      serviceEnabled: true,
      deploymentSupported: false,
      available: false,
      reason: "DEPLOYMENT_UNSUPPORTED",
    });
    mocks.workspace.mockResolvedValue(decision);

    const rows = await listRecommendedAiWidgets("architecture_construction", permissions);
    expect(rows.map((row) => row.id)).toEqual([universalWorkspaceOffer.id]);
    expect(mocks.workspace).toHaveBeenCalledWith("business-a", permissions);
  });

  it("still withholds it for an ineligible industry or a caller without workspace.view", async () => {
    mocks.workspace.mockResolvedValue(resolveWorkspaceAccessDecision({
      industry: "food_service",
      deploymentProfile: "local",
      runtimeRole: "site",
      serviceEnabled: true,
      permissions,
    }));
    expect(await listRecommendedAiWidgets("food_service", permissions)).toEqual([]);
    expect(mocks.workspace).not.toHaveBeenCalled();

    mocks.workspace.mockResolvedValue(resolveWorkspaceAccessDecision({
      industry: "architecture_construction",
      deploymentProfile: "local",
      runtimeRole: "site",
      serviceEnabled: true,
      permissions,
    }));
    expect(await listRecommendedAiWidgets("architecture_construction", new Set([PERMISSIONS.aiUse]))).toEqual([]);
  });
});
