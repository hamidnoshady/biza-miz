// @vitest-environment jsdom

/**
 * #1379 plan-benefits editor: render existing rows, preview coverage for a
 * tenant policy version, and edit a row using its optimistic-concurrency token.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { CapabilityContext } from "../../_lib/capability-context";
import { PlanBenefitsCard } from "./plan-benefits-card";

const A = "service:app:accounting/setup_once@services.activation";
const B = "meter:ai.credit/metered_usage@ai.chat";
const C = "capability:ai/access";

const BENEFIT_A = {
  benefitId: A,
  benefitKind: "setup_once",
  capabilityKey: "services.activation",
  serviceKind: "app",
  serviceKey: "accounting",
  meterKey: null,
  inclusion: "included",
  discountBasisPoints: 0,
  chargesTariffWhenIncluded: false,
  providerCostPolicy: null,
  approved: true,
  policyVersion: 0,
  updatedBy: "admin",
  updatedAt: "2026-12-31T12:00:00.000Z",
};

const BENEFIT_B = {
  benefitId: B,
  benefitKind: "metered_usage",
  capabilityKey: "ai.chat",
  serviceKind: null,
  serviceKey: null,
  meterKey: "ai.credit",
  inclusion: "discounted",
  discountBasisPoints: 1000,
  chargesTariffWhenIncluded: false,
  providerCostPolicy: null,
  approved: true,
  policyVersion: 2,
  updatedBy: "admin",
  updatedAt: "2026-12-31T12:05:00.000Z",
};

const BENEFIT_C = {
  ...BENEFIT_A,
  benefitId: C,
  benefitKind: "access",
  capabilityKey: "ai",
  serviceKind: null,
  serviceKey: null,
  meterKey: null,
  approved: false,
};

function ok(data: unknown) {
  return { ok: true, status: 200, data };
}

function fail(status: number, code: string, body: Record<string, unknown>) {
  return { ok: false, status, code, body };
}

function renderCard() {
  return render(
    <CapabilityContext.Provider value={["billing.manage", "billing.view"]}>
      <PlanBenefitsCard planKey="business" planName="سازمانی" retired={false} />
    </CapabilityContext.Provider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url === "/api/platform/billing/plans/business/benefits" && (init?.method ?? "GET") === "GET") {
      return ok({
        planKey: "business",
        planStatus: "active",
        benefits: [BENEFIT_A, BENEFIT_C, BENEFIT_B],
        preview: { policyVersion: 0, effective: [BENEFIT_A] },
      });
    }
    if (url === "/api/platform/billing/plans/business/benefits" && init?.method === "POST") {
      return ok({ benefit: { ...BENEFIT_B, discountBasisPoints: 2500, policyVersion: 3 } });
    }
    return ok({});
  });
});

afterEach(() => cleanup());

describe("PlanBenefitsCard", () => {
  it("renders rows and updates the coverage preview for a policy version", async () => {
    renderCard();
    expect((await screen.findAllByText(A)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(B)).toBeTruthy();
    expect(screen.getByText(/تأییدنشده \(بی‌اثر\)/)).toBeTruthy();
    expect(screen.getByText(/۱ مزیت تأییدشده مؤثر است/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("پیش‌نمایش برای نسخهٔ سیاست"), {
      target: { value: "۲" },
    });

    expect(await screen.findByText(/۲ مزیت تأییدشده مؤثر است/)).toBeTruthy();
    expect(screen.getAllByText(/۱۰٪/).length).toBeGreaterThanOrEqual(2);
  });

  it("edits a benefit with its version token and discount in basis points", async () => {
    renderCard();
    await screen.findByText(B);

    fireEvent.click(screen.getByTitle(`ویرایش مزیت ${B}`));
    expect((screen.getByLabelText(/شناسهٔ پایدار مزیت/) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("درصد تخفیف (۰ تا ۱۰۰)"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText(/^نسخهٔ سیاست/), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرات مزیت" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/plans/business/benefits",
        expect.objectContaining({
          method: "POST",
          body: {
            benefitId: B,
            inclusion: "discounted",
            discountBasisPoints: 2500,
            chargesTariffWhenIncluded: false,
            providerCostPolicy: null,
            approved: true,
            policyVersion: 3,
            expectedUpdatedAt: "2026-12-31T12:05:00.000Z",
          },
        }),
      ),
    );
    expect(await screen.findByText("مزیت پلن به‌روزرسانی شد.")).toBeTruthy();
  });

  it("reports a version conflict and reloads the list", async () => {
    renderCard();
    await screen.findByText(B);

    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === "/api/platform/billing/plans/business/benefits" && (init?.method ?? "GET") === "GET") {
        return ok({
          planKey: "business",
          planStatus: "active",
          benefits: [{ ...BENEFIT_B, updatedAt: "2026-12-31T12:20:00.000Z" }],
          preview: { policyVersion: 0, effective: [] },
        });
      }
      if (init?.method === "POST") {
        return fail(409, "benefit_version_conflict", {
          error: "benefit_version_conflict",
          currentUpdatedAt: "2026-12-31T12:20:00.000Z",
        });
      }
      return ok({});
    });

    fireEvent.click(screen.getByTitle(`ویرایش مزیت ${B}`));
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرات مزیت" }));

    expect(await screen.findByText(/این مزیت هم‌زمان تغییر کرده است/)).toBeTruthy();
    const benefitGets = mocks.platformFetch.mock.calls.filter(
      ([url, init]) => url === "/api/platform/billing/plans/business/benefits" && (init?.method ?? "GET") === "GET",
    );
    expect(benefitGets.length).toBeGreaterThanOrEqual(2);

    const saveButton = screen.getByRole("button", { name: "ذخیرهٔ تغییرات مزیت" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(saveButton);
    fireEvent.submit(saveButton.closest("form")!);
    const postCallsAfterConflict = mocks.platformFetch.mock.calls.filter(
      ([url, init]) => url === "/api/platform/billing/plans/business/benefits" && init?.method === "POST",
    );
    expect(postCallsAfterConflict).toHaveLength(1);

    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === "/api/platform/billing/plans/business/benefits" && (init?.method ?? "GET") === "GET") {
        return ok({
          planKey: "business",
          planStatus: "active",
          benefits: [{ ...BENEFIT_B, updatedAt: "2026-12-31T12:20:00.000Z" }],
          preview: { policyVersion: 0, effective: [] },
        });
      }
      if (init?.method === "POST") {
        return ok({ benefit: { ...BENEFIT_B, updatedAt: "2026-12-31T12:30:00.000Z" } });
      }
      return ok({});
    });

    fireEvent.click(screen.getByTitle(`ویرایش مزیت ${B}`));
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرات مزیت" }));
    await waitFor(() =>
      expect(
        mocks.platformFetch.mock.calls.filter(
          ([url, init]) => url === "/api/platform/billing/plans/business/benefits" && init?.method === "POST",
        ),
      ).toHaveLength(2),
    );
    const secondPost = mocks.platformFetch.mock.calls.filter(
      ([url, init]) => url === "/api/platform/billing/plans/business/benefits" && init?.method === "POST",
    )[1];
    expect(secondPost[1].body).toEqual(
      expect.objectContaining({ expectedUpdatedAt: "2026-12-31T12:20:00.000Z" }),
    );
  });
});
