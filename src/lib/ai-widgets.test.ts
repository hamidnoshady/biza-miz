/**
 * Workspace recommendations follow the same deployment, industry, service and
 * permission gates as Workspace itself (issue #1110).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listRecommendedAiWidgets, normalizeWidgetInput, updateAiWidget } from "./ai-widgets";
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

it("updates the widget by id, business and actor in that bind order", async () => {
  const patch = normalizeWidgetInput({ name: "Widget", prompt: "Summarize pending work" });
  mocks.query.mockResolvedValueOnce({ rows: [{ id: "widget-a", name: "Widget" }] });

  await expect(updateAiWidget("business-a", "actor-a", "widget-a", patch, permissions))
    .resolves.toMatchObject({ id: "widget-a", name: "Widget" });
  expect(mocks.query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("WHERE id = $1 AND business_id = $2 AND actor_user_id = $3 AND archived_at IS NULL"),
    ["widget-a", "business-a", "actor-a", "Widget", "", "all", null, "Summarize pending work", "summary", [], 1, 1, null, null],
  );
});

describe("recommended widgets with the real Workspace access decision", () => {
  it("withholds a universal Workspace widget on a local site even when industry and service are eligible", async () => {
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

    expect(await listRecommendedAiWidgets("architecture_construction", permissions)).toEqual([]);
    expect(mocks.workspace).toHaveBeenCalledWith("business-a", permissions);
  });

  it("offers a universal Workspace widget on a central cloud deployment", async () => {
    const decision = resolveWorkspaceAccessDecision({
      industry: "architecture_construction",
      deploymentProfile: "cloud",
      runtimeRole: "central",
      serviceEnabled: true,
      permissions,
    });
    expect(decision).toMatchObject({ deploymentSupported: true, available: true, reason: null });
    mocks.workspace.mockResolvedValue(decision);

    const rows = await listRecommendedAiWidgets("architecture_construction", permissions);
    expect(rows.map((row) => row.id)).toEqual([universalWorkspaceOffer.id]);
  });

  it("withholds the widget for an ineligible industry", async () => {
    expect(await listRecommendedAiWidgets("food_service", permissions)).toEqual([]);
    expect(mocks.workspace).not.toHaveBeenCalled();
  });

  it("withholds the widget without workspace.view even on a supported deployment", async () => {
    const withoutWorkspaceView = new Set([PERMISSIONS.aiUse]);
    mocks.workspace.mockResolvedValue(resolveWorkspaceAccessDecision({
      industry: "architecture_construction",
      deploymentProfile: "cloud",
      runtimeRole: "central",
      serviceEnabled: true,
      permissions: withoutWorkspaceView,
    }));
    expect(await listRecommendedAiWidgets("architecture_construction", withoutWorkspaceView)).toEqual([]);
  });
});
