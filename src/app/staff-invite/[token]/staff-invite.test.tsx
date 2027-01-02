// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: { children?: ReactNode; href: string } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));

import { StaffInvite } from "./staff-invite";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Handler = (url: string, init?: RequestInit) => Response | undefined;

function stubFetch(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    return handler(url, init) ?? json(200, {});
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function preview(overrides: Record<string, unknown> = {}) {
  return {
    businessName: "کافهٔ تست",
    fullName: "سارا محمدی",
    role: "waiter",
    maskedPhone: "0912***4567",
    pinRequired: true,
    passwordRequired: false,
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  router.push.mockReset();
  router.replace.mockReset();
  router.refresh.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("/staff-invite/[token]", () => {
  it.each([
    ["invalid_invitation", 404, "این لینک دعوت معتبر نیست.", "بازگشت به صفحهٔ ورود"],
    ["invitation_expired", 409, "این دعوت منقضی شده است.", "بازگشت به صفحهٔ ورود"],
    ["invitation_revoked", 409, "این دعوت لغو شده است.", "بازگشت به صفحهٔ ورود"],
    ["invitation_accepted", 409, "این دعوت قبلاً استفاده شده است.", "وارد شوید"],
  ])(
    "gives terminal state %s a real login CTA instead of a dead end",
    async (code, status, errorText, ctaLabel) => {
      stubFetch((url) =>
        url.includes("/api/auth/staff-invite?") ? json(status, { error: code }) : undefined,
      );
      render(<StaffInvite token="sinv_test" />);

      expect(await screen.findByText(errorText)).toBeTruthy();
      const link = screen.getByRole("link", { name: ctaLabel });
      expect(link.getAttribute("href")).toBe("/login");
      expect(screen.getByRole("main")).toBeTruthy();
      if (code === "invitation_accepted") {
        expect(screen.getByText(/از صفحهٔ ورود با حساب خود وارد شوید/)).toBeTruthy();
      } else {
        expect(screen.getByText(/از مدیر کسب‌وکار بخواهید/)).toBeTruthy();
      }
    },
  );

  it("starts a 60s resend cooldown, refocuses a failed OTP, and validates PIN inline", async () => {
    let requestCount = 0;
    let verifyCount = 0;
    let completeBody: Record<string, unknown> | null = null;
    stubFetch((url, init) => {
      if (url.startsWith("/api/auth/staff-invite?token=")) {
        return json(200, preview());
      }
      if (url === "/api/auth/staff-invite/request-otp") {
        requestCount += 1;
        return json(200, { maskedPhone: "0912***4567", expiresInSeconds: 300 });
      }
      if (url === "/api/auth/staff-invite/verify") {
        verifyCount += 1;
        const body = JSON.parse(String(init?.body)) as { code: string };
        return body.code === "111111"
          ? json(400, { error: "invalid_code" })
          : json(200, { ok: true, pinRequired: true, passwordRequired: false });
      }
      if (url === "/api/auth/staff-invite/complete") {
        completeBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return json(200, { ok: true, next: "/dashboard" });
      }
      return undefined;
    });

    render(<StaffInvite token="sinv_test" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /ارسال کد تأیید/ }),
    );
    await waitFor(() => expect(requestCount).toBe(1));

    const codeInput = (await screen.findByLabelText(
      /کد تأیید پیامکی/,
    )) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(codeInput));
    const resend = screen.getByRole("button", { name: /ارسال دوبارهٔ کد تا/ }) as HTMLButtonElement;
    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toContain("۱:۰۰");
    expect(screen.getByText(/اعتبار کد تا/)).toBeTruthy();

    fireEvent.change(codeInput, { target: { value: "111111" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره و ادامه" }));
    expect(await screen.findByText("کد واردشده نامعتبر یا منقضی است.")).toBeTruthy();
    expect(codeInput.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(codeInput);

    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره و ادامه" }));
    await waitFor(() => expect(verifyCount).toBe(2));

    const pinInput = (await screen.findByLabelText(/پین جدید/)) as HTMLInputElement;
    fireEvent.change(pinInput, { target: { value: "12" } });
    expect(await screen.findByText("پین باید ۴ تا ۱۲ رقم باشد.")).toBeTruthy();
    expect(pinInput.getAttribute("aria-invalid")).toBe("true");
    expect(pinInput.getAttribute("aria-describedby")).toContain(
      "staff-invite-pin-hint",
    );
    expect(pinInput.getAttribute("aria-describedby")).toContain(
      "staff-invite-pin-error",
    );

    fireEvent.change(pinInput, { target: { value: "1234" } });
    const confirm = screen.getByLabelText(/تکرار پین/) as HTMLInputElement;
    fireEvent.change(confirm, { target: { value: "4321" } });
    expect(await screen.findByText("تکرار پین با پین یکسان نیست.")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "ثبت پین و ورود" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(confirm, { target: { value: "1234" } });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(completeBody).not.toBeNull());
    expect(completeBody).toEqual({ pin: "1234", pinConfirm: "1234" });
    expect(router.push).toHaveBeenCalledWith("/dashboard");
  });

  it("shows an explicit expired-code state and disables verification", async () => {
    stubFetch((url) => {
      if (url.startsWith("/api/auth/staff-invite?token=")) {
        return json(200, preview());
      }
      if (url === "/api/auth/staff-invite/request-otp") {
        return json(200, { maskedPhone: "0912***4567", expiresInSeconds: 0 });
      }
      return undefined;
    });

    render(<StaffInvite token="sinv_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /ارسال کد تأیید/ }));

    expect(await screen.findByText("کد تأیید منقضی شد؛ دوباره ارسال کنید.")).toBeTruthy();
    const verify = screen.getByRole("button", {
      name: "تأیید شماره و ادامه",
    }) as HTMLButtonElement;
    expect(verify.disabled).toBe(true);
  });

  it("honours a 429 retry-after window on the first OTP send", async () => {
    stubFetch((url) => {
      if (url.startsWith("/api/auth/staff-invite?token=")) {
        return json(200, preview());
      }
      if (url === "/api/auth/staff-invite/request-otp") {
        return json(429, { error: "rate_limited", retryAfterMs: 120_000 });
      }
      return undefined;
    });

    render(<StaffInvite token="sinv_test" />);
    const send = (await screen.findByRole("button", {
      name: /ارسال کد تأیید/,
    })) as HTMLButtonElement;
    fireEvent.click(send);

    expect(await screen.findByText(/۲ دقیقهٔ دیگر ممکن است/)).toBeTruthy();
    await waitFor(() => expect(send.disabled).toBe(true));
    expect(send.textContent).toContain("۲:۰۰");
  });

  it("validates password inline and supports the existing-password path without sending a new password", async () => {
    let completeCalls = 0;
    const bodies: Array<Record<string, unknown>> = [];
    stubFetch((url, init) => {
      if (url.startsWith("/api/auth/staff-invite?token=")) {
        return json(200, preview({ role: "admin", pinRequired: false, passwordRequired: true }));
      }
      if (url === "/api/auth/staff-invite/request-otp") {
        return json(200, { maskedPhone: "0912***4567", expiresInSeconds: 300 });
      }
      if (url === "/api/auth/staff-invite/verify") {
        return json(200, { ok: true, pinRequired: false, passwordRequired: true });
      }
      if (url === "/api/auth/staff-invite/complete") {
        completeCalls += 1;
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return completeCalls === 1
          ? json(400, { error: "current_password_required" })
          : json(200, { ok: true, next: "/dashboard" });
      }
      return undefined;
    });

    render(<StaffInvite token="sinv_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /ارسال کد تأیید/ }));
    const codeInput = await screen.findByLabelText(/کد تأیید پیامکی/);
    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره و ادامه" }));

    const newPassword = (await screen.findByLabelText(
      /^گذرواژهٔ جدید/,
    )) as HTMLInputElement;
    const confirm = screen.getByLabelText(/تکرار گذرواژهٔ جدید/) as HTMLInputElement;
    fireEvent.change(newPassword, { target: { value: "short" } });
    expect(await screen.findByText("گذرواژه باید حداقل ۸ کاراکتر باشد.")).toBeTruthy();
    expect(newPassword.getAttribute("aria-invalid")).toBe("true");
    expect(newPassword.getAttribute("aria-describedby")).toContain(
      "staff-invite-password-hint",
    );

    fireEvent.change(newPassword, { target: { value: "Strong-Passw0rd!" } });
    fireEvent.change(confirm, { target: { value: "Different-Passw0rd!" } });
    expect(await screen.findByText("تکرار گذرواژه با گذرواژه یکسان نیست.")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "ثبت گذرواژه و ورود" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(confirm, { target: { value: "Strong-Passw0rd!" } });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(completeCalls).toBe(1));
    expect(bodies[0]).toEqual({
      password: "Strong-Passw0rd!",
      passwordConfirm: "Strong-Passw0rd!",
    });

    const currentPassword = (await screen.findByLabelText(
      /رمز عبور فعلی/,
    )) as HTMLInputElement;
    expect(await screen.findByText("رمز عبور فعلی حساب خود را وارد کنید.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(currentPassword));
    fireEvent.change(currentPassword, { target: { value: "Old-Passw0rd!" } });
    const existingSubmit = screen.getByRole("button", {
      name: "تأیید رمز عبور فعلی و ورود",
    }) as HTMLButtonElement;
    await waitFor(() => expect(existingSubmit.disabled).toBe(false));
    expect(screen.queryByText("گذرواژه باید حداقل ۸ کاراکتر باشد.")).toBeNull();
    fireEvent.click(existingSubmit);
    await waitFor(() => expect(completeCalls).toBe(2));
    expect(bodies[1]).toEqual({ currentPassword: "Old-Passw0rd!" });
    expect(router.push).toHaveBeenCalledWith("/dashboard");
  });

  it("keeps the MFA challenge inside the single V20 public main with 44px neutral-disabled controls", async () => {
    stubFetch((url, init) => {
      if (url.startsWith("/api/auth/staff-invite?token=")) {
        return json(200, preview({ role: "admin", pinRequired: false, passwordRequired: true }));
      }
      if (url === "/api/auth/staff-invite/request-otp") {
        return json(200, { maskedPhone: "0912***4567", expiresInSeconds: 300 });
      }
      if (url === "/api/auth/staff-invite/verify") {
        return json(200, { ok: true, pinRequired: false, passwordRequired: true });
      }
      if (url === "/api/auth/staff-invite/complete") {
        return json(200, {
          ok: false,
          mfaRequired: true,
          mfaToken: "mfa-token",
          mfaMethod: "totp",
          availableMethods: ["totp"],
        });
      }
      if (String(init?.method ?? "GET") === "POST") return json(200, {});
      return undefined;
    });

    render(<StaffInvite token="sinv_test" />);
    fireEvent.click(await screen.findByRole("button", { name: /ارسال کد تأیید/ }));
    const codeInput = await screen.findByLabelText(/کد تأیید پیامکی/);
    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره و ادامه" }));
    fireEvent.change(await screen.findByLabelText(/^گذرواژهٔ جدید/), {
      target: { value: "Strong-Passw0rd!" },
    });
    fireEvent.change(screen.getByLabelText(/تکرار گذرواژهٔ جدید/), {
      target: { value: "Strong-Passw0rd!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ثبت گذرواژه و ورود" }));

    const recovery = await screen.findByRole("button", {
      name: "استفاده از کد بازیابی",
    });
    expect(document.querySelectorAll("main")).toHaveLength(1);
    const cancel = screen.getByRole("button", { name: "انصراف" });
    expect(recovery.className).toContain("min-h-11");
    expect(cancel.className).toContain("min-h-11");
    const verify = screen.getByRole("button", {
      name: "تأیید و ورود",
    }) as HTMLButtonElement;
    expect(verify.disabled).toBe(true);
    expect(verify.className).toContain("disabled:bg-muted");
    expect(verify.className).toContain("disabled:text-muted-foreground");
    expect(verify.className).toContain("disabled:opacity-100");
  });
});
