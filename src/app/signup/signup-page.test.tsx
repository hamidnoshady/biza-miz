// @vitest-environment jsdom
/**
 * ESH-200 / #1385 — the public signup screen's contract.
 *
 * The screen is deliberately narrow: three fields, then one code. These tests
 * pin that shape and the two safe outcomes of verification — continue to
 * onboarding, or go to sign-in when the proved number already belongs to an
 * account — without ever exposing an OTP or a full number in a failure message.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

import { SignupForm } from "./signup-form";

function renderSignup(initialGate?: React.ComponentProps<typeof SignupForm>["initialGate"]) {
  return render(
    <SignupForm
      initialGate={
        initialGate ?? { enabled: true, reason: "enabled", maintenanceMessage: null }
      }
    />,
  );
}

const REQUEST_TOKEN = "a".repeat(43);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  push.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fillDetails() {
  fireEvent.change(screen.getByLabelText("نام"), { target: { value: "نگار" } });
  fireEvent.change(screen.getByLabelText("نام خانوادگی"), { target: { value: "احمدی" } });
  fireEvent.change(screen.getByLabelText(/شمارهٔ موبایل/), {
    target: { value: "۰۹۱۲۱۲۳۴۵۶۷" },
  });
}

async function requestCode() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد تأیید" }));
  });
}

describe("the signup form", () => {
  it("explains personal signup before business setup and links staff back to login", () => {
    renderSignup();

    expect(screen.getByRole("heading", { name: "ساخت حساب شخصی" })).toBeTruthy();
    expect(screen.getByText(/صاحب کسب‌وکار جدید.*ابتدا.*حساب شخصی/)).toBeTruthy();
    expect(screen.getByText(/پس از تأیید پیامک، می‌توانید راه‌اندازی کسب‌وکار/)).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "ورود یا ساخت حساب" }));
    const signup = nav.getByRole("link", { name: "ساخت حساب" });
    expect(signup.getAttribute("aria-current")).toBe("page");
    expect(signup.getAttribute("href")).toBe("/signup");
    expect(nav.getByRole("link", { name: "ورود به حساب" }).hasAttribute("aria-current")).toBe(false);
    expect(screen.getAllByRole("link", { name: "ورود به حساب" }).map((link) => link.getAttribute("href")))
      .toEqual(["/login", "/login"]);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("asks for exactly first name, last name and mobile", () => {
    renderSignup();

    const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
    expect(inputs.map((input) => input.name)).toEqual(["firstName", "lastName", "phone"]);
    expect(inputs.every((input) => input.required)).toBe(true);
    expect(document.querySelector('input[type="email"]')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/کد ملی|ایمیل|گذرواژه/);
    expect(screen.queryByLabelText(/نام کسب‌وکار/)).toBeNull();
  });

  it("shows the masked destination and continues to onboarding after verification", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/signup/request")) {
        return jsonResponse(200, {
          ok: true,
          status: "sent",
          maskedPhone: "+989***4567",
          requestToken: REQUEST_TOKEN,
          expiresInSeconds: 300,
          resendAfterSeconds: 0,
        });
      }
      if (url.includes("/api/auth/signup/verify")) {
        return jsonResponse(200, { ok: true, created: true, next: "/onboarding" });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    renderSignup();
    fillDetails();
    await requestCode();

    await screen.findByText(/پیامک شد/);
    expect(document.body.textContent).toContain("۹۸۹");
    const code = screen.getByLabelText(/کد تأیید/) as HTMLInputElement;
    expect(code.autocomplete).toBe("one-time-code");

    fireEvent.change(code, { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "تأیید و ساخت حساب" }));
    });

    await waitFor(() => expect(push).toHaveBeenCalledWith("/onboarding"));
    const verifyCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/auth/signup/verify"),
    );
    expect(verifyCall).toBeTruthy();
    const body = JSON.parse(String((verifyCall?.[1] as RequestInit).body));
    expect(body).toMatchObject({
      firstName: "نگار",
      lastName: "احمدی",
      phone: "۰۹۱۲۱۲۳۴۵۶۷",
      requestToken: REQUEST_TOKEN,
      code: "123456",
    });
  });

  it("sends an already-registered number to sign-in without creating a duplicate", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/signup/request")) {
        return jsonResponse(200, {
          ok: true,
          status: "sent",
          maskedPhone: "+989***4567",
          requestToken: REQUEST_TOKEN,
          expiresInSeconds: 300,
          resendAfterSeconds: 0,
        });
      }
      return jsonResponse(200, {
        ok: true,
        created: false,
        next: "/login",
        message: "account_exists",
      });
    });

    renderSignup();
    fillDetails();
    await requestCode();
    fireEvent.change(screen.getByLabelText(/کد تأیید/), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "تأیید و ساخت حساب" }));
    });

    await waitFor(() => expect(push).toHaveBeenCalledWith("/login"));
  });

  it("keeps the person on the code step for a wrong code and announces the error", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/signup/request")) {
        return jsonResponse(200, {
          ok: true,
          status: "sent",
          maskedPhone: "+989***4567",
          requestToken: REQUEST_TOKEN,
          expiresInSeconds: 300,
          resendAfterSeconds: 0,
        });
      }
      return jsonResponse(401, { ok: false, error: "invalid_code" });
    });

    renderSignup();
    fillDetails();
    await requestCode();
    fireEvent.change(screen.getByLabelText(/کد تأیید/), { target: { value: "000000" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "تأیید و ساخت حساب" }));
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("درست یا معتبر نیست");
    expect(push).not.toHaveBeenCalled();
  });

  it("accepts a pasted code with Persian digits and separators", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, {
        ok: true,
        status: "sent",
        maskedPhone: "+989***4567",
        requestToken: REQUEST_TOKEN,
        expiresInSeconds: 300,
        resendAfterSeconds: 0,
      }),
    );

    renderSignup();
    fillDetails();
    await requestCode();

    const code = screen.getByLabelText(/کد تأیید/) as HTMLInputElement;
    fireEvent.paste(code, {
      clipboardData: { getData: () => "۱۲۳ ۴۵۶" },
    });
    expect(code.value).toBe("123456");
  });

  it("shows a live resend cooldown instead of allowing an immediate second SMS", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, {
        ok: true,
        status: "sent",
        maskedPhone: "+989***4567",
        requestToken: REQUEST_TOKEN,
        expiresInSeconds: 300,
        resendAfterSeconds: 60,
      }),
    );

    renderSignup();
    fillDetails();
    await requestCode();

    const resend = screen.getByRole("button", { name: /ارسال دوباره/ }) as HTMLButtonElement;
    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toMatch(/ارسال دوباره تا/);
  });

  it("renders the real maintenance pause from the server gate and disables signup", async () => {
    renderSignup({
      enabled: false,
      reason: "maintenance",
      maintenanceMessage: "ثبت‌نام موقتاً برای تعمیرات متوقف شده است.",
    });

    expect(screen.getByRole("status").textContent).toContain("تعمیرات");
    const submit = screen.getByRole("button", { name: "ارسال کد تأیید" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fillDetails();
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("switches into the maintenance state when the API refuses with signup_maintenance", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(403, { ok: false, error: "signup_maintenance" }),
    );

    renderSignup();
    fillDetails();
    await requestCode();

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByRole("button", { name: "ارسال کد تأیید" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("never ships a demo verification code or a placeholder OTP hint", () => {
    renderSignup();
    expect(document.body.textContent).not.toMatch(/کد نمونه|کد ۶ رقمی نمونه|پین نمونه|\b123456\b/);
  });
});
