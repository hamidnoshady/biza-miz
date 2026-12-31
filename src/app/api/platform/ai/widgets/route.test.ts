/**
 * Issue #799 §22 — the platform widget-catalogue route's boundary.
 *
 * The service is covered against a real database in
 * `integration/ai-widget-admin.integration.test.ts`; what is asserted here is
 * the part a reviewer of the console cares about: reading rides `ai.read`,
 * every write rides `ai.config.manage` (so an AI reader cannot rewrite what
 * every tenant of an industry is offered), a malformed id is a 404 rather than
 * a Postgres cast error, and the audit entry is written with the admin who did
 * it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";
import { PATCH } from "./[id]/route";
import { listAiWidgetTemplates, saveAiWidgetTemplate, setAiWidgetTemplateEnabled } from "@/lib/ai-widget-admin";
import { platformAudit, requirePlatformCapability } from "@/lib/platform-auth";

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: vi.fn(async (cap: string) => {
    if (cap === "ai.config.manage" || cap === "ai.read") {
      return { session: { padmin: "admin-1", role: "owner" } };
    }
    return { error: new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }) };
  }),
  withPlatformScope: (fn: (req: NextRequest, ctx?: unknown) => Promise<Response>) => fn,
  platformAudit: vi.fn(async () => {}),
}));

vi.mock("@/lib/ai-widget-admin", () => ({
  listAiWidgetTemplates: vi.fn(async () => [
    {
      id: "11111111-1111-1111-1111-111111111111",
      name: "نقاط عطف پیش رو",
      description: "",
      industry: "architecture_construction",
      sourceApp: "workspace",
      prompt: "…",
      outputFormat: "bullets",
      requiredPermissions: ["workspace.view"],
      defaultWidth: 2,
      defaultHeight: 1,
      enabled: true,
      version: 1,
      createdBy: "system",
      createdAt: "2026-10-04T00:00:00.000Z",
      updatedAt: "2026-10-04T00:00:00.000Z",
    },
  ]),
  saveAiWidgetTemplate: vi.fn(async () => ({
    ok: true as const,
    template: {
      id: "22222222-2222-2222-2222-222222222222",
      name: "حاشیهٔ پروژه",
      description: "",
      industry: "architecture_construction",
      sourceApp: "workspace",
      prompt: "…",
      outputFormat: "metric",
      requiredPermissions: ["workspace.view"],
      defaultWidth: 2,
      defaultHeight: 1,
      enabled: true,
      version: 1,
      createdBy: "platform:admin-1",
      createdAt: "2026-10-04T00:00:00.000Z",
      updatedAt: "2026-10-04T00:00:00.000Z",
    },
  })),
  setAiWidgetTemplateEnabled: vi.fn(async (_id: string, enabled: boolean) => ({
    id: "11111111-1111-1111-1111-111111111111",
    name: "نقاط عطف پیش رو",
    description: "",
    industry: "architecture_construction",
    sourceApp: "workspace",
    prompt: "…",
    outputFormat: "bullets",
    requiredPermissions: ["workspace.view"],
    defaultWidth: 2,
    defaultHeight: 1,
    enabled,
    version: 2,
    createdBy: "system",
    createdAt: "2026-10-04T00:00:00.000Z",
    updatedAt: "2026-10-04T00:00:00.000Z",
  })),
}));

// Use the production transaction wrapper with a fake connection, never a live DB.
const client = { query: vi.fn(), release: vi.fn() };
const templateId = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  client.query.mockReset().mockResolvedValue({ rows: [] });
  vi.stubGlobal("pgPool", { connect: vi.fn(async () => client) });
});

afterEach(() => vi.unstubAllGlobals());

function statusRequest(enabled: boolean) {
  return PATCH(new NextRequest(`http://localhost:3000/api/platform/ai/widgets/${templateId}`, {
    method: "PATCH", body: JSON.stringify({ enabled }),
  }), { params: Promise.resolve({ id: templateId }) });
}

function jsonRequest(body: unknown): NextRequest {
  return new NextRequest(new URL("http://localhost:3000/api/platform/ai/widgets"), {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.44", "user-agent": "Widget audit test" },
  });
}

describe("the platform recommended-widgets route", () => {
  it("lists the catalogue with industry labels for ai.read", async () => {
    const response = await GET();
    const body = (await response.json()) as { templates: unknown[]; industries: unknown[] };
    expect(response.status).toBe(200);
    expect(body.templates).toHaveLength(1);
    expect(body.industries.length).toBeGreaterThan(0);
    expect(requirePlatformCapability).toHaveBeenCalledWith("ai.read");
  });

  it("denies the catalogue before data access and writes before validation or audit", async () => {
    const denied = () => ({ session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) });
    vi.mocked(requirePlatformCapability).mockResolvedValueOnce(denied()).mockResolvedValueOnce(denied());
    expect((await GET()).status).toBe(403);
    expect((await POST(jsonRequest({ name: "نام", prompt: "پرسش" }))).status).toBe(403);
    expect(listAiWidgetTemplates).not.toHaveBeenCalled();
    expect(saveAiWidgetTemplate).not.toHaveBeenCalled();
    expect(platformAudit).not.toHaveBeenCalled();
  });

  it("returns field-level registry errors without auditing a write", async () => {
    const failure = { ok: false, error: "unknown_permission", fields: { requiredPermissions: "مجوز ناشناخته" } } as const;
    vi.mocked(saveAiWidgetTemplate).mockResolvedValueOnce(failure);
    const response = await POST(jsonRequest({ name: "نام", prompt: "پرسش", requiredPermissions: ["no.such.permission"] }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: failure.error, fields: failure.fields });
    expect(platformAudit).not.toHaveBeenCalled();
  });

  it("rejects malformed bodies and non-string ids without saving or auditing", async () => {
    for (const body of [null, "hello", []]) expect((await POST(jsonRequest(body))).status).toBe(400);
    expect((await POST(jsonRequest({ id: 123, name: "x", prompt: "y" }))).status).toBe(404);
    expect(saveAiWidgetTemplate).not.toHaveBeenCalled();
    expect(platformAudit).not.toHaveBeenCalled();
  });

  it("writes only with ai.config.manage, and audits the create", async () => {
    const response = await POST(jsonRequest({ name: "حاشیهٔ پروژه", prompt: "…" }));
    expect(response.status).toBe(201);
    expect(requirePlatformCapability).toHaveBeenCalledWith("ai.config.manage");
    expect(saveAiWidgetTemplate).toHaveBeenCalledWith(
      "admin-1",
      expect.objectContaining({ name: "حاشیهٔ پروژه" }),
    );
    expect(platformAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_widget_template.create", entity: "ai_widget_templates",
        ipAddress: "203.0.113.44", userAgent: "Widget audit test",
      }), client,
    );
  });

  it("returns a stale-edit conflict without writing an audit entry", async () => {
    vi.mocked(saveAiWidgetTemplate).mockResolvedValueOnce({ ok: false, error: "version_conflict" });
    const response = await POST(jsonRequest({ id: templateId, name: "نام", prompt: "پرسش", expectedVersion: 1 }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "version_conflict" });
    expect(platformAudit).not.toHaveBeenCalled();
  });

  it.each(["create", "update", "enable", "retire"] as const)("keeps %s and its audit in one transaction", async (operation) => {
    const real = await vi.importActual<typeof import("@/lib/ai-widget-admin")>("@/lib/ai-widget-admin");
    const changesStatus = operation === "retire" || operation === "enable";
    const perform = () => changesStatus
      ? statusRequest(operation === "enable")
      : POST(jsonRequest({ name: "نام", prompt: "پرسش", ...(operation === "update" ? { id: templateId } : {}) }));
    const useRealStore = () => {
      if (changesStatus) vi.mocked(setAiWidgetTemplateEnabled).mockImplementationOnce(real.setAiWidgetTemplateEnabled);
      else vi.mocked(saveAiWidgetTemplate).mockImplementationOnce(real.saveAiWidgetTemplate);
      client.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{
        id: templateId, name: "نام", industry: "all", source_app: "all", enabled: operation !== "retire", version: 2,
      }] });
    };
    const sql = () => client.query.mock.calls.map(([statement]) => statement);
    const write = expect.stringContaining(operation === "create" ? "INSERT INTO ai_widget_templates" : "UPDATE ai_widget_templates");
    const audit = "INSERT INTO platform_audit_log";

    useRealStore();
    vi.mocked(platformAudit).mockImplementationOnce(async (_entry, tx) => {
      expect(tx).toBe(client);
      await tx!.query(audit, []);
    });
    expect((await perform()).status).toBe(operation === "create" ? 201 : 200);
    expect(sql()).toEqual(["BEGIN", write, audit, "COMMIT"]);

    client.query.mockClear();
    useRealStore();
    client.query.mockRejectedValueOnce(new Error("audit write failed"));
    vi.mocked(platformAudit).mockImplementationOnce(async (_entry, tx) => {
      expect(tx).toBe(client);
      await tx!.query(audit, []);
    });
    await expect(perform()).rejects.toThrow("audit write failed");
    expect(sql()).toEqual(["BEGIN", write, audit, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(2);
  });

  it("refuses a malformed id with 404 rather than a database cast error", async () => {
    const response = await POST(jsonRequest({ id: "not-a-uuid", name: "x", prompt: "y" }));
    expect(response.status).toBe(404);
    expect(saveAiWidgetTemplate).not.toHaveBeenCalled();
  });

  it("offers and retires through PATCH, and audits which way it went", async () => {
    const enabled = await PATCH(
      new NextRequest(new URL("http://localhost:3000/api/platform/ai/widgets/11111111-1111-1111-1111-111111111111"), {
        method: "PATCH",
        body: JSON.stringify({ enabled: true }),
        headers: { "x-forwarded-for": "203.0.113.45", "user-agent": "Widget status test" },
      }),
      { params: Promise.resolve({ id: "11111111-1111-1111-1111-111111111111" }) },
    );
    expect(enabled.status).toBe(200);
    expect(setAiWidgetTemplateEnabled).toHaveBeenCalledWith(
      "11111111-1111-1111-1111-111111111111",
      true,
    );
    expect(platformAudit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "ai_widget_template.enable", ipAddress: "203.0.113.45", userAgent: "Widget status test",
      }), client,
    );

    const bad = await PATCH(
      new NextRequest(new URL("http://localhost:3000/api/platform/ai/widgets/11111111-1111-1111-1111-111111111111"), {
        method: "PATCH",
        body: JSON.stringify({ enabled: "yes" }),
      }),
      { params: Promise.resolve({ id: "11111111-1111-1111-1111-111111111111" }) },
    );
    expect(bad.status).toBe(400);

    const smuggled = await PATCH(
      new NextRequest(new URL("http://localhost:3000/api/platform/ai/widgets/11111111-1111-1111-1111-111111111111"), {
        method: "PATCH",
        body: JSON.stringify({ enabled: true, sourceApp: "not.a.real.app" }),
      }),
      { params: Promise.resolve({ id: "11111111-1111-1111-1111-111111111111" }) },
    );
    expect(smuggled.status).toBe(400);
    expect(setAiWidgetTemplateEnabled).toHaveBeenCalledTimes(1);
    expect(platformAudit).toHaveBeenCalledTimes(1);
  });
});
