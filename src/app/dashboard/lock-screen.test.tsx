// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildNativeContextValue, NativeValueProvider, type NativeRequest } from "@/components/native/native-provider";
import { NO_BROWSER_FEATURES } from "@/lib/native/capability";
import type { NativeRuntimeSnapshot } from "@/lib/native/native-runtime";
import { LockButton, LockProvider } from "./lock-screen";

const SNAPSHOT: NativeRuntimeSnapshot = {
  kind: "android-twa",
  connection: "connected",
  androidPackage: "com.bizamiz.app.dev",
  environment: "development",
  app: {
    appVersionName: "0.1.0",
    appVersionCode: 1,
    environment: "development",
    bridgeVersion: 3,
    capabilities: ["biometric"],
  },
};

function renderLocked(registration: unknown) {
  const request = vi.fn(async () => ({ authenticated: true, method: "biometric" })) as unknown as NativeRequest;
  const fetchMock = vi.fn(async () => Response.json(registration));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NativeValueProvider value={buildNativeContextValue(SNAPSHOT, NO_BROWSER_FEATURES, request)}>
      <LockProvider fullName="کاربر آزمون"><LockButton /></LockProvider>
    </NativeValueProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "قفل صفحه" }));
  fireEvent.click(screen.getByRole("button", { name: "بازگشایی با اثر انگشت یا چهره" }));
  return fetchMock;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("Android lock-screen device binding", () => {
  it.each([
    { currentDeviceId: null, devices: [{ id: "device-a", revokedAt: null }] },
    { currentDeviceId: "device-a", devices: [{ id: "device-b", revokedAt: null }] },
    { currentDeviceId: "device-a", devices: [{ id: "device-a", revokedAt: "2026-12-30T00:00:00Z" }] },
  ])("retains the lock when the server does not confirm the active installation", async (registration) => {
    const fetchMock = renderLocked(registration);
    await screen.findByText("نشست معتبر نیست. لطفاً پین را وارد کنید.");
    expect(screen.getByText("صفحه قفل است")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/native-devices/self", { method: "GET", cache: "no-store" });
  });

  it("unlocks when a successful prompt is paired with an active registered installation", async () => {
    renderLocked({ currentDeviceId: "device-a", devices: [{ id: "device-a", revokedAt: null }] });
    await waitFor(() => expect(screen.queryByText("صفحه قفل است")).toBeNull());
  });
});
