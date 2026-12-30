// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAdaptiveBottomNavHrefs } from "@/lib/bottom-nav";
import { NO_BROWSER_FEATURES } from "@/lib/native/capability";
import type { NativeEventName, NativeEventPayloads } from "@/lib/native/bridge-contract";
import { type NativeRuntimeSnapshot } from "@/lib/native/native-runtime";
import {
  NativeValueProvider,
  buildNativeContextValue,
  type NativeOnEvent,
  type NativeRequest,
} from "@/components/native/native-provider";
import { AppSheet } from "./app-sheet";
import { PostCallActivitySheet } from "./post-call-activity-sheet";
import { setQueueOwner } from "@/lib/native/queue-owner";
import { QuickCreateSheet, resolveAuthorizedQuickActions } from "./quick-create-sheet";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: pushMock,
    back: vi.fn(),
    refresh: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  setQueueOwner();
  pushMock.mockReset();
  vi.unstubAllGlobals();
});

const CONNECTED_TWA_SNAPSHOT: NativeRuntimeSnapshot = {
  kind: "android-twa",
  connection: "connected",
  androidPackage: "com.bizamiz.app",
  environment: "production",
  app: {
    appVersionName: "0.2.0",
    appVersionCode: 10,
    environment: "production",
    bridgeVersion: 3,
    capabilities: [
      "barcode.scan",
      "biometric",
      "notifications",
      "share",
      "media.capture",
      "crm.caller-id",
      "printer",
      "background.sync",
    ],
  },
};

describe("resolveAdaptiveBottomNavHrefs", () => {
  it("prioritizes enabled modules up to 4 primary slots and puts remaining authorized modules into moreHrefs", () => {
    const availableHrefs = [
      "/dashboard",
      "/accounting/pos",
      "/accounting/orders",
      "/crm/customers",
      "/inventory/items",
      "/accounting/reports",
      "/settings",
    ];
    const resolved = resolveAdaptiveBottomNavHrefs(null, availableHrefs, false);
    expect(resolved.primaryHrefs).toEqual([
      "/dashboard",
      "/accounting/orders",
      "/accounting/reports",
      "/accounting/pos",
    ]);
    expect(resolved.moreHrefs).toEqual([
      "/crm/customers",
      "/inventory/items",
      "/settings",
    ]);
  });

  it("honors user-stored shortcuts and never exposes unauthorized hrefs", () => {
    const availableHrefs = ["/dashboard", "/accounting/orders", "/settings"];
    const resolved = resolveAdaptiveBottomNavHrefs(
      ["/dashboard", "/crm/customers", "/settings"],
      availableHrefs,
      false,
    );
    expect(resolved.primaryHrefs).toEqual(["/dashboard", "/settings"]);
    expect(resolved.moreHrefs).toEqual(["/accounting/orders"]);
  });
});

describe("resolveAuthorizedQuickActions", () => {
  it("includes only actions permitted by the user's allowedHrefs and enabled modules", () => {
    const fullHrefs = new Set([
      "/pos",
      "/crm/customers",
      "/accounting/receipts",
      "/accounting/expenses",
      "/accounting/products",
      "/crm/activities",
      "/workspace/tasks",
    ]);
    const allActions = resolveAuthorizedQuickActions({
      allowedHrefs: fullHrefs,
      crmEnabled: true,
      inventoryEnabled: true,
    });
    expect(allActions.map((a) => a.id)).toEqual([
      "new_order",
      "new_customer",
      "record_payment",
      "record_expense",
      "scan_barcode",
      "crm_activity",
      "new_task",
    ]);

    const cashierOnly = new Set(["/pos"]);
    const restricted = resolveAuthorizedQuickActions({
      allowedHrefs: cashierOnly,
      crmEnabled: false,
      inventoryEnabled: false,
    });
    expect(restricted.map((a) => a.id)).toEqual(["new_order"]);
  });
});

