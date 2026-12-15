// @vitest-environment jsdom
/**
 * Issue #1578 — the Superadmin business-type visibility section.
 *
 * Pins the operator-facing contract: the canonical types render with their
 * switches, search narrows the list, the preview follows the draft, bulk
 * actions require an explicit confirmation, Save sends exactly the changed
 * types, an empty catalogue is blocked while signup is open, and a read-only
 * operator sees no write controls.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ENABLED_INDUSTRIES, INDUSTRY_LABELS, type Industry } from "@/lib/industries";
import {
  catalogFromRecords,
  type IndustryVisibilityRecord,
  type SignupIndustryCatalog,
} from "@/lib/iam/signup-industry-policy";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/platform/signup",
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children?: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, api: mocks.api };
});

import { CapabilityContext } from "../ui";
import PlatformSignupPage from "./page";

const allVisible = catalogFromRecords(new Map(), true);
const watchHidden = catalogFromRecords(
  new Map<Industry, IndustryVisibilityRecord>([
    [
      "watch",
      { visible: false, updatedAt: "2026-12-14T10:00:00.000Z", updatedByName: "مدیر آزمون" },
    ],
  ]),
  true,
);

function signupData(industries: SignupIndustryCatalog) {
  return {
    controls: {
      publicSignupEnabled: true,
      maintenanceMode: false,
      maintenanceMessage: null,
      updatedAt: null,
      updatedBy: null,
      updatedByName: null,
    },
    readable: true,
    gate: { enabled: true, reason: "enabled", source: "runtime" },
    environmentGateEnabled: true,
    funnel: { windowDays: 30, totals: [], failures: [], hasData: false },
    sms: {
      status: "ready",
      configured: true,
      otpTemplate: "verify",
      fromEnvironment: false,
      updatedAt: null,
      lastSentAt: null,
      failures24h: 0,
      failureBreakdown: [],
      openAlerts: { critical: 0, warning: 0, info: 0, total: 0 },
      alerts: [],
    },
    industries,
  };
}

function ok(data: unknown) {
  return { ok: true, status: 200, data, aborted: false };
}

function renderPage(capabilities: Array<"signup.read" | "signup.manage">) {
  return render(
    <CapabilityContext.Provider value={capabilities}>
      <PlatformSignupPage />
    </CapabilityContext.Provider>,
  );
}

const previewName = "پیش‌نمایش نوع‌های کسب‌وکار در ثبت‌نام عمومی";

beforeEach(() => {
  mocks.api.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("the business-type visibility section", () => {
  it("renders every canonical type and lets the operator search, toggle, preview and save", async () => {
    mocks.api.mockImplementation(async (url: string) => {
      if (url === "/api/platform/signup") return ok(signupData(allVisible));
      if (url === "/api/platform/signup/industries") {
        return ok({ ok: true, industries: watchHidden });
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    renderPage(["signup.read", "signup.manage"]);
    expect(
      await screen.findByRole("heading", { name: "نمایش نوع کسب‌وکار در ثبت‌نام عمومی" }),
    ).toBeTruthy();

    expect(screen.getAllByRole("switch")).toHaveLength(ENABLED_INDUSTRIES.length);
    const preview = screen.getByRole("list", { name: previewName });
    expect(within(preview).getByText(INDUSTRY_LABELS.watch)).toBeTruthy();

    // Search narrows the table to the matching type.
    const search = screen.getByLabelText("جست‌وجوی نوع کسب‌وکار");
    fireEvent.change(search, { target: { value: "طلا" } });
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "ناموجود-xyz" } });
    expect(screen.getByText("نوعی با این جست‌وجو پیدا نشد.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });

    // Toggling updates the preview before anything is saved.
    const watchSwitch = screen.getByRole("switch", {
      name: `نمایش ${INDUSTRY_LABELS.watch} در ثبت‌نام عمومی`,
    });
    fireEvent.click(watchSwitch);
    expect(within(preview).queryByText(INDUSTRY_LABELS.watch)).toBeNull();
    expect(document.body.textContent).toContain("ذخیره‌نشده");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ نمایش نوع‌ها" }));
    });

    expect(mocks.api).toHaveBeenCalledWith("/api/platform/signup/industries", {
      method: "PUT",
      body: JSON.stringify({ updates: [{ industry: "watch", visible: false }] }),
    });
    expect(await screen.findByText(/نمایش نوع‌های کسب‌وکار ذخیره/)).toBeTruthy();
    expect(
      screen
        .getByRole("switch", { name: `نمایش ${INDUSTRY_LABELS.watch} در ثبت‌نام عمومی` })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("confirms hiding all types and blocks saving an empty catalogue while signup is open", async () => {
    mocks.api.mockResolvedValue(ok(signupData(allVisible)));
    renderPage(["signup.read", "signup.manage"]);

    await screen.findByRole("heading", { name: "نمایش نوع کسب‌وکار در ثبت‌نام عمومی" });
    fireEvent.click(screen.getByRole("button", { name: "پنهان‌کردن همه" }));

    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "تأیید" }));

    expect(
      (screen.getAllByRole("switch") as HTMLInputElement[]).every((input) => !input.checked),
    ).toBe(true);
    expect(
      screen.getByText(/پیش از ذخیره باید حداقل یک نوع کسب‌وکار نمایش داده شود/),
    ).toBeTruthy();
    expect(screen.getByText("هیچ نوعی در ثبت‌نام عمومی نمایش داده نمی‌شود.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "ذخیرهٔ نمایش نوع‌ها" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("hides the write controls for an operator without signup.manage", async () => {
    mocks.api.mockResolvedValue(ok(signupData(allVisible)));
    renderPage(["signup.read"]);

    await screen.findByRole("heading", { name: "نمایش نوع کسب‌وکار در ثبت‌نام عمومی" });
    expect(
      (screen.getAllByRole("switch") as HTMLInputElement[]).every((input) => input.disabled),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "ذخیرهٔ نمایش نوع‌ها" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: "پنهان‌کردن همه" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "نمایش همه" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      screen.getByText("برای تغییر نمایش نوع‌ها، دسترسی مدیریت ثبت‌نام لازم است."),
    ).toBeTruthy();
  });
});
