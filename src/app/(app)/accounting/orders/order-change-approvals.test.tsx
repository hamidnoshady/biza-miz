// @vitest-environment jsdom
/**
 * POS #1461 — focused UI states for the order-change approval queue:
 * non-compact (orders page) hides itself while loading / empty / initial load
 * error so the approved empty baseline is untouched, and appears with full
 * actions or history as soon as at least one request exists; compact (order
 * drawer) keeps loading, empty, error + retry, pending (approve / reject /
 * cancel) and decided states. Persian messages and Shamsi dates throughout.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { formatJalali } from "@/lib/jalali";
import {
  ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE,
  ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE,
  type OrderChangeApprovalView,
} from "@/lib/order-change-approvals";
import { OrderChangeApprovalsPanel } from "./order-change-approvals";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

const apiMock = vi.mocked(api);
const TIME_ZONE = "Asia/Tehran";
const CREATED_AT = "2026-12-16T10:00:00.000Z";
const DECIDED_AT = "2026-12-16T11:30:00.000Z";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";

function row(overrides: Partial<OrderChangeApprovalView> = {}): OrderChangeApprovalView {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    orderId: ORDER_ID,
    orderNumber: "12",
    orderItemId: "22222222-2222-4222-8222-222222222222",
    itemName: "لاته",
    action: "item_quantity",
    actionLabel: "تغییر تعداد قلم",
    payload: { quantity: 3 },
    reason: null,
    status: "pending",
    statusLabel: "در انتظار تأیید مدیر",
    requestedBy: "cashier-1",
    requestedByName: "سارا صندوق‌دار",
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    appliedAt: null,
    decisionNote: null,
    createdAt: CREATED_AT,
    canDecide: true,
    canCancel: true,
    ...overrides,
  };
}

function ok<T>(data: T) {
  return { ok: true, status: 200, data, aborted: false };
}
function fail(status: number, data: Record<string, unknown>) {
  return { ok: false, status, data, aborted: false };
}

function listResponse(approvals: OrderChangeApprovalView[]) {
  return ok({
    approvals,
    pendingCount: approvals.filter((entry) => entry.status === "pending").length,
    timeZone: TIME_ZONE,
  });
}

/** Lets a resolved list response settle before asserting the page stayed empty. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("OrderChangeApprovalsPanel", () => {
  describe("orders page variant (non-compact)", () => {
    it("renders nothing while loading, so the approved empty orders page is untouched", () => {
      apiMock.mockReturnValue(new Promise(() => undefined) as never);
      const { container } = render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      expect(container.textContent).toBe("");
      expect(screen.queryByTestId("order-change-approvals")).toBeNull();
      expect(screen.queryByRole("status", { name: "در حال بارگذاری درخواست‌های تأیید" })).toBeNull();
      expect(apiMock).toHaveBeenCalledWith("/api/orders/change-approvals?status=all&limit=50");
    });

    it("renders nothing when there are no requests, so the empty baseline is not pushed down", async () => {
      let resolveList: (value: unknown) => void = () => undefined;
      apiMock.mockReturnValue(
        new Promise((resolve) => {
          resolveList = resolve;
        }) as never,
      );
      const { container } = render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      expect(container.textContent).toBe("");

      resolveList(listResponse([]));
      await waitFor(() => {
        expect(apiMock).toHaveBeenCalledTimes(1);
      });
      await settle();
      expect(container.textContent).toBe("");
      expect(screen.queryByTestId("order-change-approvals")).toBeNull();
      expect(screen.queryByText("هیچ درخواست تأیید تغییری برای این شعبه ثبت نشده است.")).toBeNull();
    });

    it("leaves no permanent panel after an initial load failure with no known rows, then shows the card once a request exists", async () => {
      apiMock.mockResolvedValueOnce(fail(500, { error: "order_approvals_load_failed" }) as never);
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      const { container, rerender } = render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);

      await waitFor(() => {
        expect(apiMock).toHaveBeenCalledTimes(1);
      });
      await settle();
      expect(container.textContent).toBe("");
      expect(screen.queryByTestId("order-change-approvals")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();

      rerender(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} refreshKey={1} />);
      expect(await screen.findByTestId("order-change-approvals")).toBeTruthy();
      expect(await screen.findByText(/سفارش #۱۲/)).toBeTruthy();
      expect(screen.getByRole("button", { name: /تأیید و اعمال تغییر/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /رد درخواست/ })).toBeTruthy();
      expect(screen.queryByText("هیچ درخواست تأیید تغییری برای این شعبه ثبت نشده است.")).toBeNull();
    });

    it("keeps the card and its known request visible when a later list refresh fails, and retry recovers", async () => {
      const user = userEvent.setup();
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      expect(await screen.findByText(/سفارش #۱۲/)).toBeTruthy();

      // Decision fails, then the follow-up list reload fails too: the known
      // row stays on screen with the Persian load error and a retry action.
      apiMock.mockResolvedValueOnce(
        fail(403, { error: "self_approval_forbidden", message: "نمی‌توانید درخواست تأیید خودتان را تأیید یا رد کنید." }) as never,
      );
      apiMock.mockResolvedValueOnce(fail(500, { error: "order_approvals_load_failed" }) as never);
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);

      await user.click(screen.getByRole("button", { name: /تأیید و اعمال تغییر/ }));
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.some((node) => node.textContent?.includes("فهرست درخواست‌های تأیید بارگذاری نشد"))).toBe(true);
      expect(alerts.some((node) => node.textContent?.includes("خودتان"))).toBe(true);
      expect(screen.getByTestId("order-change-approvals")).toBeTruthy();
      expect(screen.getByText(/سفارش #۱۲/)).toBeTruthy();
      expect(screen.getByRole("button", { name: /تأیید و اعمال تغییر/ })).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "تلاش دوباره" }));
      await waitFor(() => {
        expect(screen.queryByText("فهرست درخواست‌های تأیید بارگذاری نشد")).toBeNull();
      });
      expect(screen.getByText(/سفارش #۱۲/)).toBeTruthy();
    });
  });

  describe("order drawer variant (compact)", () => {
    it("shows a skeleton while loading", () => {
      apiMock.mockReturnValue(new Promise(() => undefined) as never);
      render(<OrderChangeApprovalsPanel orderId={ORDER_ID} compact timeZone={TIME_ZONE} />);
      expect(screen.getByRole("status", { name: "در حال بارگذاری درخواست‌های تأیید" })).toBeTruthy();
    });

    it("shows the Persian empty state when this order has no requests", async () => {
      apiMock.mockResolvedValue(listResponse([]) as never);
      render(<OrderChangeApprovalsPanel orderId={ORDER_ID} compact timeZone={TIME_ZONE} />);
      expect(await screen.findByText("هیچ درخواست تأیید تغییری برای این شعبه ثبت نشده است.")).toBeTruthy();
    });

    it("shows a Persian error with retry, and recovers when the retry succeeds", async () => {
      const user = userEvent.setup();
      apiMock.mockResolvedValueOnce(fail(500, { error: "order_approvals_load_failed" }) as never);
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      render(<OrderChangeApprovalsPanel orderId={ORDER_ID} compact timeZone={TIME_ZONE} />);

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("فهرست درخواست‌های تأیید بارگذاری نشد");
      await user.click(screen.getByRole("button", { name: "تلاش دوباره" }));
      expect(await screen.findByText(/سفارش #۱۲/)).toBeTruthy();
    });

    it("scopes the drawer variant to one order", async () => {
      apiMock.mockResolvedValue(listResponse([]) as never);
      render(<OrderChangeApprovalsPanel orderId={ORDER_ID} compact timeZone={TIME_ZONE} />);
      await screen.findByText("هیچ درخواست تأیید تغییری برای این شعبه ثبت نشده است.");
      expect(apiMock).toHaveBeenCalledWith(
        "/api/orders/change-approvals?status=all&limit=20&orderId=11111111-1111-4111-8111-111111111111",
      );
    });
  });

  describe("actions and history whenever at least one request exists", () => {
    it("renders pending requests with Shamsi dates and approves through the decision route", async () => {
      const user = userEvent.setup();
      const onChanged = vi.fn();
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      apiMock.mockResolvedValueOnce(
        ok({ ok: true, decision: "approve", status: "approved", notice: ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE }) as never,
      );
      apiMock.mockResolvedValueOnce(
        listResponse([
          row({
            status: "approved",
            statusLabel: "تأییدشده و اعمال‌شده",
            canDecide: false,
            canCancel: false,
            decidedBy: "manager-1",
            decidedByName: "مریم مدیر",
            decidedAt: DECIDED_AT,
            appliedAt: DECIDED_AT,
            decisionNote: "تأیید شد",
          }),
        ]) as never,
      ) as never;

      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} onChanged={onChanged} />);
      expect(await screen.findByText("در انتظار تأیید مدیر")).toBeTruthy();
      expect(screen.getByText(/سفارش #۱۲ · تغییر تعداد قلم/)).toBeTruthy();
      expect(screen.getByText(/سارا صندوق‌دار/)).toBeTruthy();
      expect(screen.getByText(/تعداد جدید: 3/)).toBeTruthy();
      const expectedCreated = formatJalali(CREATED_AT, { withMonthName: true, withTime: true, timeZone: TIME_ZONE });
      expect(screen.getByText(new RegExp(expectedCreated.split(" ")[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
      // No raw Gregorian/ISO date is rendered.
      expect(document.body.textContent).not.toContain("2026-12-16T10:00:00.000Z");
      expect(document.body.textContent).not.toContain("2026-12-16");

      await user.click(screen.getByRole("button", { name: /تأیید و اعمال تغییر/ }));
      await waitFor(() => {
        expect(apiMock).toHaveBeenCalledWith(
          "/api/orders/change-approvals/44444444-4444-4444-8444-444444444444",
          expect.objectContaining({ method: "PATCH", body: JSON.stringify({ decision: "approve" }) }),
        );
      });
      expect((await screen.findByRole("status")).textContent).toContain(ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(await screen.findByText("تأییدشده و اعمال‌شده")).toBeTruthy();
      expect(screen.getByText(/یادداشت تصمیم: تأیید شد/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /تأیید و اعمال تغییر/ })).toBeNull();
    });

    it("rejects a pending request with a note and shows the rejected status", async () => {
      const user = userEvent.setup();
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      apiMock.mockResolvedValueOnce(ok({ ok: true, decision: "reject", status: "rejected", notice: ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE }) as never);
      apiMock.mockResolvedValueOnce(
        listResponse([
          row({
            status: "rejected",
            statusLabel: "ردشده",
            canDecide: false,
            canCancel: false,
            decidedBy: "manager-1",
            decidedByName: "مریم مدیر",
            decidedAt: DECIDED_AT,
            decisionNote: "دلیل کافی نیست",
          }),
        ]) as never,
      ) as never;

      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      await user.click(await screen.findByRole("button", { name: /رد درخواست/ }));
      await user.type(screen.getByLabelText("دلیل رد درخواست تغییر"), "دلیل کافی نیست");
      await user.click(screen.getByRole("button", { name: "ثبت رد درخواست" }));
      await waitFor(() => {
        expect(apiMock).toHaveBeenCalledWith(
          "/api/orders/change-approvals/44444444-4444-4444-8444-444444444444",
          expect.objectContaining({
            method: "PATCH",
            body: JSON.stringify({ decision: "reject", note: "دلیل کافی نیست" }),
          }),
        );
      });
      expect((await screen.findByRole("status")).textContent).toContain(ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE);
      expect(await screen.findByText("ردشده")).toBeTruthy();
    });

    it("lets only the requester (or a manager) see the cancel action and cancels with the cancel notice", async () => {
      const user = userEvent.setup();
      apiMock.mockResolvedValueOnce(
        listResponse([row({ canDecide: false, canCancel: true })]) as never,
      );
      apiMock.mockResolvedValueOnce(ok({ ok: true, decision: "cancel", status: "cancelled", notice: "درخواست تغییر لغو شد." }) as never);
      apiMock.mockResolvedValueOnce(
        listResponse([
          row({
            status: "cancelled",
            statusLabel: "لغوشده",
            canDecide: false,
            canCancel: false,
            decidedBy: "cashier-1",
            decidedByName: "سارا صندوق‌دار",
            decidedAt: DECIDED_AT,
          }),
        ]) as never,
      );

      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      expect(await screen.findByRole("button", { name: /لغو درخواست/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /تأیید و اعمال تغییر/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /رد درخواست/ })).toBeNull();
      await user.click(screen.getByRole("button", { name: /لغو درخواست/ }));
      await waitFor(() => {
        expect(apiMock).toHaveBeenCalledWith(
          "/api/orders/change-approvals/44444444-4444-4444-8444-444444444444",
          expect.objectContaining({ method: "PATCH", body: JSON.stringify({ decision: "cancel" }) }),
        );
      });
      expect((await screen.findByRole("status")).textContent).toContain("درخواست تغییر لغو شد.");
      // Decided history remains visible on the orders page after the last pending row is gone.
      expect(await screen.findByText("لغوشده")).toBeTruthy();
      expect(screen.getByTestId("order-change-approvals")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /لغو درخواست/ })).toBeNull();
    });

    it("shows the Persian refusal when a decision fails, including self-approval", async () => {
      const user = userEvent.setup();
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);
      apiMock.mockResolvedValueOnce(
        fail(403, { error: "self_approval_forbidden", message: "نمی‌توانید درخواست تأیید خودتان را تأیید یا رد کنید." }) as never,
      );
      apiMock.mockResolvedValueOnce(listResponse([row()]) as never);

      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      await user.click(await screen.findByRole("button", { name: /تأیید و اعمال تغییر/ }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("خودتان");
      expect(alert.textContent).not.toContain("غیرمنتظره");
    });

    it("renders discount payloads in the business's display unit and keeps decided rows read-only", async () => {
      apiMock.mockResolvedValueOnce(
        listResponse([
          row({
            id: "55555555-5555-4555-8555-555555555555",
            action: "discount",
            actionLabel: "اعمال/تغییر تخفیف",
            payload: { discount: { type: "amount", value: 50000 } },
            itemName: null,
            orderItemId: null,
            canDecide: false,
            canCancel: false,
            status: "approved",
            statusLabel: "تأییدشده و اعمال‌شده",
            decidedByName: "مریم مدیر",
            decidedAt: DECIDED_AT,
            appliedAt: DECIDED_AT,
          }),
        ]) as never,
      );
      render(<OrderChangeApprovalsPanel timeZone={TIME_ZONE} />);
      expect(await screen.findByText(/تخفیف مبلغ/)).toBeTruthy();
      expect(screen.getByText(/تومان/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /تأیید و اعمال تغییر/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /رد درخواست/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /لغو درخواست/ })).toBeNull();
    });
  });
});
