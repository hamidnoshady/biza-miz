// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CrmOverview } from "@/lib/crm-overview";
import type { GrowthOverview } from "@/lib/growth-overview";
import { CrmOverviewSection } from "../crm/overview-section";
import { OverviewSection as GrowthOverviewSection } from "../growth/overview-section";

// The migrated command headers render `KnowledgeHelpButton`, which reads the
// current route; the homes under test sit at their overview routes.
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/overview",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const windowRange = { from: "2026-01-01", to: "2026-01-30" };
const crm: CrmOverview = {
  window: windowRange,
  customers: { total: 0, active: 0, new30d: 0, newPrevious30d: 0, withPhone: 0, withEmail: 0, neverPurchased: 0 },
  consent: { smsGranted: 0, emailGranted: 0, smsReachable: 0, emailReachable: 0, smsCoveragePercent: 0 },
  lifecycle: [], lastScoredAt: null,
  retention: { priorCount: 0, currentCount: 0, retainedCount: 0, churnedCount: 0, newCount: 0, retentionRate: 0, churnRate: 0 },
  value: { totalHistoricRial: "0", averageCustomerRial: "0", storeCreditRial: "0" },
  pipeline: { openCount: 0, openValueRial: "0", weightedValueRial: "0", winRatePercent: 0, byStage: [] },
  cases: { open: 0, urgent: 0, resolved30d: 0, medianResolutionHours: null },
  tasks: { open: 0, overdue: 0, dueToday: 0 }, segments: { total: 0, names: [] }, topCustomers: [], duplicates: 0,
};
const growth: GrowthOverview = {
  window: windowRange, hasLocation: false,
  campaigns: {
    counts: { live: 0, scheduled: 0, paused: 0, ended: 0 }, list: [], applications: 0,
    discountRial: 0, discountBudgetRial: null, top: [],
  },
  loyalty: {
    programs: 0, pointsOutstanding: 0, pointsValueEstimate: 0, earned30d: 0, redeemed30d: 0,
    customersWithPoints: 0, customersTotal: 0,
  },
  giftCards: { issued30d: 0, issuedValue30d: 0, outstandingRial: 0 }, commission: null,
  repurchase: { due: 0, sample: [] }, bridge: [], activity: [],
};

