// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiStandingConsentSettings } from "./ai-standing-consent-settings";

const CONSENT = "/api/ai/action-consent";
const grants = [
  { id: "grant-branch", action_type: "task.status", location_id: "branch-1", expires_at: "2024-03-20T12:00:00Z" },
  { id: "grant-business", action_type: "task.status", location_id: null, expires_at: null },
];

const ok = (body: unknown) => ({ ok: true, json: async () => body });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("standing consent settings", () => {
  it("shows branch and business grants in RTL with Jalali expiry, and revokes only the selected grant", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `${CONSENT}?standing=true`) return ok({ grants });
      if (url === "/api/locations/active") return ok({ locations: [{ id: "branch-1", name: "شعبهٔ مرکزی" }] });
      if (url === CONSENT && init?.method === "DELETE") return ok({ revoked: true });
      throw new Error("unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AiStandingConsentSettings />);

    const branch = await screen.findByText("محدوده: شعبهٔ مرکزی");
    expect(branch.closest("[dir=rtl]")).not.toBeNull();
    const row = within(branch.closest("li")!);
    expect(row.getByText("۱ فروردین ۱۴۰۳، ۱۵:۳۰")).toBeTruthy();
    expect(screen.getByText("بدون تاریخ انقضا")).toBeTruthy();
    fireEvent.click(row.getByRole("button", { name: /لغو اجازه/ }));
    // Revocation is a two-step inline confirmation, never a centred modal.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    fireEvent.click(row.getByRole("button", { name: "تأیید لغو" }));

    await screen.findByText("اجازهٔ ماندگار لغو شد.");
    expect(fetchMock).toHaveBeenCalledWith(CONSENT, expect.objectContaining({
      method: "DELETE", body: JSON.stringify({ id: "grant-branch" }),
    }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /لغو اجازه/ }));
    expect(screen.queryByText("محدوده: شعبهٔ مرکزی")).toBeNull();
    expect(screen.getByText("بدون تاریخ انقضا")).toBeTruthy();
  });

  it("focuses Cancel and returns focus to the same grant when canceled", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === `${CONSENT}?standing=true` ? ok({ grants }) : ok({ locations: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<AiStandingConsentSettings />);

    const row = within((await screen.findByText("بدون تاریخ انقضا")).closest("li")!);
    const revoke = row.getByRole("button", { name: /لغو اجازه/ });
    revoke.focus();
    fireEvent.click(revoke);
    const cancel = row.getByRole("button", { name: "انصراف" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(row.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(row.getByRole("button", { name: /لغو اجازه/ }));
    expect(fetchMock).not.toHaveBeenCalledWith(CONSENT, expect.objectContaining({ method: "DELETE" }));
  });

  it("keeps the grant visible and returns focus to its revoke button on failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === `${CONSENT}?standing=true`) return ok({ grants });
      if (url === "/api/locations/active") return ok({ locations: [] });
      return { ok: false };
    }));
    render(<AiStandingConsentSettings />);

    const row = within((await screen.findByText("بدون تاریخ انقضا")).closest("li")!);
    fireEvent.click(row.getByRole("button", { name: /لغو اجازه/ }));
    const confirm = row.getByRole("button", { name: "تأیید لغو" });
    confirm.focus();
    fireEvent.click(confirm);
    expect(await screen.findByText("لغو اجازه انجام نشد. دوباره تلاش کنید.")).toBeTruthy();
    expect(document.activeElement).toBe(row.getByRole("button", { name: /لغو اجازه/ }));
  });

  it("returns focus to the previous grant or region after removing the last grant", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === `${CONSENT}?standing=true`) return ok({ grants });
      if (url === "/api/locations/active") return ok({ locations: [] });
      return ok({ revoked: true });
    }));
    render(<AiStandingConsentSettings />);

    const row = within((await screen.findByText("بدون تاریخ انقضا")).closest("li")!);
    fireEvent.click(row.getByRole("button", { name: /لغو اجازه/ }));
    fireEvent.click(row.getByRole("button", { name: "تأیید لغو" }));
    await screen.findByText("اجازهٔ ماندگار لغو شد.");
    const previous = screen.getByRole("button", { name: /لغو اجازه/ });
    expect(document.activeElement).toBe(previous);

    fireEvent.click(previous);
    fireEvent.click(screen.getByRole("button", { name: "تأیید لغو" }));
    await screen.findByText("هیچ اجازهٔ ماندگار فعالی ندارید.");
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "اجازه‌های ماندگار دستیار" }));
  });

  it("shows an empty state and retries after a failed load", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url === `${CONSENT}?standing=true`
        ? fail ? { ok: false } : ok({ grants: [] })
        : ok({ locations: [] }),
    ));
    render(<AiStandingConsentSettings />);
    expect(await screen.findByText("فهرست اجازه‌ها بارگیری نشد.")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("هیچ اجازهٔ ماندگار فعالی ندارید.")).toBeTruthy();
  });

  it("is view-only without the permission or while a prerequisite is open, and guards revoke", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url === `${CONSENT}?standing=true` ? ok({ grants: [grants[1]] }) : ok({ locations: [] }),
    ));
    const { unmount } = render(<AiStandingConsentSettings canRevoke={false} />);
    const revoke = await screen.findByRole("button", { name: /لغو اجازه/ });
    expect((revoke as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("فقط مشاهده")).toBeTruthy();
    unmount();
    render(<AiStandingConsentSettings prerequisite={{ title: "نیاز به تنظیم", href: "/settings/business", label: "رفتن به تنظیمات" }} />);
    const guarded = await screen.findByRole("button", { name: /لغو اجازه/ });
    expect((guarded as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "رفتن به تنظیمات" }).getAttribute("href")).toBe("/settings/business");
  });
});
