import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(), audit: vi.fn(), change: vi.fn(), create: vi.fn(), assign: vi.fn(), list: vi.fn(), assignments: vi.fn(),
}));
vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.guard,
  platformAudit: mocks.audit,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/ai-system-agents", () => ({
  createSystemAgent: mocks.create,
  changeSystemAgentVersion: mocks.change,
  listAdminSystemAgents: mocks.list,
  listAgentAssignments: mocks.assignments,
  createAgentAssignment: mocks.assign,
  setAgentAssignmentEnabled: vi.fn(),
}));

const ID = "725448f2-e2d8-468f-aa68-a3d2c12f462b";
const post = (body: Record<string, unknown>) => POST(new NextRequest("http://localhost/api/platform/ai/agents", {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.42", "user-agent": "Agent audit test" },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.guard.mockResolvedValue({ session: { email: "admin@example.test", padmin: ID }, error: null });
});

describe("platform agents API", () => {
  it("returns the registry with the platform read capability and no caching", async () => {
    mocks.list.mockResolvedValue([]);
    mocks.assignments.mockResolvedValue([]);
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.guard).toHaveBeenCalledWith("ai.read");
    expect(await response.json()).toMatchObject({ agents: [], assignments: [], registry: { tools: expect.any(Array), apps: expect.any(Array) } });
  });

  it("does not reach version writes without platform config capability", async () => {
    mocks.guard.mockResolvedValue({ session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });
    expect((await post({ action: "rollback", id: ID })).status).toBe(403);
    expect(mocks.guard).toHaveBeenCalledWith("ai.config.manage");
    expect(mocks.change).not.toHaveBeenCalled();
  });

  it.each([
    ["create", "allowedTools", ["unknown-tool"], "agent_invalid"],
    ["update", "allowedActions", ["unknown.action"], "agent_invalid"],
    ["update", "requiredPermissions", ["unknown.permission"], "agent_invalid"],
    ["update", "defaultMode", "unknown-mode", "agent_invalid"],
    ["update", "allowedModes", ["deep_research"], "mode_retired"],
    ["assign", "preferredMode", "unknown-mode", "agent_invalid"],
  ])("rejects %s with an invalid %s before touching persistence", async (action, field, value, error) => {
    const response = await post({ action, id: ID, agentId: ID, agentKey: "sales-agent", name: "فروش", prompt: "فروش", businessType: "food_service", [field]: value });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error, field });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
    expect(mocks.assign).not.toHaveBeenCalled();
  });

  it("passes the confirmed version through and audits rollback with the authenticated actor", async () => {
    const client = { query: vi.fn() };
    const agent = { id: ID, agentKey: "sales-agent", state: "published", version: 3 };
    mocks.change.mockImplementation(async ({ audit }) => {
      await audit(agent, client, 1);
      return agent;
    });
    const response = await post({ action: "rollback", id: ID, expectedVersion: 2 });
    expect(response.status).toBe(200);
    expect(mocks.change).toHaveBeenCalledWith(expect.objectContaining({ action: "rollback", id: ID, actor: "admin@example.test", expectedVersion: 2 }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      adminId: ID, action: "ai.agent.rolled_back", payload: { agentKey: "sales-agent", version: 3, state: "published", sourceVersion: 1 },
      ipAddress: "203.0.113.42", userAgent: "Agent audit test",
    }), client);
  });
});
