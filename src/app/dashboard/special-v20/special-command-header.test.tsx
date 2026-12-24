// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH_CHANGED_EVENT } from "../branch-switcher";
import { SpecialCommandHeader } from "./special-primitives";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), invalidate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("../resource-identity", () => ({ invalidateResourceIdentity: mocks.invalidate }));

const first = { id: "a", name: "شعبهٔ مرکزی" };
const second = { id: "b", name: "شعبهٔ غرب" };
const label = "انتخاب شعبهٔ جاری";

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount({ response, canSwitch = true, failRefresh = false }: {
  response: () => Promise<Response>;
  canSwitch?: boolean;
  failRefresh?: boolean;
}) {
  let active = first;
  let reads = 0;
  const fetcher = vi.fn(async (path: string) => {
    if (path === "/api/auth/switch-location") {
      const res = await response();
      if (res.ok) active = second;
      return res;
    }
    if (path === "/api/locations/active") {
      reads += 1;
      if (reads > 1 && failRefresh) return new Response(null, { status: 503 });
      return Response.json({ active, locations: [first, second], canSwitch });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  const onBranchChange = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  render(<SpecialCommandHeader title="سفارش‌ها" onBranchChange={onBranchChange} />);
  return { fetcher, onBranchChange };
}

describe("SpecialCommandHeader branch switching", () => {
  it("uses the canonical POST, shows the confirmed branch, and refreshes data exactly once", async () => {
    const changed = vi.fn();
    window.addEventListener(BRANCH_CHANGED_EVENT, changed);
    try {
      const { fetcher, onBranchChange } = mount({ response: async () => Response.json({ ok: true, locationId: second.id }) });
      const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: label });
      expect(select.value).toBe(first.id);
      fireEvent.change(select, { target: { value: second.id } });
      await waitFor(() => expect(select.value).toBe(second.id));
      expect(fetcher).toHaveBeenCalledWith("/api/auth/switch-location", expect.objectContaining({
        method: "POST", body: JSON.stringify({ locationId: second.id }),
      }));
      expect(fetcher.mock.calls.filter(([path]) => path === "/api/locations/active")).toHaveLength(2);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(onBranchChange).toHaveBeenCalledTimes(1);
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(mocks.invalidate).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      window.removeEventListener(BRANCH_CHANGED_EVENT, changed);
    }
  });

  it("retains the confirmed branch if the follow-up read fails", async () => {
    const { onBranchChange } = mount({ response: async () => Response.json({ ok: true }), failRefresh: true });
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: label });
    fireEvent.change(select, { target: { value: second.id } });
    await waitFor(() => expect(select.value).toBe(second.id));
    expect(onBranchChange).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, "forbidden", /مجاز نیست/],
    [409, "shift_open_at_branch", /شیفت.*باز است/],
    [409, "site_branch_mismatch", /دستگاه به یک شعبه/],
    [409, "site_branch_unresolved", /شعبهٔ اتصال.*مشخص نیست/],
    [0, "offline", /ارتباط با سرور/],
  ])("keeps the old branch and announces %s %s without refreshing", async (status, error, copy) => {
    const { onBranchChange } = mount({ response: async () => {
      if (!status) throw new TypeError("Network unavailable");
      return Response.json({ error }, { status });
    } });
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: label });
    fireEvent.change(select, { target: { value: second.id } });
    expect((await screen.findByRole("alert")).textContent).toMatch(copy);
    expect(select.value).toBe(first.id);
    expect(select.disabled).toBe(false);
    expect(onBranchChange).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it("keeps the select disabled for a member who cannot switch", async () => {
    const { fetcher } = mount({ response: async () => Response.json({ ok: true }), canSwitch: false });
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: label });
    expect(select.disabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
