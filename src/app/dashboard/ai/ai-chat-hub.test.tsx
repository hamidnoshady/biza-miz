// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replaceMock = vi.fn();
const refreshMock = vi.fn();
let currentSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
    push: vi.fn(),
    refresh: refreshMock,
  }),
  useSearchParams: () => currentSearchParams,
  usePathname: () => "/dashboard",
}));

vi.mock("@gsap/react", () => ({
  useGSAP: (cb: () => void) => {
    React.useEffect(() => {
      cb();
    }, [cb]);
  },
}));

vi.mock("@/components/feature-lock", () => ({
  useFeatureLocked: () => false,
}));

vi.mock("@/components/money/money-context", () => ({
  useMoney: () => ({
    unit: "rial",
    format: (v: number) => `${v} ریال`,
  }),
}));

import { AiChatHub } from "./ai-chat-hub";
import { AiConversationsSidebar } from "./ai-conversations-sidebar";
import { AiWorkspaceContext } from "./ai-workspace-context";
import { AiManagementSheet } from "./ai-management-sheet";
import { AiMemoryPanel } from "./ai-memory-panel";
import { AiResearchPanel } from "./ai-research-panel";
import { AiTaskSelector } from "@/components/ai/ai-task-selector";

describe("Issue #905 — AI Chat Hub, Clean Composer (+ Menu), Left History Panel, and Management UX/UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1366,
    });
    window.HTMLElement.prototype.scrollTo = vi.fn();
    // Radix Select scrolls its highlighted item into view; jsdom has no layout.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders a clean default composer, minimal header without New Chat or context chips, bottom-left send button, and collapsible physical-left history panel", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ai/projects")) {
        return {
          ok: true,
          json: async () => ({ projects: [{ id: "p-1", name: "برج ساحلی" }] }),
        } as Response;
      }
      if (url.startsWith("/api/ai/conversations")) {
        return {
          ok: true,
          json: async () => ({ conversations: [], hasMore: false, nextCursor: null }),
        } as Response;
      }
      if (url.startsWith("/api/ai/chat")) {
        return {
          ok: true,
          body: null,
          json: async () => ({}),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({}),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const starterPrompts = [
      "وضعیت پروژه‌های عمرانی و صورت‌وضعیت‌ها را خلاصه کن.",
      "خلاصهٔ وضعیت مالی، مطالبات و هزینه‌های این ماه را نشان بده.",
      "کدام وظایف در میز کار عقب افتاده‌اند؟",
    ];

    const { container } = render(
      <AiChatHub
        canManageAi={true}
        canAutoApply={false}
        allowedPanelSections={["memory", "usage"]}
        eligibleTaskIds={["general", "sales", "accounting", "customers"]}
        starterPrompts={starterPrompts}
        accessibleFocuses={["all", "workspace", "accounting"]}
        industry="architecture_construction"
      />,
    );

    // Heading and starter prompts are visible
    expect(
      screen.getByRole("heading", { name: "امروز چطور می‌توانم کمکتان کنم؟" }),
    ).toBeTruthy();

    // No restaurant-only starter prompts for an AEC tenant
    expect(container.textContent).not.toContain("آیتم‌های منو");
    expect(container.innerHTML).not.toContain("min-h-[60vh]");

    // Minimal header: NO New Chat button in header, NO task/focus/mode/project chips
    const header = container.querySelector("header")!;
    expect(within(header).getByRole("group", { name: "وضعیت و مجوز گفتگو" })).toBeTruthy();
    expect(within(header).queryByRole("button", { name: "گفت‌وگوی جدید" })).toBeNull();
    expect(header.textContent).not.toContain("تمرکز:");
    expect(header.textContent).not.toContain("حالت:");
    expect(header.textContent).not.toContain("پروژه:");

    // The welcome composer starts as a compact one-line field with a visible shadcn mode selector.
    const composerBox = container.querySelector("[data-composer-box]")!;
    expect(composerBox.getAttribute("data-composer-collapsed")).toBe("true");
    expect(composerBox.querySelectorAll("select")).toHaveLength(0);
    const textarea = within(composerBox as HTMLElement).getByLabelText("پیام") as HTMLTextAreaElement;
    expect(textarea.rows).toBe(1);
    expect(within(composerBox as HTMLElement).queryByRole("combobox", { name: /وظیفه دستیار/ })).toBeNull();
    expect(within(composerBox as HTMLElement).queryByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" })).toBeNull();
    const modeSelect = within(composerBox as HTMLElement).getByRole("combobox", { name: /حالت پاسخ‌گویی: خودکار/ });
    const modeIcon = modeSelect.querySelector("svg");
    expect(modeIcon).toBeTruthy();
    fireEvent.click(modeIcon!);
    expect(composerBox.getAttribute("data-composer-collapsed")).toBe("true");
    expect(screen.getByRole("option", { name: /خودکار/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /سریع/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /تفکر عمیق/ })).toBeTruthy();
    // Issue #1367 — Deep Research is not a fourth mode and has no menu item.
    expect(screen.queryByRole("option", { name: /پژوهش عمیق/ })).toBeNull();
    fireEvent.keyDown(modeSelect, { key: "Escape" });
    expect(within(composerBox as HTMLElement).queryByLabelText("تنظیمات این پیام")).toBeNull();
    expect(within(composerBox as HTMLElement).queryByLabelText("جست‌وجو در گزارش‌ها و گفتگوهای قبلی")).toBeNull();

    const sendBtn = within(composerBox as HTMLElement).getByRole("button", { name: "ارسال پیام" });
    const toolbar = sendBtn.parentElement!;
    expect(toolbar.dir).toBe("rtl");
    expect(toolbar.firstElementChild).toBe(modeSelect);
    expect(toolbar.lastElementChild).toBe(sendBtn);

    // Desktop physical-left history panel is rendered with New Chat inside it
    const historyAside = screen.getByRole("complementary", {
      name: "تاریخچهٔ گفتگوها",
    });
    expect(
      within(historyAside).getByRole("button", { name: "گفت‌وگوی جدید" }),
    ).toBeTruthy();

    // Opening chat must NOT auto-fetch or auto-run /api/ai/widgets
    const widgetCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith("/api/ai/widgets"),
    );
    expect(widgetCalls).toHaveLength(0);

    // Clicking a starter card fills the composer draft and focuses it WITHOUT calling /api/ai/chat
    const starterBtn = screen.getByRole("button", {
      name: starterPrompts[0]!,
    });
    fireEvent.click(starterBtn);

    expect(textarea.value).toBe(starterPrompts[0]);
    await waitFor(() => {
      expect(composerBox.getAttribute("data-composer-collapsed")).toBe("false");
    });
    expect(screen.getByRole("combobox", { name: /وظیفه دستیار/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" })).toBeTruthy();

    // Collapsing the left history panel releases the panel completely, saves preference,
    // shows only the minimal reopen button, and preserves the composer draft
    fireEvent.click(
      within(historyAside).getByRole("button", {
        name: "جمع کردن تاریخچهٔ گفتگوها",
      }),
    );
    expect(
      screen.queryByRole("complementary", { name: "تاریخچهٔ گفتگوها" }),
    ).toBeNull();
    expect(window.localStorage.getItem("ai-history-panel-preference")).toBe(
      "collapsed",
    );
    expect(textarea.value).toBe(starterPrompts[0]);

    // Reopening from the minimal control restores the left history panel
    const reopenBtn = screen.getByRole("button", {
      name: "باز کردن تاریخچهٔ گفتگوها",
    });
    fireEvent.click(reopenBtn);
    expect(
      screen.getByRole("complementary", { name: "تاریخچهٔ گفتگوها" }),
    ).toBeTruthy();
    expect(window.localStorage.getItem("ai-history-panel-preference")).toBe(
      "expanded",
    );

    // IME composition Enter (isComposing / keyCode 229) must NOT send the message
    fireEvent.keyDown(textarea, {
      key: "Enter",
      shiftKey: false,
      isComposing: true,
      keyCode: 229,
    });
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/ai/chat")),
    ).toHaveLength(0);
  });

  it("expands the compact composer when its empty surface is clicked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ conversations: [], projects: [] }),
      })) as unknown as typeof fetch,
    );

    render(
      <AiChatHub
        canManageAi={false}
        canAutoApply={false}
        allowedPanelSections={[]}
        eligibleTaskIds={["general"]}
        accessibleFocuses={["all"]}
      />,
    );

    const composerBox = document.querySelector("[data-composer-box]") as HTMLElement;
    expect(composerBox.getAttribute("data-composer-collapsed")).toBe("true");

    fireEvent.click(composerBox);

    await waitFor(() => {
      expect(composerBox.getAttribute("data-composer-collapsed")).toBe("false");
    });
    expect(screen.getByRole("combobox", { name: /وظیفه دستیار/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" })).toBeTruthy();
  });

  it("keeps task and Auto/Fast/Thinking beside Send, and limits + to supported attachments and context", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ai/projects")) {
        return { ok: true, json: async () => ({ projects: [{ id: "p-1", name: "برج ساحلی" }] }) } as Response;
      }
      if (url.startsWith("/api/ai/conversations")) {
        return { ok: true, json: async () => ({ conversations: [], hasMore: false, nextCursor: null }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AiChatHub
        canManageAi={true}
        canAutoApply={false}
        allowedPanelSections={["memory"]}
        eligibleTaskIds={["general", "sales", "accounting"]}
        accessibleFocuses={["all", "workspace", "accounting"]}
        industry="architecture_construction"
      />,
    );

    const textarea = screen.getByLabelText("پیام") as HTMLTextAreaElement;
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: "پیش‌نویس تستی من" } });

    const modeSelect = screen.getByRole("combobox", { name: /حالت پاسخ‌گویی: خودکار/ });
    fireEvent.click(modeSelect);
    fireEvent.click(screen.getByRole("option", { name: "تفکر عمیق" }));
    expect(screen.getByRole("combobox", { name: /حالت پاسخ‌گویی: تفکر عمیق/ })).toBeTruthy();
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining("mode=thinking"), { scroll: false });

    const taskSelect = screen.getByRole("combobox", { name: /وظیفه دستیار/ });
    fireEvent.click(taskSelect);
    fireEvent.click(screen.getByRole("option", { name: "تحلیل فروش" }));
    expect(screen.getByRole("combobox", { name: /وظیفه دستیار: تحلیل فروش/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: /وظیفه دستیار: تحلیل فروش/ }));
    fireEvent.click(screen.getByRole("option", { name: /وظیفهٔ سفارشی/ }));
    const customInput = screen.getByPlaceholderText(/پاسخ‌ها را کوتاه/);
    fireEvent.change(customInput, { target: { value: "خروجی فقط بولت‌پوینت" } });
    fireEvent.click(screen.getByRole("button", { name: "اعمال وظیفه" }));
    expect(screen.getByRole("combobox", { name: /وظیفه دستیار: وظیفهٔ سفارشی/ })).toBeTruthy();

    const customTaskSelect = screen.getByRole("combobox", { name: /وظیفه دستیار: وظیفهٔ سفارشی/ });
    fireEvent.click(customTaskSelect);
    fireEvent.click(screen.getByRole("option", { name: "تحلیل فروش" }));
    expect(screen.getByRole("combobox", { name: /وظیفه دستیار: تحلیل فروش/ })).toBeTruthy();

    const plusBtn = screen.getByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" });
    fireEvent.click(plusBtn);
    expect(screen.getByText("بارگذاری فایل")).toBeTruthy();
    expect(screen.getByText("انتخاب از کتابخانه رسانه")).toBeTruthy();
    expect(screen.queryByText("تصویر فاکتور / رسید")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "تنظیمات این پیام" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /جست‌وجو در گزارش‌ها و گفتگوها/ })).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "تمرکز دستیار: همهٔ بخش‌ها" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "حسابداری و فروش" }));
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining("focus=accounting"), { scroll: false });

    fireEvent.click(plusBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: /^پروژه:/ }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "برج ساحلی" }));
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining("project=p-1"), { scroll: false });
    expect(textarea.value).toBe("پیش‌نویس تستی من");
  });

  it("issue #1546 — disables Fast in the picker when the deployment has not configured it", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ai/modes")) {
        return {
          ok: true,
          json: async () => ({
            modes: [
              { mode: "auto", available: true, reason: null },
              { mode: "instant", available: false, reason: "fast_alias_not_configured" },
              { mode: "thinking", available: true, reason: null },
            ],
          }),
        } as Response;
      }
      if (url.startsWith("/api/ai/projects")) {
        return { ok: true, json: async () => ({ projects: [] }) } as Response;
      }
      if (url.startsWith("/api/ai/conversations")) {
        return { ok: true, json: async () => ({ conversations: [], hasMore: false, nextCursor: null }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AiChatHub
        canManageAi={true}
        canAutoApply={false}
        allowedPanelSections={["memory"]}
        eligibleTaskIds={["general", "sales", "accounting"]}
        accessibleFocuses={["all", "workspace", "accounting"]}
        industry="architecture_construction"
      />,
    );

    const modeSelect = screen.getByRole("combobox", { name: /حالت پاسخ‌گویی: خودکار/ });
    fireEvent.click(modeSelect);
    const fast = await screen.findByRole("option", { name: /سریع/ });
    // Disabled, with the reason shown — not offered and then refused at send.
    expect(fast.getAttribute("aria-disabled")).toBe("true");
    expect(fast.textContent).toContain("پیکربندی نشده");

    // Auto and Thinking remain selectable.
    fireEvent.click(screen.getByRole("option", { name: "تفکر عمیق" }));
    expect(screen.getByRole("combobox", { name: /حالت پاسخ‌گویی: تفکر عمیق/ })).toBeTruthy();
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining("mode=thinking"), { scroll: false });
  });

  it("issue #1546 — a restored ?mode=instant falls back to Auto when Fast is unavailable", async () => {
    currentSearchParams = new URLSearchParams("mode=instant");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/ai/modes")) {
          return {
            ok: true,
            json: async () => ({
              modes: [
                { mode: "auto", available: true, reason: null },
                { mode: "instant", available: false, reason: "fast_alias_not_configured" },
                { mode: "thinking", available: true, reason: null },
              ],
            }),
          } as Response;
        }
        if (url.startsWith("/api/ai/projects")) {
          return { ok: true, json: async () => ({ projects: [] }) } as Response;
        }
        if (url.startsWith("/api/ai/conversations")) {
          return { ok: true, json: async () => ({ conversations: [], hasMore: false, nextCursor: null }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }),
    );

    render(
      <AiChatHub
        canManageAi={true}
        canAutoApply={false}
        allowedPanelSections={["memory"]}
        eligibleTaskIds={["general", "sales", "accounting"]}
        accessibleFocuses={["all", "workspace", "accounting"]}
        industry="architecture_construction"
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: /حالت پاسخ‌گویی: خودکار/ })).toBeTruthy();
    });
    expect(replaceMock.mock.calls.at(-1)?.[0]).not.toContain("mode=instant");
  });

  it("issue #1367 — offers no Deep Research entry in the mode selector and opens read-only history from its bookmark", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ runs: [], retired: true }),
      })) as unknown as typeof fetch,
    );
    currentSearchParams = new URLSearchParams({ aiPanel: "research" });

    render(
      <AiChatHub
        canManageAi={false}
        canAutoApply={false}
        allowedPanelSections={["research"]}
      />,
    );

    // The retired Deep Research entry is not a mode and has no menu item; the
    // first composer test pins the picker's three options.
    //
    // The old bookmark still lands on the member's own history, read-only.
    expect(screen.getByRole("heading", { name: "تاریخچهٔ پژوهش عمیق" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /ساخت پژوهش/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /تأیید و اجرا/ })).toBeNull();
    expect(replaceMock.mock.calls.some(([url]) => String(url).includes("mode=deep_research"))).toBe(false);
  });

  it("opens history in a left-side Sheet drawer with New Chat on narrow viewports without rendering a permanent desktop history rail", async () => {
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 390,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ conversations: [], hasMore: false, nextCursor: null }),
      }),
    );

    render(
      <AiChatHub
        canManageAi={false}
        canAutoApply={false}
        allowedPanelSections={[]}
        eligibleTaskIds={["general"]}
        accessibleFocuses={["all"]}
      />,
    );

    // No permanent desktop aside on narrow viewport
    expect(
      screen.queryByRole("complementary", { name: "تاریخچهٔ گفتگوها" }),
    ).toBeNull();

    // Clicking the history button opens the left-side Sheet drawer with New Chat inside
    const openHistoryBtn = screen.getByRole("button", {
      name: "باز کردن تاریخچهٔ گفتگوها",
    });
    fireEvent.click(openHistoryBtn);

    const dialog = await screen.findByRole("dialog", {
      name: "گفتگوهای اخیر",
    });
    expect(dialog.className).toContain("left-0");
    expect(dialog.className).toContain("v18-surface-root");
    expect(
      within(dialog).getByRole("button", { name: "گفت‌وگوی جدید" }),
    ).toBeTruthy();
  });

  it("shows a distinct error state with Retry when project loading fails in AiWorkspaceContext", async () => {
    let shouldFail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (shouldFail) {
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ projects: [{ id: "p-1", name: "پروژهٔ الف" }] }),
        } as Response;
      }),
    );

    render(
      <AiWorkspaceContext
        appFocus="all"
        onAppFocusChange={vi.fn()}
        runtimeMode="auto"
        onRuntimeModeChange={vi.fn()}
        projectId={null}
        onProjectChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("خطا در خواندن پروژه‌ها")).toBeTruthy();
    });

    // Clicking Retry reloads the project list
    shouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: /تلاش مجدد/ }));

    await waitFor(() => {
      const projectSelect = screen.getByLabelText("پروژه") as HTMLSelectElement;
      expect(
        Array.from(projectSelect.options).some((o) => o.textContent?.includes("پروژهٔ الف")),
      ).toBe(true);
    });
  });

  it("renders persistent inline error with Retry, server-backed search, and older pagination in AiConversationsSidebar", async () => {
    let failFirst = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (failFirst) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: "خطا در دریافت گفتگوها" }),
        } as Response;
      }
      if (url.includes("before=")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            conversations: [
              {
                id: "conv-older",
                mode: "dashboard",
                title: "گفتگوی قدیمی‌تر",
                lastMessageAt: "2026-02-01T10:00:00.000Z",
                createdAt: "2026-02-01T09:00:00.000Z",
              },
            ],
            hasMore: false,
            nextCursor: null,
          }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          conversations: [
            {
              id: "conv-1",
              mode: "dashboard",
              title: "بررسی فروش امروز",
              lastMessageAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
          hasMore: true,
          nextCursor: {
            before: "2026-03-01T12:00:00.000Z",
            beforeId: "11111111-1111-4111-8111-111111111111",
          },
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AiConversationsSidebar
        activeId="conv-1"
        refreshToken={0}
        onSelect={vi.fn()}
      />,
    );

    // Persistent inline error state is shown with Retry button (not disguised as empty history)
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.getByText("خطا در دریافت گفتگوها")).toBeTruthy();
    });

    // Retry succeeds and loads first page + "نمایش گفتگوهای قدیمی‌تر" button
    failFirst = false;
    fireEvent.click(screen.getByRole("button", { name: /تلاش مجدد/ }));

    await waitFor(() => {
      expect(screen.getByText("بررسی فروش امروز")).toBeTruthy();
      expect(screen.getByText("امروز")).toBeTruthy();
    });

    const loadOlderBtn = screen.getByRole("button", {
      name: /نمایش گفتگوهای قدیمی‌تر/,
    });
    fireEvent.click(loadOlderBtn);

    await waitFor(() => {
      expect(screen.getByText("گفتگوی قدیمی‌تر")).toBeTruthy();
    });

    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes("before=2026-03-01T12%3A00%3A00.000Z") &&
        String(url).includes("beforeId=11111111-1111-4111-8111-111111111111"),
      ),
    ).toBe(true);
  });

  it.each([
    [401, "نشست شما منقضی شده است. دوباره وارد شوید."],
    [403, "به تاریخچهٔ گفتگوها دسترسی ندارید."],
    [503, "تاریخچهٔ گفتگوها موقتاً در دسترس نیست. دوباره تلاش کنید."],
    [200, "پاسخ تاریخچهٔ گفتگوها معتبر نیست."],
  ])("distinguishes history response %s from an empty list", async (status, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>fallback</html>", { status })));
    render(<AiConversationsSidebar activeId={null} refreshToken={0} onSelect={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(message);
  });

  it("filters management sheet tabs by allowedSections and updates retired Knowledge copy in AiMemoryPanel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ entries: [], runs: [] }),
      })) as unknown as typeof fetch,
    );

    render(
      <AiManagementSheet
        section="usage"
        canAutoApply={false}
        allowedSections={["usage"]}
        onSectionChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Only "مصرف و هزینه" tab is shown; "حافظهٔ دستیار" and "همکاران هوشمند" are hidden
    expect(screen.getByRole("button", { name: /مصرف و هزینه/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /حافظهٔ دستیار/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /همکاران هوشمند/ })).toBeNull();

    // AiMemoryPanel references actual destinations instead of retired «دانش»
    const { container: memContainer } = render(<AiMemoryPanel />);
    expect(memContainer.textContent).toContain("میز کار من");
    expect(memContainer.textContent).toContain("کتابخانهٔ رسانه");
    expect(memContainer.textContent).not.toContain("«دانش»");
  });

  it("issue #1367 — AiResearchPanel is read-only: it shows a historical run and offers no create or approve control", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => ({
      ok: true,
      status: 200,
      json: async () => ({
        retired: true,
        runs: [
          {
            id: "run-1",
            question: "تحلیل جامع فروش سه ماه گذشته",
            status: "succeeded",
            roundsUsed: 2,
            maxRounds: 4,
            estimatedMaxCostUsd: 0.45,
            spendCapUsd: 1,
            actualCostUsd: 0.12,
            answer: "فروش شعبهٔ مرکزی بیشتر بود.",
            findings: [{ claim: "فروش مرکزی بیشتر بود", sourceRefs: ["tool:run_report"] }],
            sources: [
              {
                kind: "tool",
                ref: "tool:run_report",
                title: "گزارش فروش",
                count: 3,
              },
            ],
            error: null,
          },
        ],
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<AiResearchPanel />);

    await waitFor(() => {
      expect(screen.getByText("فروش شعبهٔ مرکزی بیشتر بود.")).toBeTruthy();
    });

    // The retirement is stated, and no control can create or start a run.
    expect(screen.getByText(/پژوهش عمیق بازنشسته شده است/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/فروش سه ماه گذشته/)).toBeNull();
    expect(screen.queryByRole("button", { name: /ساخت پژوهش/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /تأیید و اجرا/ })).toBeNull();

    // History itself is still checkable: the sourced findings are reachable.
    fireEvent.click(screen.getByRole("button", { name: "نمایش منابع" }));
    expect(screen.getAllByText(/tool:run_report/).length).toBeGreaterThan(0);

    // Only the read endpoint was touched.
    expect(
      fetchMock.mock.calls.every(([url]) => String(url) === "/api/ai/research"),
    ).toBe(true);
  });

  it("deduplicates the custom task option in AiTaskSelector, filters by eligibleTaskIds, and clears stale customTask when switching to a preset", () => {
    const onSelectTask = vi.fn();
    const onCustomTask = vi.fn();

    render(
      <AiTaskSelector
        mode="dashboard"
        task="custom"
        customTask="بررسی سفارشی قبلی"
        onSelectTask={onSelectTask}
        onCustomTask={onCustomTask}
        eligibleTaskIds={["general", "sales", "accounting", "custom"]}
      />,
    );

    const trigger = screen.getByRole("button", { name: /وظیفهٔ دستیار/ });
    fireEvent.keyDown(trigger, { key: "Enter" });

    // Only one "سفارشی…" menuitem is rendered in the menu
    const customOptions = screen.getAllByRole("menuitem", { name: /سفارشی…/ });
    expect(customOptions).toHaveLength(1);

    // Menu task is filtered out because it is not in eligibleTaskIds
    expect(screen.queryByRole("menuitem", { name: /منو/ })).toBeNull();

    // Selecting a preset clears stale customTask and switches taskId
    const salesOption = screen.getByRole("menuitem", { name: /تحلیل فروش/ });
    fireEvent.click(salesOption);

    expect(onSelectTask).toHaveBeenCalledWith("sales");
    expect(onCustomTask).toHaveBeenCalledWith("");
  });

  it("keeps starter cards and `+` menu project controls restricted to eligible functions when focus or URL project changes in AiChatHub", async () => {
    currentSearchParams = new URLSearchParams({
      focus: "accounting",
      project: "proj-1",
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ projects: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AiChatHub
        canManageAi={false}
        canAutoApply={false}
        allowedPanelSections={[]}
        eligibleTaskIds={["general", "inventory"]}
        accessibleFocuses={["all", "accounting"]}
        industry="wholesale"
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "کدام اقلام رو به اتمام‌اند و باید خرید شوند؟",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "حساب‌هایم را کامل بررسی کن و یافته‌ها را بگو.",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: /وضعیت وظایف و موانع این پروژه/,
      }),
    ).toBeNull();

    // The welcome composer starts collapsed; expand it before opening the `+` menu
    fireEvent.click(document.querySelector("[data-composer-box]") as HTMLElement);
    // Open `+` menu and verify the project item is hidden when `workspace` is not in `accessibleFocuses`
    fireEvent.click(
      screen.getByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" }),
    );
    expect(screen.queryByRole("menuitem", { name: /^پروژه:/ })).toBeNull();
  });

  it("loads a conversation from the left history panel without resetting while router.replace is in-flight, and supports project retry & search inside `+`", async () => {
    let failProjects = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/ai/projects")) {
        if (failProjects) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: "خطای دریافت پروژه‌ها" }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            projects: [{ id: "proj-9", name: "پروژه مالی پاییز" }],
          }),
        } as Response;
      }
      if (url.startsWith("/api/ai/conversations/conv-42")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            conversation: {
              id: "conv-42",
              mode: "dashboard",
              title: "تحلیل سود مهرماه",
              projectId: null,
            },
            messages: [
              {
                id: "m-1",
                role: "user",
                content: "سود مهرماه چقدر بود؟",
                createdAt: new Date().toISOString(),
              },
              {
                id: "m-2",
                role: "assistant",
                content: "سود خالص مهرماه ۹۵٬۰۰۰٬۰۰۰ ریال بوده است.",
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        } as Response;
      }
      if (url.startsWith("/api/ai/conversations")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            conversations: [
              {
                id: "conv-42",
                mode: "dashboard",
                title: "تحلیل سود مهرماه",
                lastMessageAt: new Date().toISOString(),
                createdAt: new Date().toISOString(),
              },
            ],
            hasMore: false,
            nextCursor: null,
          }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [] }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AiChatHub canManageAi={true} canAutoApply={true} />);

    // Wait for conversation in left history panel and click it (router.replace does not mutate currentSearchParams in this mock)
    const convBtn = await screen.findByText("تحلیل سود مهرماه");
    fireEvent.click(convBtn);

    await waitFor(() => {
      expect(
        screen.getByText("سود خالص مهرماه ۹۵٬۰۰۰٬۰۰۰ ریال بوده است."),
      ).toBeTruthy();
    });

    // Open `+` menu -> Project sub-view shows error + Retry button (`تلاش مجدد`)
    fireEvent.keyDown(
      screen.getByRole("button", { name: "افزودن پیوست و ابزارهای گفتگو" }),
      { key: "Enter" },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /^پروژه:/ }));

    const retryBtn = await screen.findByRole("button", {
      name: /تلاش مجدد/,
    });
    failProjects = false;
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(
        screen.getByRole("menuitemradio", { name: /پروژه مالی پاییز/ }),
      ).toBeTruthy();
    });

    // Search was intentionally removed from the attachment menu.
    fireEvent.click(screen.getByRole("button", { name: "بازگشت به منوی ابزارها" }));
    expect(screen.queryByRole("menuitem", { name: /جست‌وجو در گزارش‌ها و گفتگوها/ })).toBeNull();
  });
});
