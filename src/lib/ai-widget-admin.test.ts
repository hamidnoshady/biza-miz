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
      [id, input.name, "", "all", "all", input.prompt, "summary", ["workspace.view"], 1, 1, null, null]);
    expect(mocks.query.mock.calls[0][0]).toContain("enabled = coalesce($11, enabled)");
  });

  it("checks and increments the version in the same UPDATE", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id, version: 4 }] });
    await expect(saveAiWidgetTemplate("admin-1", { ...input, id, expectedVersion: 3 }))
      .resolves.toMatchObject({ ok: true, template: { id, version: 4 } });
    const [[sql, parameters]] = mocks.query.mock.calls;
    expect(sql).toContain("version = version + 1");
    expect(sql).toContain("AND ($12::integer IS NULL OR version = $12)");
    expect(parameters[11]).toBe(3);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it.each([[true, "version_conflict"], [false, "template_not_found"]] as const)(
    "classifies stale versus unavailable templates without reading tenant rows (%s)", async (exists, error) => {
      mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: exists ? [{ id }] : [] });
      await expect(saveAiWidgetTemplate("admin-1", { ...input, id, expectedVersion: 3 })).resolves.toEqual({ ok: false, error });
      expect(mocks.query).toHaveBeenNthCalledWith(2, "SELECT id FROM ai_widget_templates WHERE id = $1 AND business_id IS NULL", [id]);
    },
  );

  it("rejects malformed version checks and versioned creates before SQL", async () => {
    for (const expectedVersion of ["1", 0, -1, 1.5, null, 2_147_483_648]) {
      await expect(saveAiWidgetTemplate("admin-1", { ...input, id, expectedVersion }))
        .resolves.toEqual({ ok: false, error: "invalid_request" });
    }
    await expect(saveAiWidgetTemplate("admin-1", { ...input, expectedVersion: 1 }))
      .resolves.toEqual({ ok: false, error: "invalid_request" });
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