describe("QuickCreateSheet API contract", () => {
  it("submits new_customer to POST /api/parties with displayName, role, and roles", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ id: "p-1" }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onOpenChange = vi.fn();

    render(
      <QuickCreateSheet
        open={true}
        onOpenChange={onOpenChange}
        allowedHrefs={new Set(["/crm/customers", "/crm/activities", "/workspace/tasks"])}
      />,
    );

    fireEvent.click(screen.getByText("افزودن مشتری جدید"));
    fireEvent.change(screen.getByPlaceholderText("مثلاً علی رضایی"), {
      target: { value: "سارا احمدی" },
    });
    fireEvent.change(screen.getByPlaceholderText("09123456789"), {
      target: { value: "09123334455" },
    });
    fireEvent.click(screen.getByText("ثبت مشتری"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/parties");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      displayName: "سارا احمدی",
      role: "Customer",
      roles: ["Customer"],
      phone: "09123334455",
    });
  });

  it("submits crm_activity and new_task to POST /api/crm/activities with subject and body", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ id: "act-1" }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <QuickCreateSheet
        open={true}
        onOpenChange={vi.fn()}
        allowedHrefs={new Set(["/crm/activities", "/workspace/tasks"])}
      />,
    );

    fireEvent.click(screen.getByText("ثبت تماس یا پیگیری CRM"));
    fireEvent.change(screen.getByLabelText("موضوع"), {
      target: { value: "پیگیری پیش‌فاکتور" },
    });
    fireEvent.change(screen.getByLabelText("توضیحات (اختیاری)"), {
      target: { value: "ارسال نمونه قیمت در واتساپ" },
    });
    fireEvent.click(screen.getByText("ذخیره"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [actUrl, actInit] = fetchMock.mock.calls[0]!;
    expect(actUrl).toBe("/api/crm/activities");
    expect(JSON.parse(actInit?.body as string)).toEqual({
      kind: "call",
      subject: "پیگیری پیش‌فاکتور",
      body: "ارسال نمونه قیمت در واتساپ",
      completed: false,
    });

    rerender(
      <QuickCreateSheet
        open={true}
        onOpenChange={vi.fn()}
        allowedHrefs={new Set(["/crm/activities", "/workspace/tasks"])}
      />,
    );
    fireEvent.click(screen.getByText("ایجاد وظیفه یا یادآور"));
    fireEvent.change(screen.getByLabelText("موضوع"), {
      target: { value: "ارسال قرارداد نهایی" },
    });
    fireEvent.click(screen.getByText("ذخیره"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [taskUrl, taskInit] = fetchMock.mock.calls[1]!;
    expect(taskUrl).toBe("/api/crm/activities");
    expect(JSON.parse(taskInit?.body as string)).toEqual({
      kind: "task",
      subject: "ارسال قرارداد نهایی",
      body: "",
      completed: false,
    });
  });
});

