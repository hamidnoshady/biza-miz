// @vitest-environment jsdom
/**
 * #1573 — the post-login branch step behaves for every list shape: continue
 * with one branch, reuse a still-valid memory, ask when there is none, forget
 * a revoked branch, explain a blocked paired site, and surface the open-shift
 * refusal instead of navigating.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const fetchMock = vi.hoisted(() => vi.fn());
import { BranchChoice } from "./branch-choice";
import { branchPreferenceKey, readRememberedBranch } from "@/lib/branch-preference";

const MAIN = "11111111-1111-4111-8111-111111111111";
const NORTH = "22222222-2222-4222-8222-222222222222";
const REVOKED = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "business-1:user-1";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: new Headers(),
  };
}

const MAIN_BRANCH = { id: MAIN, name: "شعبه مرکزی", color: "slate" };
const NORTH_BRANCH = { id: NORTH, name: "شعبه شمال", color: "rose" };

function mockActive(payload: Record<string, unknown>) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/locations/active")) {
      return jsonResponse({
        active: MAIN_BRANCH,
        locations: [MAIN_BRANCH],
        canSwitch: false,
        businessLocationCount: 1,
        sitePinned: false,
        siteBranchError: null,
        ...payload,
      });
    }
    if (url.includes("/api/auth/switch-location")) {
      return jsonResponse({ ok: true, locationId: NORTH });
    }
    return jsonResponse({});
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  router.replace.mockReset();
  router.refresh.mockReset();
  router.push.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderChoice(next = "/dashboard") {
  return render(<BranchChoice account={ACCOUNT} next={next} />);
}

describe("BranchChoice", () => {
  it("continues straight through when there is one branch and remembers it", async () => {
    mockActive({});
    renderChoice("/accounting/inventory");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/accounting/inventory"));
    expect(router.refresh).toHaveBeenCalled();
    expect(readRememberedBranch(window.localStorage, ACCOUNT)).toBe(MAIN);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("reuses a remembered branch that is still accessible", async () => {
    window.localStorage.setItem(branchPreferenceKey(ACCOUNT), NORTH);
    mockActive({ locations: [MAIN_BRANCH, NORTH_BRANCH], canSwitch: true, businessLocationCount: 2 });
    renderChoice("/dashboard");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard"));
    const switchCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/auth/switch-location"),
    );
    expect(switchCall).toBeTruthy();
    expect(JSON.parse(String((switchCall![1] as RequestInit).body))).toEqual({
      locationId: NORTH,
    });
  });

  it("asks when there are several branches and no usable memory; a pick switches and remembers", async () => {
    mockActive({ locations: [MAIN_BRANCH, NORTH_BRANCH], canSwitch: true, businessLocationCount: 2 });
    renderChoice();
    expect(await screen.findByText("انتخاب شعبه")).toBeTruthy();
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(2);
    expect(radios[0].checked).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: /شعبه شمال/ }));
    // Selecting alone does not switch — the form waits for «ادامه».
    expect(router.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ادامه" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard"));
    expect(readRememberedBranch(window.localStorage, ACCOUNT)).toBe(NORTH);
  });

  it("continues with the current branch when it is selected without posting a switch", async () => {
    mockActive({ locations: [MAIN_BRANCH, NORTH_BRANCH], canSwitch: true, businessLocationCount: 2 });
    renderChoice();
    expect(await screen.findByText("انتخاب شعبه")).toBeTruthy();
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios[0].checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "ادامه" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard"));
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/api/auth/switch-location")),
    ).toBe(false);
    expect(readRememberedBranch(window.localStorage, ACCOUNT)).toBe(MAIN);
  });

  it("forgets a remembered branch that is no longer reachable and shows the picker", async () => {
    window.localStorage.setItem(branchPreferenceKey(ACCOUNT), REVOKED);
    mockActive({ locations: [MAIN_BRANCH, NORTH_BRANCH], canSwitch: true, businessLocationCount: 2 });
    renderChoice();
    expect(await screen.findByText("انتخاب شعبه")).toBeTruthy();
    expect(window.localStorage.getItem(branchPreferenceKey(ACCOUNT))).toBeNull();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/api/auth/switch-location")),
    ).toBe(false);
  });

  it("surfaces the open-shift refusal and stays on the picker", async () => {
    mockActive({ locations: [MAIN_BRANCH, NORTH_BRANCH], canSwitch: true, businessLocationCount: 2 });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/locations/active")) {
        return jsonResponse({
          active: MAIN_BRANCH,
          locations: [MAIN_BRANCH, NORTH_BRANCH],
          canSwitch: true,
          businessLocationCount: 2,
          sitePinned: false,
          siteBranchError: null,
        });
      }
      if (url.includes("/api/auth/switch-location")) {
        return jsonResponse({ error: "shift_open_at_branch" }, 409);
      }
      return jsonResponse({});
    });
    renderChoice();
    expect(await screen.findByText("انتخاب شعبه")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /شعبه شمال/ }));
    fireEvent.click(screen.getByRole("button", { name: "ادامه" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("شیفت شما در شعبهٔ فعلی باز است");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("explains a paired site whose branch is unavailable and offers no picker", async () => {
    mockActive({
      active: null,
      locations: [],
      canSwitch: false,
      businessLocationCount: 2,
      sitePinned: true,
      siteBranchError: "branch_not_local",
    });
    renderChoice();
    expect(await screen.findByText("شعبهٔ فعال در دسترس نیست")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("روی این نصب پیدا نشد");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
