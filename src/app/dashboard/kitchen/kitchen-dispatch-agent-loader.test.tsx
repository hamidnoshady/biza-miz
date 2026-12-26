// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KitchenDispatchAgentLoader } from "./kitchen-dispatch-agent-loader";

const worker = () => ({
  KitchenDispatchAgent: ({ enabled }: { enabled: boolean }) => (
    <div data-testid="dispatch-agent" data-enabled={String(enabled)} />
  ),
});

function observeWarning() {
  // A mocked import can still be resolving when dynamicImportSettled returns.
  let signalWarning!: () => void;
  const warned = new Promise<void>((resolve) => {
    signalWarning = resolve;
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => signalWarning());
  return { warn, warned };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock("./kitchen-dispatch-agent");
});

describe("KitchenDispatchAgentLoader", () => {
  it("keeps the worker unmounted for members without printer authority", () => {
    const load = vi.fn(worker);
    vi.doMock("./kitchen-dispatch-agent", load);
    render(<KitchenDispatchAgentLoader enabled={false} />);
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByTestId("dispatch-agent")).toBeNull();
  });

  it("loads the printer worker only for an authorized station", async () => {
    vi.doMock("./kitchen-dispatch-agent", worker);
    render(<KitchenDispatchAgentLoader enabled />);
    await waitFor(() => expect(screen.getByTestId("dispatch-agent").getAttribute("data-enabled")).toBe("true"));
  });

  it("keeps the page mounted after a chunk failure and retries without navigation", async () => {
    vi.useFakeTimers();
    const { warn, warned } = observeWarning();
    vi.doMock("./kitchen-dispatch-agent", () => { throw new Error("Loading chunk 42561 failed"); });
    render(<><main>Directory</main><KitchenDispatchAgentLoader enabled /></>);
    await warned;
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Kitchen dispatch"), expect.any(Error));
    const page = screen.getByRole("main");
    expect(screen.queryByTestId("dispatch-agent")).toBeNull();

    vi.doMock("./kitchen-dispatch-agent", worker);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    // Keep the retry deadline on the fake clock; only the render wait uses real time.
    vi.useRealTimers();
    await waitFor(() => expect(screen.getAllByTestId("dispatch-agent")).toHaveLength(1), { timeout: 5_000 });
    expect(screen.getByRole("main")).toBe(page);
  });

  it("cancels a pending retry when permission is revoked", async () => {
    vi.useFakeTimers();
    const { warn, warned } = observeWarning();
    vi.doMock("./kitchen-dispatch-agent", () => { throw new Error("ChunkLoadError"); });
    const { rerender } = render(<KitchenDispatchAgentLoader enabled />);
    await warned;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    rerender(<KitchenDispatchAgentLoader enabled={false} />);
    expect(vi.getTimerCount()).toBe(0);
    const load = vi.fn(worker);
    vi.doMock("./kitchen-dispatch-agent", load);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.dynamicImportSettled();
    });
    expect(load).not.toHaveBeenCalled();
  });
});
