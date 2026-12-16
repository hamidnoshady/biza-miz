import { describe, expect, it } from "vitest";
import { errorMessage } from "./ui";

describe("order error messages", () => {
  // Issue #1123: a refusal the server names must never reach staff as the
  // generic «خطای غیرمنتظره».
  it.each([
    "manager_approval_required",
    "order_not_open",
    "order_not_found",
    "item_not_found",
    "item_not_available",
    "invalid_item",
    "invalid_modifier",
    // POS #1461 — order-change approval queue refusals.
    "approval_requested",
    "approval_request_not_found",
    "approval_not_pending",
    "approval_manager_role_required",
    "self_approval_forbidden",
    "approval_cancel_forbidden",
    "approval_stale",
    "approval_expired",
    "approval_reason_too_long",
    "approval_request_conflict",
    "invalid_approval_action",
    "invalid_approval_decision",
    "item_already_voided",
  ])("names %s", (code) => {
    expect(errorMessage(code)).not.toContain("غیرمنتظره");
  });

  it("explains that a post-kitchen change needs a manager or the explicit permission", () => {
    expect(errorMessage("manager_approval_required")).toContain("مدیر");
    expect(errorMessage("manager_approval_required")).toContain("ویرایش سفارش پس از شروع آشپزخانه");
  });

  it("names the real next step for a queued request and the queue's refusals (POS #1461)", () => {
    expect(errorMessage("approval_requested")).toContain("درخواست تأیید ثبت شد");
    expect(errorMessage("approval_requested")).toContain("مدیر");
    expect(errorMessage("self_approval_forbidden")).toContain("خودتان");
    expect(errorMessage("approval_not_pending")).toContain("قبلاً بررسی شده");
    expect(errorMessage("approval_manager_role_required")).toContain("مدیر");
    expect(errorMessage("approval_stale")).toContain("منقضی");
    expect(errorMessage("item_already_voided")).toContain("باطل");
  });
});
