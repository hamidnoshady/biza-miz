// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { staffRoleCatalog } from "@/lib/staff-roles";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
}));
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
vi.mock("../setup-inline-assistant", () => ({
  SetupInlineAssistant: () => null,
}));
vi.mock("../step-help", () => ({ SetupStepHelp: () => null }));

import UsersStep from "./page";

type Handler = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response> | undefined;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const response = await handler(url, init);
    return response ?? json(200, {});
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function catalog() {
  return staffRoleCatalog({ industry: "food_service" });
}

function loadBody(overrides: Record<string, unknown> = {}) {
  return {
    users: [],
    invitations: [],
    catalog: catalog(),
    locations: [{ id: "loc-1", name: "شعبهٔ اصلی" }],
    sms: { ready: true },
    ...overrides,
  };
}

const invitation = (
  id: string,
  status:
    | "pending"
    | "sent"
    | "delivery_failed"
    | "accepted"
    | "active"
    | "expired"
    | "revoked",
) => ({
  id,
  fullName: `عضو ${status}`,
  role: "waiter",
  maskedPhone: "0912***4567",
  status,
  deliveryError: null,
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
});

beforeEach(() => {
  mocks.push.mockReset();
  mocks.replace.mockReset();
  mocks.refresh.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("/setup/users phone-first invitations", () => {
  it("renders single-role presets whose labels match the selected role", async () => {
    stubFetch((url, init) => {
      if (url === "/api/setup/users" && (init?.method ?? "GET") === "GET") {
        return json(200, loadBody());
      }
      return undefined;
    });

    render(<UsersStep />);
    const kitchenChip = await screen.findByRole("button", { name: "آشپزخانه" });
    const waiterChip = screen.getByRole("button", { name: "گارسون" });
    expect(screen.queryByRole("button", { name: "سالن و آشپزخانه" })).toBeNull();

    const roleSelect = screen.getByLabelText(/نقش/) as HTMLSelectElement;
    expect(roleSelect.value).toBe("manager");

    fireEvent.click(kitchenChip);
    expect(roleSelect.value).toBe("kitchen");
    expect(kitchenChip.getAttribute("aria-pressed")).toBe("true");
    expect(kitchenChip.className).toContain("min-h-11");

    fireEvent.click(waiterChip);
    expect(roleSelect.value).toBe("waiter");
    expect(waiterChip.getAttribute("aria-pressed")).toBe("true");
  });

  it("maps invalid_phone 400 to Persian copy with aria-invalid and a field hint", async () => {
    const posted: Array<Record<string, unknown>> = [];
    stubFetch((url, init) => {
      if (url === "/api/setup/users" && (init?.method ?? "GET") === "GET") {
        return json(200, loadBody());
      }
      if (url === "/api/setup/users" && init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json(400, { error: "invalid_phone" });
      }
      return undefined;
    });

    render(<UsersStep />);
    await screen.findByRole("button", { name: "آشپزخانه" });
    fireEvent.change(screen.getByLabelText(/نام و نام خانوادگی/), {
      target: { value: "سارا محمدی" },
    });
    const phone = screen.getByLabelText(/شمارهٔ موبایل/) as HTMLInputElement;
    fireEvent.change(phone, { target: { value: "12345" } });
    fireEvent.click(
      screen.getByRole("button", { name: "ثبت و ارسال دعوت پیامکی" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText("شمارهٔ موبایل معتبر نیست؛ نمونه: ۰۹۱۲۱۲۳۴۵۶۷."),
      ).toBeTruthy(),
    );
    expect(posted.at(-1)?.phone).toBe("12345");
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(phone.getAttribute("aria-describedby")).toBe("setup-user-phone-hint");
    expect(screen.getByText(/شماره باید با ۰۹ شروع شود/)).toBeTruthy();

    fireEvent.change(phone, { target: { value: "09121234567" } });
    await waitFor(() => expect(phone.getAttribute("aria-invalid")).toBeNull());
  });

  it("shows one SMS-not-configured notice before and after a stored invite", async () => {
    let posts = 0;
    stubFetch((url, init) => {
      if (url === "/api/setup/users" && (init?.method ?? "GET") === "GET") {
        return json(200, loadBody({ sms: { ready: false } }));
      }
      if (url === "/api/setup/users" && init?.method === "POST") {
        posts += 1;
        return json(200, {
          ok: true,
          invitationId: "inv-1",
          status: "pending",
          maskedPhone: "0912***4567",
          ttlMinutes: 15,
          delivery: { outcome: "sms_not_configured" },
        });
      }
      return undefined;
    });

    render(<UsersStep />);
    await screen.findByRole("button", { name: "آشپزخانه" });
    expect(
      screen.getAllByText(/سامانهٔ پیامک هنوز تنظیم نشده است/),
    ).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(/نام و نام خانوادگی/), {
      target: { value: "سارا محمدی" },
    });
    fireEvent.change(screen.getByLabelText(/شمارهٔ موبایل/), {
      target: { value: "09121234567" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "ثبت و ارسال دعوت پیامکی" }),
    );

    await waitFor(() => expect(posts).toBe(1));
    await waitFor(() =>
      expect(
        screen.getAllByText(/سامانهٔ پیامک هنوز تنظیم نشده است/),
      ).toHaveLength(1),
    );
  });

  it("labels invitations with semantic tones and icons, and keeps row actions 44px", async () => {
    const statuses = [
      "pending",
      "sent",
      "delivery_failed",
      "accepted",
      "active",
      "expired",
      "revoked",
    ] as const;
    stubFetch((url, init) => {
      if (url === "/api/setup/users" && (init?.method ?? "GET") === "GET") {
        return json(
          200,
          loadBody({
            invitations: statuses.map((status) => invitation(`inv-${status}`, status)),
          }),
        );
      }
      return undefined;
    });

    render(<UsersStep />);
    await screen.findByText("در انتظار ارسال");
    const section = screen.getByText(/دعوت‌های پیامکی/).parentElement!;
    const expected: Array<[string, string]> = [
      ["در انتظار ارسال", "text-foreground"],
      ["ارسال‌شده", "text-emerald-700"],
      ["ارسال‌ناموفق", "text-amber-700"],
      ["پذیرفته‌شده", "text-emerald-700"],
      ["فعال", "text-emerald-700"],
      ["منقضی‌شده", "text-amber-700"],
      ["لغوشده", "text-red-700"],
    ];
    for (const [label, toneClass] of expected) {
      const labelEl = within(section).getByText(label);
      const pill = labelEl.parentElement!;
      expect(pill.className).toContain(toneClass);
      expect(pill.querySelector("svg")).toBeTruthy();
    }

    const resendButtons = within(section).getAllByRole("button", {
      name: "ارسال دوباره",
    });
    const revokeButtons = within(section).getAllByRole("button", { name: "لغو" });
    expect(resendButtons).toHaveLength(4);
    expect(revokeButtons).toHaveLength(4);
    for (const button of [...resendButtons, ...revokeButtons]) {
      expect(button.className).toContain("min-h-11");
    }
    for (const button of revokeButtons) {
      expect(button.className).toContain("min-w-11");
    }
  });
});
