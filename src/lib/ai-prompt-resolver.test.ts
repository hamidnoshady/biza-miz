import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSystemPrompt, type PromptContext } from "./ai";
import { promptAttribution, resolveSystemPrompt } from "./ai-prompt-resolver";

const query = vi.fn();
const memoryLayersForTurn = vi.fn();
vi.mock("./db", () => ({ query: (...args: unknown[]) => query(...args) }));
vi.mock("./ai-memory", () => ({
  memoryLayersForTurn: (...args: unknown[]) => memoryLayersForTurn(...args),
  renderMemoryForPrompt: vi.fn(),
}));

const cases = [
  { mode: "proactive", businessName: "فروشگاه آفتاب" },
  { mode: "autopilot", autopilotCategory: "pricing", allowedActionTypes: ["menu.item.priceUpdate"] },
] satisfies PromptContext[];

describe("published prompts for scheduled turns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockResolvedValue({ rows: [] });
  });

  it.each(cases)("preserves the $mode code prompt with nothing published", async (context) => {
    const resolved = await resolveSystemPrompt({ ...context, businessId: "tenant-a", loadMemory: false });
    expect(resolved.systemPrompt).toBe(buildSystemPrompt(context));
    expect(memoryLayersForTurn).not.toHaveBeenCalled();
  });

  it.each(cases)("uses published base and runtime layers for $mode, retaining the turn's own rules", async (context) => {
    query.mockResolvedValue({ rows: [
      { scope_key: "base", version: 3, text: "سیاست منتشرشده" },
      { scope_key: "mode:auto", version: 4, text: "حالت منتشرشده" },
    ] });
    const resolved = await resolveSystemPrompt({ ...context, businessId: "tenant-a", loadMemory: false });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("state = 'published'"));
    expect(resolved.systemPrompt).toContain("سیاست منتشرشده\n");
    expect(resolved.systemPrompt).toContain("حالت منتشرشده\n");
    expect(resolved.systemPrompt).toContain(context.mode === "autopilot" ? "menu.item.priceUpdate" : "گزارش خصوصیِ زمان‌بندی‌شده");
    expect(promptAttribution(resolved.layers).promptVersions.slice(0, 2)).toEqual([
      { scope: "base", version: 3 },
      { scope: "mode:auto", version: 4 },
    ]);
    expect(memoryLayersForTurn).not.toHaveBeenCalled();
  });
});
