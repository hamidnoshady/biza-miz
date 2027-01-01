import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSystemPrompt, type PromptContext } from "./ai";
import { previewSystemPrompt, promptAttribution, resolveSystemPrompt } from "./ai-prompt-resolver";
import { ENABLED_INDUSTRIES } from "./industries";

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

describe("resolver-backed editor preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.mockResolvedValue({ rows: [] });
  });

  it("returns the built-in layer text when no override is published", async () => {
    const preview = await previewSystemPrompt("base", "auto");
    expect(preview.previewLayer.source).toBe("built_in");
    expect(preview.previewLayer.text).toContain("دستیار هوشمند");
    expect(preview.systemPrompt).toContain(preview.previewLayer.text);
    expect(preview.layers.base.version).toBeNull();
    const mode = await previewSystemPrompt("mode:instant", "instant");
    expect(mode.previewLayer).toMatchObject({ scopeKey: "mode:instant", source: "built_in" });
    expect(mode.previewLayer.text).toContain("حالت فوری");
    const industry = ENABLED_INDUSTRIES[0];
    const businessType = await previewSystemPrompt(`business_type:${industry}`, "auto");
    expect(businessType.previewLayer.source).toBe("built_in");
    expect(businessType.previewLayer.text.length).toBeGreaterThan(0);
  });

  it("returns the published override as the live baseline", async () => {
    query.mockResolvedValue({ rows: [{ id: "row-1", scope_key: "base", version: 3, text: "سیاست منتشرشده", notes: "", published_at: "2027-01-01T00:00:00Z" }] });
    const preview = await previewSystemPrompt("base", "auto");
    expect(preview.previewLayer).toEqual({ scopeKey: "base", text: "سیاست منتشرشده", source: "published" });
    expect(preview.layers.base.version).toBe(3);
  });

  it("substitutes a matching saved draft in memory without changing the live preview", async () => {
    const draft = { scopeKey: "base", version: 5, text: "متن پیش‌نویس ذخیره‌شده" };
    const draftPreview = await previewSystemPrompt("base", "auto", draft);
    expect(draftPreview.previewLayer).toEqual({ scopeKey: "base", text: draft.text, source: "draft" });
    expect(draftPreview.systemPrompt).toContain(draft.text);
    expect(draftPreview.layers.base.version).toBe(5);
    const live = await previewSystemPrompt("base", "auto");
    expect(live.previewLayer.source).toBe("built_in");
    expect(live.systemPrompt).not.toContain(draft.text);
    expect(live.layers.base.version).toBeNull();
  });
});
