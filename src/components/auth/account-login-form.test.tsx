// @vitest-environment jsdom
/**
 * #1386 — the account door's default and its two one-time-code journeys.
 *
 * The regression this pins is the pre-#1386 conflation: the only way to reach
 * the SMS option was the forgot-password link, so a passwordless sign-in
 * and a password reset looked like the same thing. They are now distinct
 * buttons, distinct screens, and (on the server) distinct OTP purposes.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AccountLoginForm } from "./account-login-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("cloud account login form", () => {
  it("opens on phone + password", () => {
    render(<AccountLoginForm />);

    expect(screen.getByLabelText("شمارهٔ موبایل")).toBeTruthy();
    expect(screen.getByLabelText("رمز عبور")).toBeTruthy();
    expect(screen.getByRole("button", { name: "ورود" })).toBeTruthy();
    // The legacy-email compatibility hint is visible but secondary.
    expect(screen.getByText(/حساب‌های قدیمی/)).toBeTruthy();
  });

  it("offers passwordless login as its own visible method", () => {
    render(<AccountLoginForm />);

    expect(screen.getByRole("button", { name: "ورود با رمز یک‌بارمصرف" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "فراموشی رمز عبور؟" })).toBeTruthy();
  });

  it("routes the OTP button to a login screen, not to recovery", () => {
    render(<AccountLoginForm />);

    fireEvent.click(screen.getByRole("button", { name: "ورود با رمز یک‌بارمصرف" }));

    expect(screen.getByRole("heading", { name: "ورود با رمز یک‌بارمصرف" })).toBeTruthy();
    expect(screen.getByText(/نیازی به رمز عبور نیست/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "بازیابی رمز عبور" })).toBeNull();
  });

  it("routes the forgot-password link to the separate recovery screen", () => {
    render(<AccountLoginForm />);

    fireEvent.click(screen.getByRole("button", { name: "فراموشی رمز عبور؟" }));

    expect(screen.getByRole("heading", { name: "بازیابی رمز عبور" })).toBeTruthy();
    expect(screen.getByText(/رمز عبور را عوض می‌کند/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "ورود با رمز یک‌بارمصرف" })).toBeNull();
  });

  it("labels the OTP phone field and lets the browser autofill it", () => {
    render(<AccountLoginForm />);
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), { target: { value: "۰۹۱۲۱۲۳۴۵۶۷" } });

    fireEvent.click(screen.getByRole("button", { name: "ورود با رمز یک‌بارمصرف" }));

    // A real <label>, not only aria-label, and the typed number carried over
    // so the member does not retype it (no unnecessary intermediate screen).
    const phone = screen.getByLabelText("شمارهٔ موبایل") as HTMLInputElement;
    expect(phone.getAttribute("autocomplete")).toBe("tel");
    expect(phone.getAttribute("type")).toBe("tel");
    expect(phone.value).toBe("۰۹۱۲۱۲۳۴۵۶۷");
    expect(screen.getByRole("button", { name: "ارسال کد" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "بازگشت به ورود با رمز عبور" })).toBeTruthy();
  });

  it("toggles password visibility with an accessible, pressed-state button", () => {
    render(<AccountLoginForm />);
    const field = screen.getByLabelText("رمز عبور") as HTMLInputElement;
    expect(field.type).toBe("password");

    const show = screen.getByRole("button", { name: "نمایش رمز عبور" });
    expect(show.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(show);

    expect(field.type).toBe("text");
    const hide = screen.getByRole("button", { name: "پنهان کردن رمز عبور" });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(hide);
    expect(field.type).toBe("password");
  });

  it("keeps «رمز عبور» label lookups pointing at the field alone, in both toggle states", () => {
    // Browser E2E scripts locate the field with a substring label match
    // (`getByLabel("رمز عبور")` on /admin). The toggle's name contains the same
    // words, so it must not be exposed as a *label* or that lookup would
    // match two elements.
    render(<AccountLoginForm />);
    expect(screen.getAllByLabelText(/رمز عبور/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "نمایش رمز عبور" }));
    expect(screen.getAllByLabelText(/رمز عبور/)).toHaveLength(1);
    expect((screen.getByLabelText(/رمز عبور/) as HTMLInputElement).id).toBe("password");
  });

  it("never puts credentials in the URL: the form posts JSON, not a GET query", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "invalid_credentials" }), { status: 401 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<AccountLoginForm />);
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), { target: { value: "09121234567" } });
    fireEvent.change(screen.getByLabelText("رمز عبور"), { target: { value: "s3cret-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "ورود" }));

    await screen.findByRole("alert");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/login");
    expect(url).not.toContain("s3cret");
    expect(init.method).toBe("POST");
    expect(String(init.body)).toContain("s3cret-pass");
  });

  it("keeps the owner door's historical email label when asked to", () => {
    render(<AccountLoginForm identifierLabel="ایمیل" identifierType="email" />);

    expect(screen.getByLabelText("ایمیل")).toBeTruthy();
    expect(screen.queryByText(/حساب‌های قدیمی/)).toBeNull();
  });
});

describe("V20 cloud login view", () => {
  it("labels each method panel and only offers email for password login", () => {
    render(<AccountLoginForm variant="v20" />);
    const sms = screen.getByRole("tab", { name: "کد پیامکی" });
    const password = screen.getByRole("tab", { name: "رمز عبور" });
    const smsPanel = screen.getByRole("tabpanel", { name: "کد پیامکی" });
    expect(smsPanel.id).toBe(sms.getAttribute("aria-controls"));
    expect(smsPanel.getAttribute("aria-labelledby")).toBe(sms.id);
    expect(smsPanel.contains(screen.getByLabelText("شمارهٔ موبایل"))).toBe(true);
    expect(screen.getByText("با شمارهٔ موبایل و کد پیامکی وارد شوید.")).toBeTruthy();
    expect(screen.queryByText(/ایمیل/)).toBeNull();

    fireEvent.click(password);
    const passwordPanel = screen.getByRole("tabpanel", { name: "رمز عبور" });
    expect(passwordPanel.id).toBe(password.getAttribute("aria-controls"));
    expect(passwordPanel.getAttribute("aria-labelledby")).toBe(password.id);
    expect(passwordPanel.contains(screen.getByLabelText("شمارهٔ موبایل یا ایمیل"))).toBe(true);
    expect(screen.getByText("با شمارهٔ موبایل یا ایمیل و رمز عبور وارد شوید.")).toBeTruthy();
    expect(smsPanel.hidden).toBe(true);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);

    fireEvent.click(sms);
    expect(passwordPanel.hidden).toBe(true);
    expect(screen.queryByText(/ایمیل/)).toBeNull();
  });

  it("roves focus in RTL, activates with Enter or Space and tabs straight into the form", async () => {
    const user = userEvent.setup();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    render(<AccountLoginForm variant="v20" />);
    const sms = screen.getByRole("tab", { name: "کد پیامکی" });
    const password = screen.getByRole("tab", { name: "رمز عبور" });
    expect(screen.getByRole("tablist", { name: "روش ورود" }).dir).toBe("rtl");
    expect([sms.tabIndex, password.tabIndex]).toEqual([0, -1]);
    await user.tab();
    expect(document.activeElement).toBe(sms);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(password);
    expect([sms.tabIndex, password.tabIndex]).toEqual([-1, 0]);
    expect(sms.getAttribute("aria-selected")).toBe("true");
    // Leaving without activating must restore the selected method as the entry point.
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("شمارهٔ موبایل"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(sms);
    await user.keyboard("{ArrowLeft}");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(sms);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(password);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(sms);
    await user.keyboard("{End}{Enter}");
    expect(document.activeElement).toBe(password);
    expect(password.getAttribute("aria-selected")).toBe("true");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("شمارهٔ موبایل یا ایمیل"));
    await user.tab({ shift: true });
    await user.keyboard("{ArrowLeft} ");
    expect(document.activeElement).toBe(sms);
    expect(sms.getAttribute("aria-selected")).toBe("true");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("شمارهٔ موبایل"));
    expect(request).not.toHaveBeenCalled();
  });

  it("opens on the SMS OTP tab with password, passkey and staff-PIN entry points", () => {
    const onStaffPin = vi.fn();
    const onPasskey = vi.fn();
    render(
      <AccountLoginForm variant="v20" onStaffPin={onStaffPin} onPasskey={onPasskey} />,
    );

    expect(screen.getByRole("heading", { name: "ورود به فضای کار" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "کد پیامکی" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "رمز عبور" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByLabelText("شمارهٔ موبایل")).toBeTruthy();
    expect(screen.getByRole("button", { name: "ارسال کد ورود" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /کلید عبور/ }));
    expect(onPasskey).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /ورود پرسنل با پین/ }));
    expect(onStaffPin).toHaveBeenCalledTimes(1);
  });

  it("switches to the password tab, toggles visibility and opens the real recovery flow", () => {
    render(<AccountLoginForm variant="v20" />);

    fireEvent.click(screen.getByRole("tab", { name: "رمز عبور" }));

    expect(screen.getByLabelText("شمارهٔ موبایل یا ایمیل")).toBeTruthy();
    const password = screen.getByLabelText("رمز عبور", { selector: "input" }) as HTMLInputElement;
    expect(password.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "نمایش رمز عبور" }));
    expect(password.type).toBe("text");

    fireEvent.click(screen.getByRole("button", { name: "فراموشی رمز عبور" }));
    expect(screen.getByRole("heading", { name: "بازیابی رمز عبور" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ارسال کد بازیابی" })).toBeTruthy();
  });

  it("sends the real trusted-device and remembered-login flags on OTP verification", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/phone-otp/request")) {
        return new Response(
          JSON.stringify({
            status: "sent",
            token: "otp-token",
            maskedPhone: "0912***4567",
            expiresInSeconds: 300,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ user: { id: "u1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountLoginForm variant="v20" />);
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), {
      target: { value: "09121234567" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد ورود" }));

    const code = (await screen.findByLabelText("کد تأیید ۶ رقمی")) as HTMLInputElement;
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ورود" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const verifyCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(verifyCall[0]).toBe("/api/auth/phone-otp/verify");
    expect(verifyCall[1].headers).toMatchObject({ Authorization: "Bearer otp-token" });
    expect(JSON.parse(String(verifyCall[1].body))).toMatchObject({
      code: "123456",
      trustDevice: true,
      remember: true,
    });
  });

  it("omits trustDevice from the verify body when the device checkbox is unchecked", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/phone-otp/request")) {
        return new Response(
          JSON.stringify({ status: "sent", token: "otp-token", maskedPhone: null }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ user: { id: "u1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountLoginForm variant="v20" />);
    fireEvent.click(screen.getByLabelText(/این دستگاه را به خاطر بسپار/));
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), {
      target: { value: "09121234567" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد ورود" }));

    const code = await screen.findByLabelText("کد تأیید ۶ رقمی");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ورود" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const body = JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect("trustDevice" in body).toBe(false);
    expect(body.remember).toBe(true);
  });

  it("posts the password login with the remember choice and keeps credentials out of the URL", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: "invalid_credentials" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountLoginForm variant="v20" />);
    fireEvent.click(screen.getByRole("tab", { name: "رمز عبور" }));
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل یا ایمیل"), {
      target: { value: "09121234567" },
    });
    fireEvent.change(screen.getByLabelText("رمز عبور", { selector: "input" }), {
      target: { value: "s3cret-pass" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ورود به فضای کار" }));

    await screen.findByRole("alert");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/login");
    expect(url).not.toContain("s3cret");
    expect(JSON.parse(String(init.body))).toMatchObject({
      identifier: "09121234567",
      password: "s3cret-pass",
      remember: true,
    });
  });
});