function showHome(
  app: "crm" | "growth",
  catalog: Response | Promise<Response>,
  preflight?: (body: Record<string, unknown>) => Response | Promise<Response>,
  failOverview = false,
) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === `/api/${app}/overview`) {
      if (failOverview) return Response.json({}, { status: 503 });
      return Response.json({ overview: app === "crm" ? { ...crm, duplicates: 1 } : growth });
    }
    if (url === "/api/crm/queues") return Response.json({ queues: [] });
    if (url === `/api/playbooks?app=${app}`) return catalog;
    if (url === "/api/playbooks" && init?.method === "POST" && preflight) {
      return preflight(JSON.parse(String(init.body)) as Record<string, unknown>);
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", request);
  render(app === "crm"
    ? <CrmOverviewSection onGoToSection={vi.fn()} />
    : <GrowthOverviewSection onGoToSection={vi.fn()} canOpenSection={() => false} />);
  return request;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Read the accessibility tree, not the source: only visible panels count.
function expectHomeOutline() {
  const headings = screen.getAllByRole("heading");
  expect(headings[0].tagName).toBe("H1");
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  for (const heading of headings.slice(1)) {
    if (heading.closest(".v18-panel-head")) expect(heading.tagName, heading.textContent ?? "").toBe("H2");
  }
}

describe("overview heading order", () => {
  it.each(["crm", "growth"] as const)("keeps the %s page heading when the overview fails", async (app) => {
    showHome(app, Response.json({ templates: [] }), undefined, true);
    await screen.findByRole("alert");
    expectHomeOutline();
    if (app === "crm") expect(screen.getByRole("heading", { level: 2, name: "بارگذاری میز کار" })).toBeTruthy();
  });

  it.each(["crm", "growth"] as const)("renders %s home panels as peers of featured templates", async (app) => {
    showHome(app, Response.json({ templates: [] }));
    await screen.findByRole("region", { name: "قالب‌های آماده" });
    if (app === "crm") {
      await screen.findByRole("heading", { level: 2, name: "امروز" });
      expect(screen.getByRole("heading", { level: 2, name: "مشتریان تکراری" })).toBeTruthy();
    }
    expect(screen.getByRole("heading", { level: 2, name: app === "crm" ? "شروع کار با پروندهٔ مشتریان" : "شروع برنامهٔ رشد" })).toBeTruthy();
    expectHomeOutline();
  });
});

describe("featured playbooks on app homes", () => {
  it.each(["crm", "growth"] as const)("shows the %s catalog and links to its own gallery without launching", async (app) => {
    const card = {
      key: "follow-up", localized: { titleFa: "پیگیری", outcomeFa: "فروش", summaryFa: "پیگیری مشتری" },
      stepsFa: [], setupMinutes: null, activeInstances: 0,
      eligibility: { state: "requires_setup", launchable: false },
    };
    const ready = {
      ...card, key: "welcome", localized: { ...card.localized, titleFa: "خوشامدگویی" },
      eligibility: { state: "available", launchable: true },
    };
    const request = showHome(app, Response.json({ templates: [card, ready] }));
    const link = await screen.findByRole("link", { name: "نمایش همه" });
    expect(link.getAttribute("href")).toBe(`/${app}/templates`);
    expect(request).toHaveBeenCalledWith(`/api/playbooks?app=${app}`);
    expect(screen.getByRole("button", { name: "مشاهده پیش‌نیازها" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "پیش‌نمایش و اجرا" })).toBeTruthy();
    expect(request.mock.calls.filter(([url]) => url.startsWith("/api/playbooks"))).toHaveLength(1);
  });

  it("shows an empty catalog without a launch action", async () => {
    let finish!: (response: Response) => void;
    const catalog = new Promise<Response>((resolve) => { finish = resolve; });
    showHome("crm", catalog);
    await screen.findByRole("button", { name: "بازخوانی صف‌ها" });
    const skeleton = await screen.findByRole("status", { name: "در حال بارگذاری اطلاعات" });
    expect(skeleton.getAttribute("aria-busy")).toBe("true");
    finish(Response.json({ templates: [] }));
    expect(await screen.findByText("هنوز قالبی برای شما آماده نیست")).toBeTruthy();
    expect(skeleton.isConnected).toBe(false);
    expect(screen.queryByRole("button", { name: "پیش‌نمایش و اجرا" })).toBeNull();
  });

  it("keeps the Growth overview visible when the catalog is denied", async () => {
    showHome("growth", Response.json({}, { status: 403 }));
    expect(await screen.findByText("قالب‌های آماده بارگذاری نشد.")).toBeTruthy();
    expect(screen.getByText("امتیاز در گردش")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "نمایش همه" })).toBeNull();
  });

  const card = {
    key: "welcome",
    localized: { titleFa: "خوشامدگویی", outcomeFa: "فروش", summaryFa: "پیگیری مشتری" },
    stepsFa: [], setupMinutes: null, activeInstances: 0,
    quickInputSchema: { fields: [{ key: "message", type: "text", labelFa: "پیام پیگیری", required: false }] },
    eligibility: { state: "available", launchable: true },
  };

  it("ignores a late preflight after newer input and resets the drawer on template change", async () => {
    let resolveOld!: (response: Response) => void;
    const old = new Promise<Response>((resolve) => { resolveOld = resolve; });
    const second = { ...card, key: "other", localized: { ...card.localized, titleFa: "قالب دوم" } };
    const request = showHome("crm", Response.json({ templates: [card, second] }), (body) => {
      if (body.key === card.key && !Object.keys(body.inputs as object).length) return old;
      return Response.json({ error: "invalid_inputs" }, { status: 400 });
    });
    const buttons = await screen.findAllByRole("button", { name: "پیش‌نمایش و اجرا" });
    fireEvent.click(buttons[0]);
    const input = await screen.findByRole("textbox", { name: /پیام پیگیری/ });
    fireEvent.change(input, { target: { value: "پیام اول" } });
    fireEvent.blur(input);
    expect(await screen.findByText("پیش‌بررسی در دسترس نیست.")).toBeTruthy();
    const signal = request.mock.calls.find(([url]) => url === "/api/playbooks")?.[1]?.signal;
    expect(signal?.aborted).toBe(true);
    // The test transport deliberately resolves even after cancellation.
    await act(async () => { resolveOld(Response.json({ error: "not_found" }, { status: 404 })); });
    expect(screen.queryByText("این قالب برای شما در دسترس نیست.")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(buttons[1]);
    const reopened = await screen.findByRole<HTMLInputElement>("textbox", { name: /پیام پیگیری/ });
    expect(reopened.value).toBe("");
  });

  it.each(["crm", "growth"] as const)("opens a %s card with one preflight and preserves typed input", async (app) => {
    const preflights: Record<string, unknown>[] = [];
    showHome(app, Response.json({ templates: [card] }), (body) => {
      preflights.push(body);
      return Response.json({
        preflight: {
          checks: [],
          audience: { totalMatched: 1, reachable: 1, excluded: 0, exclusionReasonsFa: [] },
          cost: { estimatedRial: null, actualRial: null, liabilityRial: null, currencyDisplay: "rial" },
          overlappingWorkflows: 0,
          requiresApproval: false,
          canPause: false,
          canCancel: false,
          kpiSummaryFa: [],
          blocked: false,
          blockedReasonsFa: [],
        },
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "پیش‌نمایش و اجرا" }));
    const input = await screen.findByRole("textbox", { name: /پیام پیگیری/ });
    expect(await screen.findByText("پیش‌نیازهای اجرا کامل است.")).toBeTruthy();
    expect(preflights).toEqual([{ op: "preflight", key: "welcome", inputs: {}, hasOnline: true }]);
    fireEvent.change(input, { target: { value: "سلام" } });
    expect((input as HTMLInputElement).value).toBe("سلام");
    expect(preflights).toHaveLength(1);
    expect(screen.getByText("پیش‌نیازهای اجرا کامل است.")).toBeTruthy();
  });

  it.each(["crm", "growth"] as const)("traps focus, keeps input focus on rerender, and restores focus on close for %s", async (app) => {
    const card = {
      key: "welcome",
      localized: { titleFa: "خوشامدگویی", outcomeFa: "فروش", summaryFa: "پیگیری مشتری" },
      stepsFa: [], setupMinutes: null, activeInstances: 0,
      quickInputSchema: { fields: [{ key: "message", type: "text", labelFa: "پیام پیگیری", required: false }] },
      eligibility: { state: "available", launchable: true },
    };
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `/api/${app}/overview`) return Response.json({ overview: app === "crm" ? crm : growth });
      if (url === "/api/crm/queues") return Response.json({ queues: [] });
      if (url === `/api/playbooks?app=${app}`) return Response.json({ templates: [card] });
      if (url === "/api/playbooks" && init?.method === "POST") {
        return Response.json({
          preflight: {
            checks: [],
            audience: { totalMatched: 1, reachable: 1, excluded: 0, exclusionReasonsFa: [] },
            cost: { estimatedRial: null, actualRial: null, liabilityRial: null, currencyDisplay: "rial" },
            overlappingWorkflows: 0,
            requiresApproval: false,
            canPause: false,
            canCancel: false,
            kpiSummaryFa: [],
            blocked: false,
            blockedReasonsFa: [],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", request);
    const element = app === "crm"
      ? <CrmOverviewSection onGoToSection={vi.fn()} />
      : <GrowthOverviewSection onGoToSection={vi.fn()} canOpenSection={() => false} />;
    const { rerender } = render(element);

    const trigger = await screen.findByRole("button", { name: "پیش‌نمایش و اجرا" });
    expect(screen.getByRole("heading", { level: 2, name: "قالب‌های آماده" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "قالب‌های آماده" }).contains(trigger)).toBe(true);

    // The shared V18 slide-over is mounted but inert/aria-hidden while closed —
    // a closed drawer must say so, not merely be absent by accident.
    const overlay = document.querySelector(".v18-slideover-overlay");
    expect(overlay?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();

    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    const close = within(dialog).getAllByRole("button", { name: "بستن" })[0];
    expect(document.activeElement).toBe(close);
    const focusables = dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    const last = focusables[focusables.length - 1];

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    const input = screen.getByRole("textbox", { name: /پیام پیگیری/ });
    expect(await screen.findByText("پیش‌نیازهای اجرا کامل است.")).toBeTruthy();
    input.focus();
    rerender(element);
    expect(document.activeElement).toBe(input);
    expect(request.mock.calls.filter(([url]) => url === "/api/playbooks")).toHaveLength(1);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".v18-slideover-overlay")?.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(trigger);
  });
});
