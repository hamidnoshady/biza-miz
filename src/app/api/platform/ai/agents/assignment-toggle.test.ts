import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ guard: vi.fn(), audit: vi.fn(), toggle: vi.fn() }));
vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.guard,
  platformAudit: mocks.audit,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/ai-system-agents", () => ({ setAgentAssignmentEnabled: mocks.toggle }));

const adminId = "725448f2-e2d8-468f-aa68-a3d2c12f462b";
const assignment = {
  id: "60ef3504-26d7-47a2-9439-1bfb42f8b808",
  agentId: "4fd65dcd-1bae-431b-a0a6-b828a9ea2ee7",
  businessId: "52cc20bb-2349-46ae-ab26-5bcfae9f9e48",
  businessType: null,
  enabled: false,
};

function disableAssignment() {
  return POST(new NextRequest("http://localhost/api/platform/ai/agents", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.42", "user-agent": "Assignment audit test" },
    body: JSON.stringify({ action: "assignment-enabled", id: assignment.id, enabled: false }),
  }));
}

describe("platform agent assignment toggle", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("rejects a denied manager capability before persistence or audit", async () => {
    mocks.guard.mockResolvedValue({ session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });
    const response = await disableAssignment();
    expect(response.status).toBe(403);
    expect(mocks.guard).toHaveBeenCalledWith("ai.config.manage");
    expect(mocks.toggle).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("audits the disabled assignment with the authenticated manager and the store's transaction client", async () => {
    mocks.guard.mockResolvedValue({ session: { padmin: adminId, email: "admin@example.test" }, error: null });
    const client = { query: vi.fn() };
    mocks.toggle.mockImplementation(async (_input, audit) => {
      await audit(assignment, client);
      return assignment;
    });

    const response = await disableAssignment();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ assignment });
    expect(mocks.guard).toHaveBeenCalledWith("ai.config.manage");
    expect(mocks.toggle).toHaveBeenCalledTimes(1);
    expect(mocks.toggle).toHaveBeenCalledWith({ id: assignment.id, enabled: false }, expect.any(Function));
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0][1]).toBe(client);
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({
      adminId, action: "ai.agent.assignment_toggled", entity: "ai_agent_assignments",
      entityId: assignment.id, businessId: assignment.businessId,
      payload: { agentId: assignment.agentId, businessType: null, enabled: false },
      ipAddress: "203.0.113.42", userAgent: "Assignment audit test",
    });
  });
});
