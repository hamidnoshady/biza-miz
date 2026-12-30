/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ManualSyncControls } from "./server-sync-panel";
import {
  syncErrorNotice,
  syncResultNotice,
  type SyncResultNotice,
} from "@/lib/server-sync-notice";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sendButton = () => screen.getByRole("button", { name: "ارسال به ابر" });
const receiveButton = () => screen.getByRole("button", { name: "دریافت از ابر" });
const bothButton = () =>
  screen.getByRole("button", { name: "همگام‌سازی اکنون (ارسال و دریافت)" });

afterEach(() => {
  cleanup();
});

describe("ManualSyncControls", () => {
  it("renders the three approved controls with direction subcopy", () => {
    render(<ManualSyncControls onRun={vi.fn(async () => syncErrorNotice({ status: 500 }))} />);
    expect(sendButton()).toBeTruthy();
    expect(receiveButton()).toBeTruthy();
    expect(bothButton()).toBeTruthy();
    expect(screen.getByRole("group", { name: "همگام‌سازی دستی" })).toBeTruthy();
    expect(document.body.textContent).toContain("این دستگاه ← سرور مرکزی:");
    expect(document.body.textContent).toContain("سرور مرکزی ← این دستگاه:");
    expect(document.body.textContent).toContain("هر دو جهت:");
  });

  it("opens one inline confirmation, locks all triggers and focuses confirm", async () => {
    const onRun = vi.fn(async () => syncErrorNotice({ status: 500 }));
    render(<ManualSyncControls onRun={onRun} />);
    fireEvent.click(sendButton());
    const confirm = await screen.findByRole("button", { name: "بله، ارسال کن" });
    expect(screen.getByText("ارسال تغییرات به ابر؟")).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "ارسال تغییرات به ابر؟" })).toHaveLength(1);
    expect(document.activeElement).toBe(confirm);
    for (const button of [sendButton(), receiveButton(), bothButton()]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    // A disabled trigger cannot open a second confirmation.
    fireEvent.click(receiveButton());
    expect(screen.getAllByRole("group", { name: "ارسال تغییرات به ابر؟" })).toHaveLength(1);
    expect(screen.queryByText("دریافت تغییرات از ابر؟")).toBeNull();
    expect(onRun).not.toHaveBeenCalled();
  });

  it("Escape cancels the confirmation and returns focus to the origin trigger", async () => {
    const onRun = vi.fn(async () => syncErrorNotice({ status: 500 }));
    render(<ManualSyncControls onRun={onRun} />);
    fireEvent.click(receiveButton());
    await screen.findByRole("button", { name: "بله، دریافت کن" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "بله، دریافت کن" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(receiveButton()));
    expect((receiveButton() as HTMLButtonElement).disabled).toBe(false);
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false);
    expect((bothButton() as HTMLButtonElement).disabled).toBe(false);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("انصراف also cancels and returns focus to the origin trigger", async () => {
    render(<ManualSyncControls onRun={vi.fn(async () => syncErrorNotice({ status: 500 }))} />);
    fireEvent.click(bothButton());
    await screen.findByRole("button", { name: "بله، هر دو را انجام بده" });
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "انصراف" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(bothButton()));
  });

  it("locks all controls while running, shows the active busy label and spinner, and calls once", async () => {
    const pending = deferred<SyncResultNotice>();
    const onRun = vi.fn(() => pending.promise);
    render(<ManualSyncControls onRun={onRun} />);
    fireEvent.click(sendButton());
    const confirm = await screen.findByRole("button", { name: "بله، ارسال کن" });
    fireEvent.click(confirm);
    // Rapid second click on the old confirmation must not start a duplicate run.
    fireEvent.click(confirm);

    await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
    expect(onRun).toHaveBeenCalledWith("send");

    const active = screen.getByRole("button", { name: "در حال ارسال…" });
    expect(active.getAttribute("aria-busy")).toBe("true");
    expect(active.querySelector(".v18-spinner")).toBeTruthy();
    for (const button of [active, receiveButton(), bothButton()]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    expect(document.body.textContent).toContain(
      "در حال ارسال تغییرات به ابر… دکمه‌ها تا پایان غیرفعال‌اند.",
    );
    expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/[0-9]+٪|%[0-9]+\s*تکمیل/);

    pending.resolve(
      syncResultNotice(
        {
          state: "verified",
          profile: null,
          master: { status: "ok", pushed: 3 },
          push: { status: "ok", pushed: 12 },
          pull: null,
        },
        "send",
      ),
    );
    const resultTitle = await screen.findByText("ارسال کامل شد و تأیید شد");
    const resultAlert = resultTitle.closest(".v18-alert");
    expect(resultAlert?.textContent).toContain("تأییدشده");
    expect(resultAlert?.textContent).toContain("۱۲ رویداد");
    expect(resultAlert?.textContent).toContain("۳ تغییر مشتری/منو");
    expect(resultAlert?.textContent).not.toContain("تنظیمات شعبه");
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false);
    expect((receiveButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("renders a partial response as a warning with per-step Persian pills and retry guidance", async () => {
    const partial = syncResultNotice(
      {
        state: "partial",
        profile: { lastError: "site_profile_rejected: HTTP 503" },
        master: { status: "ok", pushed: 2 },
        push: { status: "error", pushed: 0 },
        pull: null,
      },
      "send",
    );
    render(
      <ManualSyncControls
        onRun={vi.fn(async () => partial)}
      />,
    );
    fireEvent.click(sendButton());
    fireEvent.click(await screen.findByRole("button", { name: "بله، ارسال کن" }));
    await screen.findByText("ارسال ناقص ماند");
    expect(screen.getByText("ناقص")).toBeTruthy();
    expect(screen.queryByText("تأییدشده")).toBeNull();
    expect(document.body.textContent).toContain("تنظیمات شعبه از ابر");
    expect(document.body.textContent).toContain("تغییرات مشتری و منو");
    expect(document.body.textContent).toContain("ارسال رویدادها");
    expect(document.body.textContent).toContain("موفق");
    expect(document.body.textContent).toContain("ناموفق");
    expect(document.body.textContent).toContain("برای تلاش دوباره همان دکمه را بزنید");
  });

  it("renders blocked and lock errors as danger notices with mapped Persian copy", async () => {
    const blocked = syncErrorNotice({
      status: 409,
      error: "sync_blocked: pairing_pending",
    });
    render(<ManualSyncControls onRun={vi.fn(async () => blocked)} />);
    fireEvent.click(receiveButton());
    fireEvent.click(await screen.findByRole("button", { name: "بله، دریافت کن" }));
    await screen.findByText("همگام‌سازی متوقف شد");
    expect(document.body.textContent).toContain("جفت‌سازی این دستگاه با سرور مرکزی هنوز کامل نشده است");

    cleanup();
    const lock = syncErrorNotice({ status: 503, error: "sync_lock_unavailable" });
    render(<ManualSyncControls onRun={vi.fn(async () => lock)} />);
    fireEvent.click(bothButton());
    fireEvent.click(await screen.findByRole("button", { name: "بله، هر دو را انجام بده" }));
    await screen.findByText("سرویس همگام‌سازی موقتاً در دسترس نیست");
    expect(document.body.textContent).toContain("هیچ تغییری ارسال یا دریافت نشد");
  });
});
