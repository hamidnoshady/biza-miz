import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updatePlatformAiMode } from "@/lib/ai-control-plane";
import { PUT } from "./route";

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: async () => ({ session: { email: "admin@example.test" } }),
}));
vi.mock("@/lib/ai-control-plane", () => ({ updatePlatformAiMode: vi.fn(async () => ({ mode: "auto" })) }));
vi.mock("@/lib/ai-gateway-service", () => ({}));

function save(patch: Record<string, unknown>) {
  return PUT(new NextRequest("https://example.test/api/platform/ai/modes", {
    method: "PUT", body: JSON.stringify({ mode: "auto", ...patch }),
  }));
}

describe("platform runtime mode patches", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it.each([{ modelAlias: null }, { modelAlias: 42 }, { isActive: "false" }, { isActive: null },
    { temperature: "1" }, { maxOutputTokens: [] }])("rejects malformed fields without partial writes: %j", async (patch) => {
    expect((await save({ temperature: null, ...patch })).status).toBe(400);
    expect(updatePlatformAiMode).not.toHaveBeenCalled();
  });

  it("preserves blank alias, false, explicit reset and omitted limit", async () => {
    expect((await save({ modelAlias: "", isActive: false, temperature: null })).status).toBe(200);
    expect(updatePlatformAiMode).toHaveBeenCalledWith({
      mode: "auto", updatedBy: "admin@example.test", modelAlias: "", isActive: false,
      temperature: null, maxOutputTokens: undefined,
    });
  });
});
