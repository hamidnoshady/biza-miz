// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProposedPlan, ProposedPlanStep } from "@/lib/ai-plan-shared";
import { AiPlanCard } from "./ai-plan-card";

const APPLY_PATH = "/api/ai/proposals/apply";
const DISMISS_PATH = "/api/ai/action-audit";

function planStep(id: number, patch: Partial<ProposedPlanStep> = {}): ProposedPlanStep {
  return {
    id,
    auditId: `audit-${id}`,
    payloadHash: String(id).repeat(64),
    proposedAction: {
      type: "task.status",
      title: `بستن وظیفه ${id}`,
      summary: "تغییر وضعیت وظیفه به انجام‌شده",
      payload: { taskId: `task-${id}`, status: "done" },
    },
    riskTier: "standard",
    requiresIndividualApproval: false,
    ...patch,
  };
}

function planFor(...steps: ProposedPlanStep[]): ProposedPlan {
  return { title: "برنامهٔ بازبینی", summary: "ثبت تغییرات پس از بررسی", steps };
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function success() {
  return json({ ok: true, auditPersisted: true });
}

function requestMock() {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", request);
  return request;
}

function approve(step: string) {
  return screen.getByRole("button", { name: `تأیید و اجرای گام ${step}` }) as HTMLButtonElement;
}

function row(index: number) {
  const list = screen.getByRole("list", { name: "گام‌های برنامه" });
  return within(list.querySelectorAll<HTMLElement>(":scope > li")[index]);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AiPlanCard", () => {
  it("shows a Persian RTL ordered card, high risk, evidence, and the exact payload before approval", () => {
    const highRisk = planStep(2, {
      proposedAction: { type: "ar.receipt.record", title: "ثبت دریافت", summary: "دریافت نقدی", payload: { amount: 12500, customerId: "c1" } },
      riskTier: "high",
      requiresIndividualApproval: true,
      evidence: [{ label: "صورتحساب بازبینی‌شده" }],
    });
    render(<AiPlanCard plan={planFor(planStep(1, { status: "applied" }), highRisk)} />);

    const plan = screen.getByRole("region", { name: "برنامهٔ بازبینی" });
    expect(plan.getAttribute("dir")).toBe("rtl");
    expect(within(plan).getByText("ثبت تغییرات پس از بررسی")).toBeTruthy();
    expect(row(1).getByRole("heading", { name: "گام ۲: ثبت دریافت" })).toBeTruthy();
    expect(row(1).getByText("ریسک بالا · تأیید جداگانه")).toBeTruthy();
    expect(row(1).getByText("صورتحساب بازبینی‌شده")).toBeTruthy();
    const payload = row(1).getByRole("region", { name: "داده‌های گام ۲" });
    expect(payload.getAttribute("dir")).toBe("ltr");
    expect(payload.textContent).toBe(JSON.stringify(highRisk.proposedAction.payload, null, 2));
    expect(approve("۲").disabled).toBe(false);
    expect(screen.queryByRole("button", { name: /اجازه|همه/ })).toBeNull();
  });

  it("waits for the first verified execution and sends each exact hash only on its own click", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const request = requestMock().mockReturnValueOnce(pending).mockResolvedValueOnce(success());
    const first = planStep(1);
    const second = planStep(2, { dependsOn: [1] });
    render(<AiPlanCard plan={planFor(first, second)} />);

    expect(screen.queryByRole("button", { name: "تأیید و اجرای گام ۲" })).toBeNull();
    fireEvent.click(approve("۱"));
    const executing = screen.getByRole("button", { name: "در حال اجرا…" }) as HTMLButtonElement;
    expect(executing.disabled).toBe(true);
    fireEvent.click(executing);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(APPLY_PATH);
    expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({ auditId: first.auditId, payloadHash: first.payloadHash });

    finish(success());
    const secondButton = await screen.findByRole("button", { name: "تأیید و اجرای گام ۲" });
    expect(row(0).getByRole("status").textContent).toBe("اجرا شد");
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(secondButton);
    await row(1).findByText("اجرا شد");
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual({ auditId: second.auditId, payloadHash: second.payloadHash });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("preserves completed steps, blocks failed dependencies, records a skip, and resumes only on a new click", async () => {
    const request = requestMock()
      .mockResolvedValueOnce(json({ error: "forbidden", status: "failed", message: "دسترسی لازم را ندارید." }, 403))
      .mockResolvedValueOnce(json({ ok: true }))
      .mockResolvedValueOnce(success());
    render(<AiPlanCard plan={planFor(
      planStep(1, { status: "applied" }), planStep(2), planStep(3, { dependsOn: [2] }), planStep(4),
    )} />);

    fireEvent.click(approve("۲"));
    await row(1).findByText("اجرا ناموفق بود");
    expect(row(0).getByRole("status").textContent).toBe("اجرا شد");
    expect(row(1).getByRole("alert").textContent).toContain("دسترسی لازم را ندارید.");
    expect(row(2).getByRole("status").textContent).toBe("مسدود");
    expect(row(2).queryByRole("button", { name: /تأیید|ادامه/ })).toBeNull();
    expect(row(3).queryByRole("button")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    fireEvent.click(row(2).getByRole("button", { name: "رد گام ۳" }));
    await row(2).findByText("رد شد و اجرا نشد");
    expect(request.mock.calls[1][0]).toBe(DISMISS_PATH);
    expect(request.mock.calls[1][1].method).toBe("PATCH");
    expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual({ id: "audit-3", status: "dismissed" });
    expect(request).toHaveBeenCalledTimes(2);

    fireEvent.click(row(3).getByRole("button", { name: "تأیید و ادامه با گام ۴" }));
    await row(3).findByText("اجرا شد");
    expect(row(0).getByRole("status").textContent).toBe("اجرا شد");
    expect(row(1).getByRole("status").textContent).toBe("اجرا ناموفق بود");
    expect(row(2).getByRole("status").textContent).toBe("رد شد و اجرا نشد");
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init.body)).auditId)).toEqual(["audit-2", undefined, "audit-4"]);
  });

  it("does not claim a skip was recorded or unlock later steps after an unverified dismissal", async () => {
    const request = requestMock().mockResolvedValueOnce(json({ error: "not_found" }, 404));
    render(<AiPlanCard plan={planFor(planStep(1), planStep(2))} />);

    fireEvent.click(screen.getByRole("button", { name: "رد گام ۱" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("رد شد و اجرا نشد")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("blocks following steps on a transport error until server statuses are reloaded", async () => {
    const request = requestMock().mockRejectedValueOnce(new Error("network"));
    const first = planStep(1, { status: "applied" });
    const second = planStep(2);
    const third = planStep(3, { dependsOn: [2] });
    const { rerender } = render(<AiPlanCard plan={planFor(first, second, third)} />);

    fireEvent.click(approve("۲"));
    expect((await screen.findByRole("alert")).textContent).toContain("دوباره بارگیری");
    expect(row(0).getByRole("status").textContent).toBe("اجرا شد");
    expect(row(1).getByRole("status").textContent).toBe("نتیجه تأیید نشد");
    expect(row(2).getByRole("status").textContent).toBe("مسدود");
    expect(screen.queryByRole("button")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    rerender(<AiPlanCard plan={planFor(first, { ...second, status: "applied" }, third)} />);
    expect(row(1).getByRole("status").textContent).toBe("اجرا شد");
    expect(approve("۳").disabled).toBe(false);
  });

  it("reports confirmed execution without advancing when the audit was not persisted", async () => {
    requestMock().mockResolvedValueOnce(json({ ok: true, auditPersisted: false }));
    render(<AiPlanCard plan={planFor(planStep(1), planStep(2))} />);
    fireEvent.click(approve("۱"));
    expect(await screen.findByText("اجرا شد؛ ثبت ممیزی تأیید نشد")).toBeTruthy();
    expect(row(1).getByRole("status").textContent).toBe("مسدود");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("never offers controls without permission and never approves a missing binding", () => {
    const plan = planFor(planStep(1, { payloadHash: "" }));
    const request = requestMock();
    const { rerender } = render(<AiPlanCard plan={plan} canApply={false} />);
    expect(screen.queryByRole("button")).toBeNull();

    rerender(<AiPlanCard plan={plan} />);
    expect(screen.queryByRole("button", { name: /تأیید/ })).toBeNull();
    expect(screen.getByRole("button", { name: "رد گام ۱" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("تأیید امن");
    expect(request).not.toHaveBeenCalled();
  });
});
