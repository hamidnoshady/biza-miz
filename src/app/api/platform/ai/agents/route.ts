import { NextResponse, type NextRequest } from "next/server";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { platformAiAuditMeta } from "@/lib/platform-ai-audit-meta";
import type { PoolClient } from "@/lib/db";
import { agentAdminRegistry } from "@/lib/ai-agent-admin-registry";
import {
  AgentAdminError,
  assertAgentAssignment,
  isAgentId,
  readAgentPatch,
} from "@/lib/ai-agent-admin-validation";
import { isAiChatMode } from "@/lib/ai-runtime-modes-shared";
import {
  changeSystemAgentVersion,
  createAgentAssignment,
  createSystemAgent,
  listAdminSystemAgents,
  listAgentAssignments,
  setAgentAssignmentEnabled,
  type AgentAssignment,
  type SystemAgent,
} from "@/lib/ai-system-agents";

// Only platform admins may manage versions or assign them to businesses. A live
// row is not a permission grant; the tenant runtime still checks every scope.
export const GET = withPlatformScope(async () => {
  const guard = await requirePlatformCapability("ai.read");
  if (guard.error) return guard.error;
  const [agents, assignments] = await Promise.all([listAdminSystemAgents(), listAgentAssignments()]);
  return NextResponse.json({ agents, assignments, registry: agentAdminRegistry }, {
    headers: { "Cache-Control": "no-store" },
  });
});

export const POST = withPlatformScope(async (request: NextRequest) => {
  const guard = await requirePlatformCapability("ai.config.manage");
  if (guard.error) return guard.error;
  const payload: unknown = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const body = payload as Record<string, unknown>;
  const action = body.action;
  const actor = guard.session.email;
  const auditMeta = platformAiAuditMeta(request);
  const auditAgent = (event: string) => (agent: SystemAgent, client: PoolClient, sourceVersion?: number) => platformAudit({
    ...auditMeta,
    adminId: guard.session.padmin,
    action: `ai.agent.${event}`,
    entity: "ai_system_agents",
    entityId: agent.stableId ?? agent.id,
    payload: { agentKey: agent.agentKey, version: agent.version, state: agent.state, sourceVersion },
  }, client);
  const auditAssignment = (event: string) => (assignment: AgentAssignment, client: PoolClient) => platformAudit({
    ...auditMeta,
    adminId: guard.session.padmin,
    action: `ai.agent.${event}`,
    entity: "ai_agent_assignments",
    entityId: assignment.id,
    businessId: assignment.businessId,
    payload: { agentId: assignment.agentId, businessType: assignment.businessType, enabled: assignment.enabled },
  }, client);

  try {
    if (action === "create") {
      const config = readAgentPatch(body);
      const agent = await createSystemAgent({
        ...config, agentKey: typeof body.agentKey === "string" ? body.agentKey : "", name: config.name ?? "", createdBy: actor,
      }, auditAgent("created"));
      return NextResponse.json({ agent }, { status: 201 });
    }

    if (action === "update" || action === "publish" || action === "retire" || action === "rollback") {
      if (!isAgentId(body.id)) throw new AgentAdminError("id_required", 400);
      const { expectedVersion, expectedUpdatedAt } = body;
      if (expectedVersion !== undefined && (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        throw new AgentAdminError("invalid_request", 400);
      }
      if (expectedUpdatedAt !== undefined && (typeof expectedUpdatedAt !== "string" || !Number.isFinite(Date.parse(expectedUpdatedAt)))) {
        throw new AgentAdminError("invalid_request", 400);
      }
      const event = { update: "edited", publish: "published", retire: "retired", rollback: "rolled_back" }[action];
      const agent = await changeSystemAgentVersion({
        id: body.id, action, actor, expectedVersion, expectedUpdatedAt,
        patch: action === "update" ? readAgentPatch(body) : undefined,
        audit: auditAgent(event),
      });
      if (!agent) throw new AgentAdminError("agent_not_found", 404);
      return NextResponse.json({ agent });
    }

    if (action === "assign") {
      assertAgentAssignment(body);
      const assignment = await createAgentAssignment({
        agentId: body.agentId as string,
        businessId: typeof body.businessId === "string" ? body.businessId : null,
        businessType: typeof body.businessType === "string" ? body.businessType : null,
        prompt: body.prompt as string,
        appFocus: typeof body.appFocus === "string" ? body.appFocus : undefined,
        requiredPermissions: body.requiredPermissions as string[] | undefined,
        requiredApps: body.requiredApps as string[] | undefined,
        requiredFeatures: body.requiredFeatures as string[] | undefined,
        preferredMode: isAiChatMode(body.preferredMode) ? body.preferredMode : null,
        createdBy: actor,
      }, auditAssignment("assigned"));
      return NextResponse.json({ assignment }, { status: 201 });
    }

    if (action === "assignment-enabled") {
      if (!isAgentId(body.id) || typeof body.enabled !== "boolean") throw new AgentAdminError("assignment_invalid", 400);
      const assignment = await setAgentAssignmentEnabled({ id: body.id, enabled: body.enabled }, auditAssignment("assignment_toggled"));
      if (!assignment) throw new AgentAdminError("assignment_not_found", 404);
      return NextResponse.json({ assignment });
    }

    throw new AgentAdminError("action_unknown", 400);
  } catch (error) {
    if (error instanceof AgentAdminError) {
      return NextResponse.json({ error: error.code, field: error.field, message: error.message || undefined }, { status: error.status });
    }
    if (error && typeof error === "object" && "constraint" in error && error.constraint === "ai_agent_assignments_business_id_fkey") {
      return NextResponse.json({ error: "agent_invalid", field: "businessId", message: "این کسب‌وکار پیدا نشد." }, { status: 400 });
    }
    throw error;
  }
});
