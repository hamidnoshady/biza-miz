import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/permissions";
import { SETTING_KEYS } from "@/lib/settings";

// Simulate Postgres RLS failing closed when a read executes outside an active
// `withTenant(...)` AsyncLocalStorage scope (the exact production failure mode
// when `getSession()` enterWith scope is lost across async ticks).
const activeTenantStore = new AsyncLocalStorage<{
  businessId: string;
  locationId?: string | null;
  userId?: string | null;
}>();

const withTenantSpy = vi.fn(
  <T,>(
    businessId: string,
    fn: () => Promise<T>,
    scope?: { locationId?: string | null; userId?: string | null },
  ) => activeTenantStore.run({ businessId, locationId: scope?.locationId, userId: scope?.userId }, fn),
);

const getSessionMock = vi.fn();
const requireModuleForPageMock = vi.fn();
const memberAccessForMock = vi.fn();
const getBusinessIndustryMock = vi.fn();
const getBusinessVatPercentMock = vi.fn();
const readPosUiSettingsMock = vi.fn();
const getSettingMock = vi.fn();
const posV19Spy = vi.fn((props: Record<string, unknown>) => props);

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

vi.mock("@/lib/auth", () => ({
  getSession: () => getSessionMock(),
}));

vi.mock("@/lib/db", () => ({
  withTenant: <T,>(
    businessId: string,
    fn: () => Promise<T>,
    scope?: { locationId?: string | null; userId?: string | null },
  ) => withTenantSpy(businessId, fn, scope),
}));

vi.mock("@/lib/industry-guard", () => ({
  requireModuleForPage: (...args: unknown[]) => requireModuleForPageMock(...args),
  getBusinessIndustry: (...args: unknown[]) => getBusinessIndustryMock(...args),
}));

vi.mock("@/lib/member-access", () => ({
  memberAccessFor: (...args: unknown[]) => memberAccessForMock(...args),
}));

vi.mock("@/lib/vat-policy-service", () => ({
  getBusinessVatPercent: (...args: unknown[]) => getBusinessVatPercentMock(...args),
}));

vi.mock("@/lib/pos-ui-settings", () => ({
  readPosUiSettings: (...args: unknown[]) => readPosUiSettingsMock(...args),
}));

vi.mock("@/lib/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/settings")>();
  return {
    ...actual,
    getSetting: (...args: unknown[]) => getSettingMock(...args),
  };
});

vi.mock("./pos-v19", () => ({
  PosV19: (props: Record<string, unknown>) => posV19Spy(props),
}));

import PosPage from "./page";

const SAVED_PRESETS = [
  { id: "preset-percent-0", kind: "percent", value: 0 },
  { id: "preset-percent-5", kind: "percent", value: 5 },
  { id: "preset-percent-7", kind: "percent", value: 7 },
  { id: "preset-percent-10", kind: "percent", value: 10 },
];

const SAVED_UI_SETTINGS = {
  defaultMode: "quick",
  requireTable: true,
  requireCustomer: false,
  autoShowReceipt: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  getSessionMock.mockResolvedValue({
    businessId: "biz-1",
    locationId: "loc-1",
    sub: "user-1",
  });
  requireModuleForPageMock.mockResolvedValue(undefined);
  memberAccessForMock.mockResolvedValue({
    permissions: new Set([PERMISSIONS.ordersCreate, PERMISSIONS.paymentsTake, PERMISSIONS.ordersDiscount]),
  });

  // Fail closed (empty/default) whenever called outside an active tenant scope for biz-1.
  getBusinessIndustryMock.mockImplementation(async (businessId: string) => {
    return activeTenantStore.getStore()?.businessId === businessId ? "accessories" : null;
  });
  getBusinessVatPercentMock.mockImplementation(async (businessId: string) => {
    return activeTenantStore.getStore()?.businessId === businessId ? 10 : 0;
  });
  readPosUiSettingsMock.mockImplementation(async (businessId: string) => {
    return activeTenantStore.getStore()?.businessId === businessId
      ? SAVED_UI_SETTINGS
      : { defaultMode: "normal", requireTable: false, requireCustomer: false, autoShowReceipt: false };
  });
  getSettingMock.mockImplementation(async (businessId: string, key: string) => {
    if (key !== SETTING_KEYS.posDiscountPresets) return null;
    return activeTenantStore.getStore()?.businessId === businessId ? SAVED_PRESETS : null;
  });
});

describe("PosPage RLS tenant scope", () => {
  it("runs industry, VAT, POS UI settings, and discount preset reads inside withTenant so saved presets reach PosV19", async () => {
    const element = await PosPage({ searchParams: Promise.resolve({}) });

    expect(withTenantSpy).toHaveBeenCalledWith(
      "biz-1",
      expect.any(Function),
      { locationId: "loc-1", userId: "user-1" },
    );
    expect(element.props).toMatchObject({
      industry: "accessories",
      defaultVatPercent: 10,
      uiSettings: SAVED_UI_SETTINGS,
      discountPresets: SAVED_PRESETS,
    });
  });
});
