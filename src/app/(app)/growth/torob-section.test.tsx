// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { TorobSection } from "./torob-section";

vi.mock("@/app/dashboard/ui", async (original) => ({
  ...(await original<typeof import("@/app/dashboard/ui")>()),
  api: vi.fn(),
}));

const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, data, aborted: false }) as never;

const hoisted = vi.hoisted(() => ({
  websites: [] as unknown[],
  observations: [] as unknown[],
  posts: [] as { url: string; body: Record<string, unknown> }[],
}));

const connectedShop = {
  id: "s1",
  kind: "woocommerce",
  connectionId: "c2",
  domain: "beta.example",
  authorizationState: "authorized",
  authMode: "partner",
  tokenHint: null,
  providerShopId: "t1",
  approveUrl: null,
  authorizationError: null,
  publicationRule: "all",
  enabled: true,
  health: "ok",
  healthReason: null,
  lastCheckedAt: "2026-12-30T10:00:00.000Z",
};

const pendingShop = {
  ...connectedShop,
  id: "s2",
  connectionId: "c3",
  domain: "gamma.example",
  authorizationState: "pending_approval",
  enabled: false,
  approveUrl: "https://torob.example/approve/abc",
};

function defaultRows() {
  return [
    { kind: "woocommerce", connectionId: "c1", domain: "alpha.example", label: "Alpha", state: "eligible", shop: null, reason: null },
    { kind: "woocommerce", connectionId: "c2", domain: "beta.example", label: "Beta", state: "connected", shop: connectedShop, reason: null },
    { kind: "eshobe_cms", connectionId: "c3", domain: "gamma.example", label: "Gamma", state: "pending_approval", shop: pendingShop, reason: null },
  ];
}

beforeEach(() => {
  window.history.replaceState(null, "", "/growth/torob");
  hoisted.websites = defaultRows();
  hoisted.posts = [];
  hoisted.observations = [
    { shopId: "s1", shopStatus: "active", pages: 7, withProblem: 2, total: 7, observedAt: "2027-01-01T09:00:00.000Z", error: null },
  ];
  vi.mocked(api).mockImplementation(async (url, init) => {
    const value = String(url);
    if (value === "/api/growth/torob/shops" && (!init?.method || init.method === "GET")) {
      return ok({
        websites: hoisted.websites,
        observations: hoisted.observations,
        capabilities: { authorization: true, feed: true, listing: true, attribution: true },
      });
    }
    if (value === "/api/growth/torob/shops" && init?.method === "POST") {
      hoisted.posts.push({ url: value, body: JSON.parse(String(init.body)) });
      return ok({ ok: true });
    }
    if (value.endsWith("/feed") && init?.method === "POST") {
      hoisted.posts.push({ url: value, body: {} });
      return ok({
        status: "built",
        builtAt: "2027-01-01T10:00:00.000Z",
        blocked: null,
        summary: { total: 2, pageCount: 1, inStock: 2, outOfStock: 0, skippedTotal: 1, skippedByReason: [{ reason: "out_of_stock", count: 1, copy: "ناموجود است" }] },
        page: null,
        skipped: [{ productId: "p2", variantId: null, name: "Beta product", url: null, reason: "out_of_stock" }],
      });
    }
    return ok({});
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TorobSection websites list", () => {
  it("searches domains without changing the aggregate summary, and separates no-match from no-websites", async () => {
    const user = userEvent.setup();
    render(<TorobSection canManage canConfigure />);
    await screen.findByText("alpha.example");
    expect(screen.getByText("beta.example")).toBeTruthy();
    expect(screen.getByText("gamma.example")).toBeTruthy();
    const summary = document.querySelector('[aria-label="خلاصهٔ وب‌سایت‌ها"]') as HTMLElement;
    expect(summary).toBeTruthy();
    expect(within(summary).getAllByText("۱").length).toBe(3);
    expect(within(summary).getByText("۰")).toBeTruthy();
    const summaryBefore = summary.textContent;

    const searchBox = screen.getByLabelText(/جست‌وجوی دامنه/);
    await user.type(searchBox, "BETA");
    expect(screen.getByText("beta.example")).toBeTruthy();
    expect(screen.queryByText("alpha.example")).toBeNull();
    expect(screen.getByText("۱ از ۳ وب‌سایت")).toBeTruthy();
    const summaryAfter = document.querySelector('[aria-label="خلاصهٔ وب‌سایت‌ها"]') as HTMLElement;
    expect(summaryAfter.textContent).toBe(summaryBefore);
    expect(summaryAfter.className).toContain("summaryDuringSearch");

    await user.clear(searchBox);
    await user.type(searchBox, "nothing");
    expect(screen.getByText("وب‌سایتی با این دامنه پیدا نشد")).toBeTruthy();
    expect(screen.queryByText("وب‌سایتی برای اتصال نیست")).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "پاک کردن جست‌وجو" })[0]);
    expect(screen.getByText("alpha.example")).toBeTruthy();

    cleanup();
    hoisted.websites = [];
    render(<TorobSection canManage canConfigure />);
    expect(await screen.findByText("وب‌سایتی برای اتصال نیست")).toBeTruthy();
  });

  it("shows connection facts, Torob observation and the repair link on compact cards", async () => {
    render(<TorobSection canManage canConfigure />);
    await screen.findByText("beta.example");
    const beta = screen.getByText("beta.example").closest("article")!;
    expect(within(beta).getByText("متصل و مجاز")).toBeTruthy();
    expect(within(beta).getByText(/۷ محصول در ترب/)).toBeTruthy();
    expect(within(beta).getByText("کارگاه فروشگاه")).toBeTruthy();
    const gamma = screen.getByText("gamma.example").closest("article")!;
    expect(within(gamma).getByText("در انتظار تأیید ترب")).toBeTruthy();
  });
});

