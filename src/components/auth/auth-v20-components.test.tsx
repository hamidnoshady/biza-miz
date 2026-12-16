// @vitest-environment jsdom
/**
 * The smaller V20 auth surfaces: recovery through the verified phone, the
 * multi-business picker, and the paired-desktop cloud hand-off. Each is wired
 * to its real endpoint, and each keeps its interaction contract while wearing
 * the V20 skin.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BusinessPicker } from "./business-picker";
import { CloudLoginButton } from "./cloud-login-button";
import { PhonePasswordRecovery } from "./phone-password-recovery";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { businessSuiteDesktop?: unknown }).businessSuiteDesktop;
});

describe("PhonePasswordRecovery (V20)", () => {
  it("uses the real password-recovery request/verify routes and never signs in", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/password-recovery/request") {
        return new Response(
          JSON.stringify({ ok: true, status: "sent", maskedPhone: "***4567", expiresInSeconds: 300 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/api/auth/password-recovery/verify") {
        return new Response(JSON.stringify({ ok: true, passwordChanged: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();

    render(
      <PhonePasswordRecovery
        variant="v20"
        initialPhone="09121234567"
        onDone={onDone}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByRole("heading", { name: "بازیابی رمز عبور" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد بازیابی" }));

    expect(await screen.findByRole("heading", { name: "کد بازیابی و رمز عبور تازه" })).toBeTruthy();
    const requestCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(requestCall[0]).toBe("/api/auth/password-recovery/request");
    expect(JSON.parse(String(requestCall[1].body))).toMatchObject({ phone: "09121234567" });

    fireEvent.change(screen.getByLabelText("کد بازیابی ۶ رقمی"), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText("رمز عبور جدید"), { target: { value: "newpass123" } });
    fireEvent.change(screen.getByLabelText("تکرار رمز عبور جدید"), {
      target: { value: "newpass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تغییر رمز عبور" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const verifyCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(verifyCall[0]).toBe("/api/auth/password-recovery/verify");
    expect(JSON.parse(String(verifyCall[1].body))).toMatchObject({
      phone: "09121234567",
      code: "123456",
      newPassword: "newpass123",
      confirmPassword: "newpass123",
    });
  });
});

describe("BusinessPicker (V20)", () => {
  it("renders the server's business choices and reports the selection", () => {
    const onChoose = vi.fn();
    const onCancel = vi.fn();
    render(
      <BusinessPicker
        variant="v20"
        selection={{
          businesses: [
            { id: "b1", name: "کسب‌وکار الف" },
            { id: "b2", name: "کسب‌وکار ب" },
          ],
        }}
        onChoose={onChoose}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("group", { name: "کسب‌وکارها" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "کسب‌وکار ب" }));
    expect(onChoose).toHaveBeenCalledWith("b2");
    fireEvent.click(screen.getByRole("button", { name: "انصراف و بازگشت" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("CloudLoginButton (V20)", () => {
  it("starts the paired-desktop cloud hand-off through its real route", async () => {
    (window as unknown as { businessSuiteDesktop?: { embedsCloud: boolean } }).businessSuiteDesktop = {
      embedsCloud: true,
    };
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ url: "https://cloud.example/login?state=1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<CloudLoginButton variant="v20" />);
    fireEvent.click(screen.getByRole("button", { name: "ورود با حساب ابری" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/cloud-login/start");
    expect(init.method).toBe("POST");
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith("https://cloud.example/login?state=1", "_blank", "noopener,noreferrer"),
    );
    open.mockRestore();
  });
});
