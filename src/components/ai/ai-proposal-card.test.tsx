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

function renderCard(proposal = taskProposal, status: ProposalStatus = "proposed", applied = false) {
  const onAllowStanding = vi.fn();
  const onApply = vi.fn();
  render(
    <AiProposalCard proposal={proposal} status={status} applied={applied} applying={false}
      onApply={onApply} onAllowSession={vi.fn()} onAllowStanding={onAllowStanding} onDismiss={vi.fn()} />,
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
    expect(onAllowStanding).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: ALLOW_STANDING }));
    expect(onAllowStanding).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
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