describe("TorobSection connection detail", () => {
  it("opens the connection sheet and preserves enable/disable, token, feed preview and connect actions", async () => {
    const user = userEvent.setup();
    render(<TorobSection canManage canConfigure />);
    await screen.findByText("beta.example");
    const beta = screen.getByText("beta.example").closest("article")!;
    await user.click(within(beta).getByRole("button", { name: "جزئیات اتصال" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 2, name: "beta.example" })).toBeTruthy();
    expect(within(dialog).getByText("https://beta.example/api/v1/torob/products/s1")).toBeTruthy();
    expect(within(dialog).getByText("فعال در ترب")).toBeTruthy();
    expect((within(dialog).getByRole("link", { name: "مدیریت انتشار" }) as HTMLAnchorElement).getAttribute("href")).toBe("/growth/torob/s1");

    await user.click(within(dialog).getByRole("button", { name: "خاموش کردن انتشار" }));
    await waitFor(() => expect(hoisted.posts.some((post) =>
      post.url === "/api/growth/torob/shops" && JSON.stringify(post.body) === JSON.stringify({ action: "disable", shopId: "s1" }))).toBe(true));

    await user.click(within(dialog).getByRole("button", { name: "پیش‌نمایش فید" }));
    expect(await within(dialog).findByText(/آمادهٔ ارسال: ۲ صفحه/)).toBeTruthy();
    expect(within(dialog).getByText("ناموجود است (۱)")).toBeTruthy();
    expect(within(dialog).getByText(/Beta product/)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "ثبت توکن ترب" }));
    const tokenInput = within(dialog).getByLabelText("توکن فروشگاهی ترب");
    await user.type(tokenInput, "secret-token-123");
    await user.click(within(dialog).getByRole("button", { name: /^ثبت توکن$/ }));
    await waitFor(() => expect(hoisted.posts.some((post) =>
      post.url === "/api/growth/torob/shops" && JSON.stringify(post.body) === JSON.stringify({ action: "token", shopId: "s1", token: "secret-token-123" }))).toBe(true));
    expect(screen.queryByDisplayValue("secret-token-123")).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const alpha = screen.getByText("alpha.example").closest("article")!;
    await user.click(within(alpha).getByRole("button", { name: "اتصال به ترب" }));
    await waitFor(() => expect(hoisted.posts.some((post) =>
      post.url === "/api/growth/torob/shops" && JSON.stringify(post.body) === JSON.stringify({ action: "connect", kind: "woocommerce", connectionId: "c1" }))).toBe(true));
  });

  it("keeps the detail read-only with no management or configuration actions when permissions are absent", async () => {
    const user = userEvent.setup();
    render(<TorobSection canManage={false} canConfigure={false} />);
    await screen.findByText("beta.example");
    const alpha = screen.getByText("alpha.example").closest("article")!;
    expect(within(alpha).queryByRole("button", { name: "اتصال به ترب" })).toBeNull();
    const gamma = screen.getByText("gamma.example").closest("article")!;
    await user.click(within(gamma).getByRole("button", { name: "جزئیات اتصال" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "قطع اتصال" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "ثبت توکن ترب" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /انتشار/ })).toBeNull();
    expect(within(dialog).getByText(/دسترسی شما فقط خواندنی است/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "ادامهٔ تأیید در ترب" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "درخواست اتصال به ترب" })).toBeNull();
  });

  it("shows the authorization callback outcome once and clears it from the URL", async () => {
    window.history.replaceState(null, "", "/growth/torob?torob=connected");
    render(<TorobSection canManage canConfigure />);
    expect(await screen.findByText("اتصال این فروشگاه به ترب تأیید شد. برای انتشار، کلید انتشار را روشن کنید.")).toBeTruthy();
    expect(window.location.search).toBe("");
    cleanup();

    window.history.replaceState(null, "", "/growth/torob?torob=denied");
    render(<TorobSection canManage canConfigure />);
    expect(await screen.findByText("شما درخواست اتصال را در ترب رد کردید؛ هر زمان خواستید می‌توانید دوباره بفرستید.")).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});
