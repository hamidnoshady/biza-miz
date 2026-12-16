// @vitest-environment node
/**
 * POS #1461 — route contract for the order-change approval queue: status
 * codes, Persian next-step messages, tenant/branch scope from the session and
 * the manager/no-self-approval refusals returned by the service.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "@/lib/auth";
import * as setupState from "@/lib/setup-state";
import * as approvalService from "@/lib/order-approval-service";
import {
  ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE,
  ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE,
  ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE,
  ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE,
  ORDER_CHANGE_APPROVAL_STATUS_LABELS,
  approvalPayloadDetails,
  orderChangeApprovalErrorMessage,
  stableStringify,
} from "@/lib/order-change-approvals";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: never[]) => unknown) => handler,
  };
});

vi.mock("@/lib/setup-state", () => ({
  resolveActiveLocation: vi.fn(),
}));

vi.mock("@/lib/order-approval-service", () => ({
  listOrderChangeApprovals: vi.fn(),
  decideOrderChangeApproval: vi.fn(),
}));

import { GET } from "./route";
import { PATCH } from "./[id]/route";

const REQUEST_ID = "44444444-4444-4444-8444-444444444444";
const MANAGER_SESSION = { businessId: "biz-1", sub: "manager-1", role: "manager" };

function getRequest(query = "") {
  return { url: `http://localhost/api/orders/change-approvals${query}` } as never;
}

function patchRequest(body: unknown) {
  return { json: async () => body } as never;
}

function context(id = REQUEST_ID) {
  return { params: Promise.resolve({ id }) } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({
    session: MANAGER_SESSION,
    error: null,
  } as never);
  vi.mocked(setupState.resolveActiveLocation).mockResolvedValue({
    id: "loc-1",
    timezone: "Asia/Tehran",
  } as never);
});

describe("GET /api/orders/change-approvals", () => {
  it("returns the branch queue from the session's business and active location only", async () => {
    vi.mocked(approvalService.listOrderChangeApprovals).mockResolvedValue([
      {
        id: REQUEST_ID,
        orderId: "order-1",
        orderNumber: "12",
        orderItemId: "item-1",
        itemName: "لاته",
        action: "item_quantity",
        actionLabel: "تغییر تعداد قلم",
        payload: { quantity: 3 },
        reason: null,
        status: "pending",
        statusLabel: ORDER_CHANGE_APPROVAL_STATUS_LABELS.pending,
        requestedBy: "cashier-1",
        requestedByName: "صندوق‌دار",
        decidedBy: null,
        decidedByName: null,
        decidedAt: null,
        appliedAt: null,
        decisionNote: null,
        createdAt: "2026-12-16T10:00:00.000Z",
        canDecide: true,
        canCancel: true,
      },
    ]);

    const response = await GET(getRequest("?status=pending&orderId=11111111-1111-4111-8111-111111111111"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.timeZone).toBe("Asia/Tehran");
    expect(body.pendingCount).toBe(1);
    expect(body.viewer).toMatchObject({ canApprove: true });
    expect(body.approvals[0]).toMatchObject({
      id: REQUEST_ID,
      status: "pending",
      statusLabel: "در انتظار تأیید مدیر",
      actionLabel: "تغییر تعداد قلم",
    });
    expect(approvalService.listOrderChangeApprovals).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz-1",
        locationId: "loc-1",
        status: "pending",
        orderId: "11111111-1111-4111-8111-111111111111",
      }),
    );
  });

  it("refuses a missing guard with the guard's 403 and an invalid status with a Persian message", async () => {
    const { NextResponse } = await import("next/server");
    vi.mocked(auth.requirePermission).mockResolvedValueOnce({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    } as never);
    const forbidden = await GET(getRequest());
    expect(forbidden.status).toBe(403);

    const invalid = await GET(getRequest("?status=nonsense"));
    expect(invalid.status).toBe(400);
    const body = await invalid.json();
    expect(body.error).toBe("invalid_approval_status");
    expect(body.message).toBe(orderChangeApprovalErrorMessage("invalid_approval_status"));
  });
});

describe("PATCH /api/orders/change-approvals/[id]", () => {
  it.each([
    ["approve", ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE, "approved"],
    ["reject", ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE, "rejected"],
    ["cancel", ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE, "cancelled"],
  ] as const)("returns 200 with the Persian %s notice", async (decision, notice, status) => {
    vi.mocked(approvalService.decideOrderChangeApproval).mockResolvedValue({
      ok: true,
      decision,
      request: { id: REQUEST_ID, status } as never,
      notice,
    });
    const response = await PATCH(patchRequest({ decision }), context());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, decision, requestId: REQUEST_ID, status, notice, message: notice });
    expect(approvalService.decideOrderChangeApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz-1",
        locationId: "loc-1",
        requestId: REQUEST_ID,
        actor: { userId: "manager-1", role: "manager", businessId: "biz-1" },
        decision,
      }),
    );
  });

  it.each([
    ["approval_manager_role_required", 403, "مدیر"],
    ["self_approval_forbidden", 403, "خودتان"],
    ["approval_not_pending", 409, "قبلاً بررسی"],
    ["approval_request_not_found", 404, "پیدا نشد"],
    ["approval_stale", 409, "منقضی"],
    ["item_already_voided", 409, "باطل"],
    ["order_not_open", 409, "باز نیست"],
    ["approval_cancel_forbidden", 403, "لغو"],
  ] as const)("maps %s to HTTP %i with a Persian next-step message", async (code, status, phrase) => {
    vi.mocked(approvalService.decideOrderChangeApproval).mockResolvedValue({
      ok: false,
      error: code,
      status,
      request: null,
    });
    const response = await PATCH(patchRequest({ decision: "approve" }), context());
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, error: code, code });
    expect(String(body.message)).toContain(phrase);
  });

  it("rejects an invalid decision and an over-long note with Persian messages", async () => {
    const invalid = await PATCH(patchRequest({ decision: "maybe" }), context());
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toContain("معتبر نیست");

    const longNote = await PATCH(patchRequest({ decision: "reject", note: "x".repeat(501) }), context());
    expect(longNote.status).toBe(400);
    expect((await longNote.json()).error).toBe("approval_reason_too_long");
    expect(approvalService.decideOrderChangeApproval).not.toHaveBeenCalled();
  });

  it("returns 404 for a malformed request id without reaching the service", async () => {
    const response = await PATCH(patchRequest({ decision: "approve" }), context("not-a-uuid"));
    expect(response.status).toBe(404);
    expect((await response.json()).message).toContain("پیدا نشد");
    expect(approvalService.decideOrderChangeApproval).not.toHaveBeenCalled();
  });
});

describe("client-safe approval vocabulary", () => {
  it("names the real next step for a queued request and describes payloads without a hard-coded currency", () => {
    expect(ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE).toContain("درخواست تأیید ثبت شد");
    expect(ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE).toContain("مدیر");
    const details = approvalPayloadDetails({ discount: { type: "amount", value: 50000 } }, () => "۵۰٬۰۰۰ تومان");
    expect(details).toEqual(["تخفیف مبلغ ۵۰٬۰۰۰ تومان"]);
    expect(approvalPayloadDetails({ quantity: 3 })).toEqual(["تعداد جدید: 3"]);
    expect(approvalPayloadDetails({ modifiers: [{ id: "m1" }] })).toEqual(["تغییر افزودنی‌ها (1 مورد)"]);
    expect(approvalPayloadDetails({ void: { reason: "اشتباه" } })).toEqual(["دلیل ابطال: اشتباه"]);
  });

  it("canonicalises payloads so duplicate detection does not depend on key order", () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: undefined, e: [] } })).toBe(
      stableStringify({ a: { e: [], d: 2 }, b: 1 }),
    );
  });
});
