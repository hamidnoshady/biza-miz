// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { api } from "@/app/dashboard/ui";
import { OrdersHistoryV19 } from "./orders-history-v19";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode }) => <a {...props}>{children}</a>,
}));
vi.mock("@/app/dashboard/jalali-date-picker", () => ({
  JalaliDatePicker: ({ ariaLabel }: { ariaLabel?: string }) => <input aria-label={ariaLabel} />,
}));
vi.mock("../order-drawer-v19", () => ({
  OrderDrawerV19: () => null,
}));

const request = vi.mocked(api);
const permissions = {
  canEdit: false,
  canTakePayment: false,
  canAmendClosed: false,
  canRefund: false,
  canDiscount: false,
  canVoid: false,
  canVoidItem: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  request.mockResolvedValue({
    ok: true,
    status: 200,
    aborted: false,
    data: {
      orders: [],
      page: 1,
      pageSize: 25,
      pageCount: 1,
      totalCount: 0,
      periodTotalCount: 5,
      statusCounts: { all: 5, open: 0, held: 0, completed: 5, voided: 0, refunded: 0 },
      summary: {
        revenue: "156290000",
        settledCount: 5,
        refundsAndVoids: "0",
        averageOrder: "31258000",
      },
      shifts: [],
      timeZone: "Asia/Tehran",
    },
  } as never);
});

afterEach(() => cleanup());

describe("OrdersHistoryV19 filtered count header", () => {
  it("shows the filtered order count, states the period total, and labels range KPIs as period totals", async () => {
    const user = userEvent.setup();
    render(
      <MoneyProvider unit="toman">
        <OrdersHistoryV19 isCafe={false} permissions={permissions} canReviewShifts={false} />
      </MoneyProvider>,
    );

    expect(await screen.findByText("سفارشی با این فیلترها پیدا نشد.")).toBeTruthy();
    expect(
      screen.getByText((content) =>
        content.includes("۰ سفارش با فیلترهای فعلی") && content.includes("از ۵ سفارش پیش از فیلتر وضعیت"),
      ),
    ).toBeTruthy();
    expect(screen.getByText(/شاخص‌های این نوار مجموع بازه و شیفت/)).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /بازپرداخت‌شده/ }));
    await waitFor(() =>
      expect(
        request.mock.calls.some(([url]) => String(url).includes("status=refunded")),
      ).toBe(true),
    );
    expect(
      screen.getByText((content) =>
        content.includes("۰ سفارش با فیلترهای فعلی") && content.includes("از ۵ سفارش پیش از فیلتر وضعیت"),
      ),
    ).toBeTruthy();
  });
});
