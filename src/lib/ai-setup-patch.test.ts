import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "./ai";
import { runAgentTurn } from "./ai-service";
import { getSetupFieldSchema } from "./setup-fields";

const config = {
  ...defaultConfig("litellm"),
  enabled: true,
  apiKey: "test-key",
  baseUrl: "https://provider.example/v1",
};

function providerReply(message: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      choices: [{ message }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("wizard field-patch turn (GitHub #1586)", () => {
  it("returns a field patch and never executes a setup business mutation", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      providerReply({
        content: "نام کسب‌وکار ثبت شد؛ نام شعبهٔ اول چه باشد؟",
        tool_calls: [
          {
            id: "patch-1",
            type: "function",
            function: {
              name: "propose_setup_fields",
              arguments: JSON.stringify({
                fields: { businessName: "کافه بهار" },
                summary: "نام کسب‌وکار",
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const readTool = vi.fn(async () => ({ ok: true, data: {} }));

    const reply = await runAgentTurn({
      config,
      mode: "wizard",
      promptContext: { mode: "wizard", currentStep: "business", industry: "food_service" },
      messages: [{ role: "user", content: "نامش کافه بهار است" }],
      wizardSchema: getSetupFieldSchema("business"),
      executeReadTool: readTool,
    });

    expect(reply.proposedAction).toBeNull();
    expect(reply.setupFieldPatch).toEqual({
      fields: { businessName: "کافه بهار" },
      summary: "نام کسب‌وکار",
    });
    expect(readTool).not.toHaveBeenCalled();
    const firstPayload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const toolNames = firstPayload.tools.map((tool: { function: { name: string } }) => tool.function.name);
    expect(toolNames).toContain("propose_setup_fields");
    expect(toolNames).not.toContain("propose_action");
    const fieldTool = firstPayload.tools.find(
      (tool: { function: { name: string } }) => tool.function.name === "propose_setup_fields",
    );
    expect(fieldTool.function.parameters.properties.fields.properties).toHaveProperty("businessName");
    expect(fieldTool.function.parameters.properties.fields.properties).not.toHaveProperty("password");
  });

  it("does not surface a crafted propose_action in wizard mode", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        providerReply({
          content: null,
          tool_calls: [
            {
              id: "crafted",
              type: "function",
              function: {
                name: "propose_action",
                arguments: JSON.stringify({
                  type: "setup.business",
                  title: "x",
                  summary: "x",
                  payload: { businessName: "hack" },
                }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(providerReply({ content: "فقط از طریق فرم." }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await runAgentTurn({
      config,
      mode: "wizard",
      promptContext: { mode: "wizard", currentStep: "business", industry: "food_service" },
      messages: [{ role: "user", content: "ثبت کن" }],
      wizardSchema: getSetupFieldSchema("business"),
    });
    expect(reply.proposedAction).toBeNull();
    expect(reply.setupFieldPatch).toBeNull();
    expect(reply.content).toContain("فرم");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
