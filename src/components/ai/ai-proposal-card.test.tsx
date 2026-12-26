// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProposedAction } from "@/lib/ai";
import { AiProposalCard, type ProposalStatus } from "./ai-proposal-card";

const ALLOW_STANDING = "اجازهٔ ماندگار";
const taskProposal: ProposedAction = {
  type: "task.status",
  title: "تغییر وضعیت وظیفه",
  summary: "بستن وظیفه",
  payload: { taskId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "done" },
};

afterEach(cleanup);

function renderCard(proposal = taskProposal, status: ProposalStatus = "proposed", applied = false, locationId: string | null = "branch") {
  const onAllowStanding = vi.fn();
  const onApply = vi.fn();
  render(
    <AiProposalCard proposal={proposal} status={status} applied={applied} applying={false}
      standingScope={{ locationId, name: locationId ? "مرکزی" : null }} onApply={onApply} onAllowSession={vi.fn()} onAllowStanding={onAllowStanding} onDismiss={vi.fn()} />,
  );
  return { onAllowStanding, onApply };
}

describe("standing consent on proposal cards", () => {
  it("offers explicit standing, session and one-time choices for a status-only task update", () => {
    const { onAllowStanding, onApply } = renderCard();
    expect(screen.getByRole("button", { name: "فقط این بار" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "اجازه برای این نشست" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "مشاهده و لغو اجازه‌های ماندگار در تنظیمات" })
      .getAttribute("href")).toBe("/settings/ai-consents");
    expect(screen.getByText("مرکزی")).toBeTruthy();
    expect(screen.getByText(/همهٔ تغییرات مجاز وضعیت همهٔ وظیفه‌ها/)).toBeTruthy();
    expect(screen.getByText(/بدون تاریخ انقضا/)).toBeTruthy();
    expect(screen.getByText(/همین حالا برای اجرای این پیشنهاد تلاش/)).toBeTruthy();
    expect(onAllowStanding).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: ALLOW_STANDING }));
    expect(onAllowStanding).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("discloses business-wide scope before approval", () => {
    renderCard(taskProposal, "proposed", false, null);
    expect(screen.getByText(/کل این کسب‌وکار/)).toBeTruthy();
  });

  it("keeps one-time approval but hides standing approval without a resolved scope", () => {
    render(<AiProposalCard proposal={taskProposal} applying={false} onApply={vi.fn()}
      onAllowStanding={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.queryByRole("button", { name: ALLOW_STANDING })).toBeNull();
    expect(screen.getByRole("button", { name: "فقط این بار" })).toBeTruthy();
  });

  it.each(["ap.payment.record", "workspace.document.delete", "task.update"] as const)(
    "does not offer standing consent for %s",
    (type) => {
      renderCard({ ...taskProposal, type });
      expect(screen.queryByRole("button", { name: ALLOW_STANDING })).toBeNull();
      expect(screen.getByRole("button", { name: "فقط این بار" })).toBeTruthy();
    },
  );

  it("never offers standing consent for a task update with extra fields", () => {
    renderCard({ ...taskProposal, payload: { ...taskProposal.payload, assigneeUserId: null } });
    expect(screen.queryByRole("button", { name: ALLOW_STANDING })).toBeNull();
  });

  it("does not offer standing consent for completed or processing proposals", () => {
    renderCard(taskProposal, "processing");
    expect(screen.queryByRole("button", { name: ALLOW_STANDING })).toBeNull();
    cleanup();
    renderCard(taskProposal, "proposed", true);
    expect(screen.queryByRole("button", { name: ALLOW_STANDING })).toBeNull();
  });
});