describe("PostCallActivitySheet API contract", () => {
  it("opens on crm.callEnded and submits valid subject/body/customerId payload to POST /api/crm/activities", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async (input) => input === "/api/auth/me"
        ? Response.json({
          session: { employeeSessionId: "session-1", nativeDeviceId: "dev-1", nativeDeviceGeneration: 1 },
          user: { id: "user-1", businessId: "biz-1" },
        })
        : new Response(JSON.stringify({ id: "call-1" }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    let callEndedListener: ((payload: NativeEventPayloads["crm.callEnded"]) => void) | null = null;
    const onEvent: NativeOnEvent = (name: NativeEventName, listener: (payload: never) => void) => {
      if (name === "crm.callEnded") {
        callEndedListener = listener as unknown as (payload: NativeEventPayloads["crm.callEnded"]) => void;
      }
      return () => {};
    };
    const owner = { businessId: "biz-1", userId: "user-1", sessionId: "session-1", locationId: "loc-1",
      deviceId: "dev-1", generation: 1, installationId: "inst-1" };
    setQueueOwner(owner);
    const request = vi.fn(async () => ({})) as unknown as NativeRequest;
    const ctxValue = {
      ...buildNativeContextValue(CONNECTED_TWA_SNAPSHOT, NO_BROWSER_FEATURES, request),
      onEvent,
    };

    render(
      <NativeValueProvider value={ctxValue}>
        <PostCallActivitySheet />
      </NativeValueProvider>,
    );

    expect(callEndedListener).not.toBeNull();
    const call: NativeEventPayloads["crm.callEnded"] = {
      businessId: owner.businessId,
      phoneNormalized: "+989121112233",
      direction: "incoming",
      durationSeconds: 95,
      customerId: "11111111-2222-4333-8444-555555555555",
      customerName: "رضا محمدی",
      endedAt: "2026-10-15T12:00:00.000Z",
    };
    act(() => { callEndedListener!({ ...call, businessId: "another-business" }); });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json({
      session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation },
      user: { id: owner.userId, businessId: "another-business" },
    }));
    await act(async () => { callEndedListener!(call); });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    await act(async () => { callEndedListener!(call); });
    expect(screen.getByText("رضا محمدی")).toBeTruthy();
    act(() => {
      setQueueOwner({ ...owner, businessId: "another-business" });
      window.dispatchEvent(new Event("biza:queue-owner-changed"));
      callEndedListener!(call);
    });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url, init]) => url === "/api/auth/me" && !init?.body)).toBe(true);
    // A reply from the old cookie can arrive after logout. Even the same
    // membership signing in again must not inherit that event.
    let release!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
    await act(async () => {
      setQueueOwner(owner);
      callEndedListener!(call);
      setQueueOwner(null);
      window.dispatchEvent(new Event("biza:queue-owner-changed"));
      setQueueOwner({ ...owner, sessionId: "new-login" });
      release(Response.json({
        session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation },
        user: { id: owner.userId, businessId: owner.businessId },
      }));
    });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    fetchMock.mockClear();
    await act(async () => {
      setQueueOwner(owner);
      window.dispatchEvent(new Event("biza:queue-owner-changed"));
      callEndedListener!(call);
    });
    fireEvent.change(screen.getByLabelText("یادداشت تماس"), {
      target: { value: "هماهنگی ارسال سفارش فردا صبح" },
    });
    fireEvent.change(screen.getByLabelText("مسئول پیگیری (اختیاری)"), {
      target: { value: "واحد فروش" },
    });
    let resolveIdentity!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { resolveIdentity = resolve; }));
    act(() => { callEndedListener!({ ...call, customerName: "Second caller", phoneNormalized: "+989123456789", customerId: "22222222-2222-4333-8444-555555555555" }); });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    expect(screen.queryByDisplayValue("واحد فروش")).toBeNull();
    await act(async () => {
      resolveIdentity(Response.json({
        session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation },
        user: { id: owner.userId, businessId: owner.businessId },
      }));
    });
    expect(screen.queryByText("Second caller")).toBeNull();
    expect(screen.getByText("رضا محمدی")).toBeTruthy();
    fireEvent.click(screen.getByText("ثبت در فعالیت‌های CRM"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [url, init] = fetchMock.mock.calls[2]!;
    expect(url).toBe("/api/crm/activities");
    const parsed = JSON.parse(init?.body as string);
    expect(parsed).toEqual({
      androidCall: { businessId: "biz-1", userId: "user-1", sessionId: "session-1", deviceId: "dev-1", generation: 1 },
      kind: "call",
      subject: "تماس ورودی — رضا محمدی (پاسخ داده شد)",
      body: "نتیجه تماس: پاسخ داده شد\nشماره: +989121112233\nمدت مکالمه: 1 دقیقه و 35 ثانیه\nیادداشت: هماهنگی ارسال سفارش فردا صبح",
      customerId: "11111111-2222-4333-8444-555555555555",
      completed: true,
      assignedTo: "واحد فروش",
    });
  });

  it("rejects replacement sessions and prevents pending native calls from overwriting manual entry", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    let callEndedListener: ((payload: NativeEventPayloads["crm.callEnded"]) => void) | null = null;
    const onEvent: NativeOnEvent = (name: NativeEventName, listener: (payload: never) => void) => {
      if (name === "crm.callEnded") {
        callEndedListener = listener as unknown as (payload: NativeEventPayloads["crm.callEnded"]) => void;
      }
      return () => {};
    };
    const owner = { businessId: "biz-1", userId: "user-1", sessionId: "session-1", locationId: "loc-1",
      deviceId: "dev-1", generation: 1, installationId: "inst-1" };
    setQueueOwner(owner);
    const request = vi.fn(async () => ({})) as unknown as NativeRequest;
    const value = { ...buildNativeContextValue(CONNECTED_TWA_SNAPSHOT, NO_BROWSER_FEATURES, request), onEvent };
    const sheet = (manualCall?: NativeEventPayloads["crm.callEnded"]) => (
      <NativeValueProvider value={value}><PostCallActivitySheet manualCall={manualCall} /></NativeValueProvider>
    );
    const { rerender } = render(sheet());
    const call: NativeEventPayloads["crm.callEnded"] = {
      businessId: owner.businessId,
      phoneNormalized: "+989121112233",
      direction: "incoming",
      durationSeconds: 95,
      customerId: "11111111-2222-4333-8444-555555555555",
      customerName: "رضا محمدی",
      endedAt: "2026-10-15T12:00:00.000Z",
    };
    const user = { id: owner.userId, businessId: owner.businessId };

    fetchMock.mockResolvedValueOnce(Response.json({
      session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation },
      user,
    }));
    await act(async () => { callEndedListener!(call); });
    expect(screen.getByText("رضا محمدی")).toBeTruthy();

    const replacements = [
      // Another tab logs in again as the same member of the same business.
      { session: { employeeSessionId: "session-2", nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation }, user },
      // The device was revoked/reactivated and registered a newer generation.
      { session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation + 1 }, user },
      // Replacement cookie has no registered native device at all.
      { session: { employeeSessionId: owner.sessionId, nativeDeviceId: null, nativeDeviceGeneration: null }, user },
      // Older response without the live session fields must also fail closed.
      { user },
    ];
    for (const replacement of replacements) {
      fetchMock.mockResolvedValueOnce(Response.json(replacement));
      await act(async () => { callEndedListener!(call); });
      expect(screen.queryByText("رضا محمدی")).toBeNull();
    }
    expect(fetchMock).toHaveBeenCalledTimes(replacements.length + 1);
    expect(fetchMock.mock.calls.every(([url, init]) => url === "/api/auth/me" && init?.method === undefined && !init?.body)).toBe(true);

    const liveIdentity = () => Response.json({
      session: { employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation },
      user,
    });
    fetchMock.mockResolvedValueOnce(liveIdentity());
    await act(async () => { callEndedListener!(call); });
    fireEvent.change(screen.getByLabelText("یادداشت تماس"), { target: { value: "Original caller note" } });

    let resolveIdentity!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { resolveIdentity = resolve; }));
    const secondCall = { ...call, customerName: "Second caller", phoneNormalized: "+989123456789" };
    act(() => { callEndedListener!(secondCall); });
    expect(screen.queryByText("رضا محمدی")).toBeNull();
    rerender(sheet({ ...call, customerName: "Manual caller", phoneNormalized: "+989124567890" }));
    expect(screen.getByText("Manual caller")).toBeTruthy();
    expect((screen.getByLabelText("یادداشت تماس") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("یادداشت تماس"), { target: { value: "Manual caller note" } });

    await act(async () => { resolveIdentity(liveIdentity()); });
    act(() => { callEndedListener!(secondCall); });
    expect(screen.getByText("Manual caller")).toBeTruthy();
    expect(screen.queryByText("Second caller")).toBeNull();
    expect(screen.getByDisplayValue("Manual caller note")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(replacements.length + 3);
  });
});

describe("AppSheet", () => {
  it("renders title, children, and closes on close button click", () => {
    const onOpenChange = vi.fn();
    render(
      <AppSheet open={true} onOpenChange={onOpenChange} title="سایر بخش‌ها" description="توضیح شیت">
        <div>محتوای شیت</div>
      </AppSheet>,
    );
    expect(screen.getByText("سایر بخش‌ها")).toBeTruthy();
    expect(screen.getByText("محتوای شیت")).toBeTruthy();
    fireEvent.click(screen.getByText("بستن"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
