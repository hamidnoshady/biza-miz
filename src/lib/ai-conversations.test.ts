import { describe, expect, it, vi } from "vitest";
import { deriveConversationTitle, getConversationMessages } from "./ai-conversations";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./db", () => ({ query }));

describe("plan transcript reload", () => {
  const owner = { businessId: "business", actorUserId: "owner", conversationId: "conv" };
  const planId = "99999999-9999-4999-8999-999999999999";
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const stored = { version: 1, title: "عنوان", planId, steps: ids.map((auditId, index) => ({ id: index + 1, auditId })) };
  const rows = ids.map((id, index) => ({
    id, plan_id: planId, plan_step_id: String(index + 1), status: index === 0 ? "applied" : "proposed",
    action_type: "menu.item.priceUpdate", action_title: "قیمت", action_summary: "ویرایش قیمت", proposal_payload: { price: 100 },
    proposal_payload_hash: "f".repeat(64),
  }));

  it.each([true, false])("rebuilds cards from complete, owner-scoped audit rows only (complete: %s)", async (complete) => {
    query.mockReset().mockResolvedValueOnce({ rows: [{ id: owner.conversationId }] })
      .mockResolvedValueOnce({ rows: [{ role: "assistant", tool_calls: { proposedPlan: stored } }] })
      .mockResolvedValueOnce({ rows: complete ? rows.slice().reverse() : rows.slice(0, 1) });
    const result = await getConversationMessages(owner);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("actor_user_id = $3"), [ids, "business", "owner", "conv"]);
    const message = result?.messages[0];
    expect(message?.toolCalls).toBeNull();
    if (complete) {
      expect(message?.proposedPlan?.steps).toMatchObject([
        { id: 1, auditId: ids[0], status: "applied", proposedAction: { payload: { price: 100 } } },
        { id: 2, auditId: ids[1], status: "proposed", payloadHash: "f".repeat(64), riskTier: "high" },
      ]);
    } else expect(message?.proposedPlan).toBeUndefined();
  });
});

describe("deriveConversationTitle", () => {
  it("uses a fallback title for empty or whitespace-only content", () => {
    expect(deriveConversationTitle("")).toBe("مکالمه جدید");
    expect(deriveConversationTitle("   \n\t  ")).toBe("مکالمه جدید");
  });

  it("collapses internal whitespace and trims", () => {
    expect(deriveConversationTitle("  فروش   امروز \n چقدر بود؟  ")).toBe("فروش امروز چقدر بود؟");
  });

  it("returns short content unchanged", () => {
    expect(deriveConversationTitle("سلام")).toBe("سلام");
  });

  it("truncates long content to 60 characters with an ellipsis", () => {
    const long = "الف".repeat(40);
    const title = deriveConversationTitle(long);
    expect(title.length).toBe(61);
    expect(title.endsWith("…")).toBe(true);
    expect(title.slice(0, 60)).toBe(long.slice(0, 60));
  });
});
