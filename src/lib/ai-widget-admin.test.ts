import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveAiWidgetTemplate } from "./ai-widget-admin";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./db", () => ({ query: mocks.query }));

const input = { name: "پرسش نمونه", prompt: "موارد در انتظار را خلاصه کن", requiredPermissions: ["workspace.view"] };
const id = "11111111-1111-1111-1111-111111111111";

beforeEach(() => { vi.resetAllMocks(); });

describe("platform widget store", () => {
  it("rejects invalid eligibility before SQL for creates and edits", async () => {
    for (const patch of [{ industry: "bogus" }, { sourceApp: "bogus" }, { requiredPermissions: ["workspace.view", "bogus"] }]) {
      for (const templateId of [null, id]) {
        expect(await saveAiWidgetTemplate("admin-1", { ...input, ...patch, id: templateId })).toMatchObject({ ok: false });
      }
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("preserves an existing disabled template on edit and never updates tenant templates", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect(await saveAiWidgetTemplate("admin-1", { ...input, id })).toEqual({ ok: false, error: "template_not_found" });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("WHERE id = $1 AND business_id IS NULL"),
      [id, input.name, "", "all", "all", input.prompt, "summary", ["workspace.view"], 1, 1, null]);
    expect(mocks.query.mock.calls[0][0]).toContain("enabled = coalesce($11, enabled)");
  });
});
