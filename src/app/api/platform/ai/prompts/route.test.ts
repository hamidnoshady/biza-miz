import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { platformAudit, requirePlatformCapability } from "@/lib/platform-auth";
import { previewSystemPrompt } from "@/lib/ai-prompt-resolver";
import { getPromptVersion, publishPromptVersion, savePromptDraft, type PromptVersionRow } from "@/lib/ai-prompt-store";
import { GET, POST } from "./route";

vi.mock("@/lib/platform-auth", () => ({ requirePlatformCapability: vi.fn(), platformAudit: vi.fn() }));
vi.mock("@/lib/ai-prompt-resolver", () => ({ agentPromptScope: vi.fn(), previewSystemPrompt: vi.fn() }));
vi.mock("@/lib/ai-prompt-store", () => ({
  isPromptScopeKey: (key: unknown) => key === "base",
  PROMPT_SCOPES: [{ key: "base", label: "پایه", hint: "" }],
  listPromptVersions: vi.fn(),
  publishPromptVersion: vi.fn(),
  retirePromptVersion: vi.fn(),
  rollbackPromptVersion: vi.fn(),
  savePromptDraft: vi.fn(),
  getPromptVersion: vi.fn(),
}));
vi.mock("@/lib/ai-system-agents", () => ({ listSystemAgents: vi.fn() }));

const path = "https://app.test/api/platform/ai/prompts";
const request = (body: unknown) => new NextRequest(path, {
  method: "POST", body: JSON.stringify(body),
  headers: { "x-forwarded-for": "203.0.113.43", "user-agent": "Prompt audit test" },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformCapability).mockResolvedValue({ session: { padmin: "admin", email: "admin@example.test" }, error: null } as never);
});

describe("Superadmin prompt scope and publication guards", () => {
  it("checks read and manage capabilities before loading or modifying prompt text", async () => {
    vi.mocked(requirePlatformCapability).mockImplementation(async () => ({
      session: null, error: Response.json({ error: "forbidden" }, { status: 403 }),
    }) as never);
    expect((await GET(new NextRequest(`${path}?previewScope=base`))).status).toBe(403);
    expect((await POST(request({ action: "draft", scopeKey: "base", text: "draft" }))).status).toBe(403);
    expect(requirePlatformCapability).toHaveBeenNthCalledWith(1, "ai.read");
    expect(requirePlatformCapability).toHaveBeenNthCalledWith(2, "ai.config.manage");
    expect(previewSystemPrompt).not.toHaveBeenCalled();
    expect(savePromptDraft).not.toHaveBeenCalled();
  });

  it("rejects an invalid preview scope before invoking the composer", async () => {
    expect((await GET(new NextRequest(`${path}?previewScope=invalid`))).status).toBe(400);
    expect(previewSystemPrompt).not.toHaveBeenCalled();
  });

  it("uses the requested active profile for a memory-free preview", async () => {
    vi.mocked(previewSystemPrompt).mockResolvedValue({ systemPrompt: "preview", layers: {} } as never);
    const response = await GET(new NextRequest(`${path}?previewScope=base&mode=thinking`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(previewSystemPrompt).toHaveBeenCalledWith("base", "thinking");
  });

  it("requires ai.config.manage for a saved-draft preview and never writes", async () => {
    const draftId = "01234567-89ab-4def-8123-456789abcdef";
    vi.mocked(requirePlatformCapability)
      .mockResolvedValueOnce({ session: { padmin: "admin", email: "admin@example.test" }, error: null } as never)
      .mockResolvedValueOnce({ session: null, error: Response.json({ error: "forbidden" }, { status: 403 }) } as never);
    const response = await GET(new NextRequest(`${path}?previewScope=base&previewDraft=${draftId}`));
    expect(response.status).toBe(403);
    expect(requirePlatformCapability).toHaveBeenNthCalledWith(1, "ai.read");
    expect(requirePlatformCapability).toHaveBeenNthCalledWith(2, "ai.config.manage");
    expect(getPromptVersion).not.toHaveBeenCalled();
    expect(previewSystemPrompt).not.toHaveBeenCalled();
  });

  it("rejects a mismatched, non-draft or malformed saved-draft preview", async () => {
    const draftId = "01234567-89ab-4def-8123-456789abcdef";
    expect((await GET(new NextRequest(`${path}?previewScope=base&previewDraft=not-a-uuid`))).status).toBe(400);
    vi.mocked(getPromptVersion).mockResolvedValueOnce({
      id: draftId, scopeKey: "base", state: "published", text: "live", version: 2,
    } as never);
    expect((await GET(new NextRequest(`${path}?previewScope=base&previewDraft=${draftId}`))).status).toBe(409);
    vi.mocked(getPromptVersion).mockResolvedValueOnce({
      id: draftId, scopeKey: "mode:thinking", state: "draft", text: "draft", version: 2,
    } as never);
    expect((await GET(new NextRequest(`${path}?previewScope=base&previewDraft=${draftId}`))).status).toBe(409);
    expect(previewSystemPrompt).not.toHaveBeenCalled();
  });

  it("substitutes a matching saved draft in memory for the management preview", async () => {
    const draftId = "01234567-89ab-4def-8123-456789abcdef";
    const draft = { id: draftId, scopeKey: "base", state: "draft", text: "draft only", version: 4 };
    vi.mocked(getPromptVersion).mockResolvedValueOnce(draft as never);
    vi.mocked(previewSystemPrompt).mockResolvedValueOnce({
      systemPrompt: "draft preview", layers: {},
      previewLayer: { scopeKey: "base", text: "draft only", source: "draft" },
    } as never);
    const response = await GET(new NextRequest(`${path}?previewScope=base&previewDraft=${draftId}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      previewLayer: { scopeKey: "base", text: "draft only", source: "draft" },
    });
    expect(previewSystemPrompt).toHaveBeenCalledWith("base", "auto", draft);
  });

  it("passes the request metadata to the audit in the publisher's transaction", async () => {
    const client = { query: vi.fn() } as unknown as PoolClient;
    const version: PromptVersionRow = {
      id: "01234567-89ab-4def-8123-456789abcdef", scopeKey: "base", version: 1,
      text: "prompt", notes: "", state: "published", createdBy: "admin@example.test",
      publishedBy: "admin@example.test", publishedAt: "2026-12-27T12:00:00Z", createdAt: "2026-12-27T11:00:00Z",
    };
    vi.mocked(publishPromptVersion).mockImplementationOnce(async ({ audit }) => {
      await audit?.(version, client);
      return { ok: true, published: version, retired: null };
    });
    expect((await POST(request({ action: "publish", id: version.id }))).status).toBe(200);
    expect(platformAudit).toHaveBeenCalledWith(expect.objectContaining({
      adminId: "admin", action: "ai.prompt.published", entityId: version.id,
      ipAddress: "203.0.113.43", userAgent: "Prompt audit test",
    }), client);
  });

  it("sends the reviewed draft and live-version expectation to the transactional publisher", async () => {
    vi.mocked(publishPromptVersion).mockResolvedValue({ ok: false, error: "prompt_publish_conflict" });
    const id = "01234567-89ab-4def-8123-456789abcdef";
    const response = await POST(request({ action: "publish", id, expectedPublishedId: null }));
    expect(response.status).toBe(409);
    expect(publishPromptVersion).toHaveBeenCalledWith(expect.objectContaining({
      id, requiredState: "draft", expectedPublishedId: null, audit: expect.any(Function),
    }));
  });
});
