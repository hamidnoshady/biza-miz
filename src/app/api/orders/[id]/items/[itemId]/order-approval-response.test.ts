// @vitest-environment node
/**
 * POS #1461 — the line-edit route turns a blocked post-kitchen edit into a
 * real approval-request response (202 + Persian next step) without applying
 * anything, while a permitted edit still reaches the mutation and returns 200.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "@/lib/auth";
import * as setupState from "@/lib/setup-state";
import * as orderMutations from "@/lib/order-mutations";
import * as realtime from "@/lib/realtime";
import { ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE } from "@/lib/order-change-approvals";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: never[]) => unknown) => handler,
  };
});

vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/realtime", () => ({ broadcast: vi.fn() }));
vi.mock("@/lib/order-mutations", () => ({ updateOrderItem: vi.fn() }));

import { PATCH } from "./route";

const ORDER_ID = "44444444-4444-4444-8444-444444444444";
const ITEM_ID = "55555555-5555-4555-8555-555555555555";

function request(body: unknown) {
  return { json: async () => body } as never;
}
function context() {
  return { params: Promise.resolve({ id: ORDER_ID, itemId: ITEM_ID }) } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({
    session: { businessId: "biz-1", sub: "cashier-1", role: "cashier" },
    error: null,
  } as never);
  vi.mocked(setupState.resolveActiveLocation).mockResolvedValue({ id: "loc-1" } as never);
});

describe("PATCH /api/orders/[id]/items/[itemId] approval response", () => {
  it("returns 202 approval_requested with the Persian next step when the service queued the change", async () => {
    vi.mocked(orderMutations.updateOrderItem).mockResolvedValue({
      ok: false,
      error: "manager_approval_required",
      status: 403,
      approvalRequested: true,
      approvalRequestId: "66666666-6666-4666-8666-666666666666",
      approvalRequestStatus: "pending",
    });

    const response = await PATCH(request({ quantity: 3 }), context());
    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: false,
      error: "approval_requested",
      code: "approval_requested",
      approvalRequested: true,
      approvalRequestId: "66666666-6666-4666-8666-666666666666",
      approvalRequest: {
        id: "66666666-6666-4666-8666-666666666666",
        status: "pending",
        action: "item_quantity",
        orderId: ORDER_ID,
        orderItemId: ITEM_ID,
      },
      message: ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE,
    });
    expect(String(body.message)).toContain("درخواست تأیید ثبت شد");
    expect(String(body.message)).toContain("مدیر");
    // Nothing was applied, so no realtime "order changed" signal is sent.
    expect(realtime.broadcast).not.toHaveBeenCalled();
    expect(orderMutations.updateOrderItem).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: ORDER_ID,
        orderItemId: ITEM_ID,
        quantity: 3,
        actor: { userId: "cashier-1", role: "cashier", businessId: "biz-1" },
      }),
    );
  });

  it("returns 200 and broadcasts when a permitted edit applies directly", async () => {
    vi.mocked(orderMutations.updateOrderItem).mockResolvedValue({
      ok: true,
      data: { totals: { subtotal: 1200000, discount: 0, tax: 0, total: 1200000 } as never, voided: false, replacementItemId: null },
    });
    const response = await PATCH(request({ quantity: 2 }), context());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(realtime.broadcast).toHaveBeenCalledWith("loc-1", { type: "order.updated", orderId: ORDER_ID });
  });

  it("keeps the existing refusal status for non-control errors such as an already-voided item or an unrelated guard", async () => {
    vi.mocked(orderMutations.updateOrderItem).mockResolvedValue({
      ok: false,
      error: "item_already_voided",
      status: 409,
    });
    const response = await PATCH(request({ quantity: 2 }), context());
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("item_already_voided");

    const { NextResponse } = await import("next/server");
    vi.mocked(auth.requirePermission).mockResolvedValueOnce({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    } as never);
    const forbidden = await PATCH(request({ quantity: 2 }), context());
    expect(forbidden.status).toBe(403);
  });
});
