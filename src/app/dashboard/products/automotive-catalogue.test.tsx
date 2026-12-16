// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { __resetResourceIdentityForTests, invalidateResourceIdentity } from "../resource-identity";

const apiMock = vi.fn();
vi.mock("../ui", async (original) => ({
  ...(await original<typeof import("../ui")>()),
  api: (...args: unknown[]) => apiMock(...args),
}));

import { AutomotiveCatalogue } from "./automotive-catalogue";

const VEHICLE = {
  serialId: "car-1",
  stockNumber: "ST-101",
  displayName: "پژو ۲۰۶ تیپ ۵",
  make: "پژو",
  model: "۲۰۶",
  trim: "تیپ ۵",
  modelYear: 2023,
  condition: "used" as const,
  mileageKm: 45_000,
  state: "in_stock" as const,
  locationId: "loc-1",
  locationName: "شعبه مرکزی",
  purchaseCostRial: 800_000_000,
  effectiveCostRial: 820_000_000,
  askingPriceRial: 1_000_000_000,
  minimumPriceRial: 900_000_000,
  potentialMarginRial: 180_000_000,
  acquiredOn: "2026-01-01",
  daysInStock: 12,
  vin: "VIN-12345",
  chassisNumber: "CH-7788",
  plateNumber: "۱۲ب۳۴۵",
  reservedForName: null,
  reservedForCustomerId: null,
  reservedDepositRial: 0,
  reservedUntil: null,
  soldOn: null,
  soldPriceRial: null,
};

function listResponse(canSeeCost: boolean, vehicles = [VEHICLE]) {
  return {
    ok: true,
    data: {
      total: vehicles.length,
      vehicles: canSeeCost
        ? vehicles
        : vehicles.map((vehicle) => ({
            ...vehicle,
            purchaseCostRial: undefined,
            effectiveCostRial: undefined,
            potentialMarginRial: undefined,
            minimumPriceRial: undefined,
          })),
      canSeeCost,
      locations: [{ id: "loc-1", name: "شعبه مرکزی" }],
      activeLocationId: "loc-1",
    },
  };
}

function renderCatalogue(canSeeCost = false) {
  return render(
    <MoneyProvider unit="rial">
      <AutomotiveCatalogue canCreate canSeeCost={canSeeCost} locationName="شعبه مرکزی" />
    </MoneyProvider>,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  __resetResourceIdentityForTests();
});

afterEach(() => {
  cleanup();
  __resetResourceIdentityForTests();
});

describe("AutomotiveCatalogue — showroom identifiers, cost grants and navigation", () => {
  it("shows each vehicle with its identifiers and links to the full showroom", async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/automotive/vehicles?")) return listResponse(false);
      return { ok: true, data: { vehicle: VEHICLE, canSeeCost: false } };
    });
    renderCatalogue(false);
    expect(await screen.findByText("پژو ۲۰۶ تیپ ۵")).toBeTruthy();
    expect(screen.getAllByText("ST-101").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/VIN-12345/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "مدیریت جامع نمایشگاه" }).getAttribute("href")).toBe(
      "/accounting/automotive",
    );
    expect(screen.getByRole("link", { name: "افزودن خودرو" }).getAttribute("href")).toBe(
      "/accounting/products/new",
    );
  });

  it("renders the drawer identifiers but hides cost and margin without vehicles.cost_view", async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/automotive/vehicles?")) return listResponse(false);
      return { ok: true, data: { vehicle: VEHICLE, canSeeCost: false } };
    });
    renderCatalogue(false);
    await screen.findByText("پژو ۲۰۶ تیپ ۵");
    fireEvent.click(screen.getByRole("button", { name: "جزئیات" }));

    expect(await screen.findByRole("dialog", { name: "پژو ۲۰۶ تیپ ۵" })).toBeTruthy();
    expect(screen.getAllByText("VIN-12345").length).toBeGreaterThan(0);
    expect(screen.getAllByText("CH-7788").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: "وضعیت و قیمت" }));
    expect(screen.getByText(/اطلاعات هزینه و حاشیهٔ سود فقط/)).toBeTruthy();
    expect(screen.queryByText("بهای خرید")).toBeNull();
    expect(screen.queryByText("حاشیهٔ بالقوه")).toBeNull();
  });

  it("shows cost and margin in the status tab when the server grants it", async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/automotive/vehicles?")) return listResponse(true);
      return { ok: true, data: { vehicle: VEHICLE, canSeeCost: true } };
    });
    renderCatalogue(true);
    await screen.findByText("پژو ۲۰۶ تیپ ۵");
    fireEvent.click(screen.getByRole("button", { name: "جزئیات" }));
    await screen.findByRole("dialog", { name: "پژو ۲۰۶ تیپ ۵" });
    fireEvent.click(screen.getByRole("tab", { name: "وضعیت و قیمت" }));
    expect(screen.getByText("بهای خرید")).toBeTruthy();
    expect(screen.getByText("بهای تمام‌شده مؤثر")).toBeTruthy();
    expect(screen.getByText("حاشیهٔ بالقوه")).toBeTruthy();
  });

  it("clears the old branch's vehicle and drawer on a branch switch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let call = 0;
    apiMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/automotive/vehicles?")) {
        call += 1;
        if (call === 1) return listResponse(false);
        await gate;
        return listResponse(false, [{ ...VEHICLE, serialId: "car-2", stockNumber: "ST-202", displayName: "سامانهٔ جدید" }]);
      }
      return { ok: true, data: { vehicle: VEHICLE, canSeeCost: false } };
    });
    renderCatalogue(false);
    await screen.findByText("پژو ۲۰۶ تیپ ۵");
    fireEvent.click(screen.getByRole("button", { name: "جزئیات" }));
    expect(await screen.findByRole("dialog", { name: "پژو ۲۰۶ تیپ ۵" })).toBeTruthy();

    act(() => invalidateResourceIdentity());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "پژو ۲۰۶ تیپ ۵" })).toBeNull());
    expect(screen.queryByText("پژو ۲۰۶ تیپ ۵")).toBeNull();

    await act(async () => {
      release();
      await gate;
    });
    expect(await screen.findByText("سامانهٔ جدید")).toBeTruthy();
    expect(screen.queryByText("پژو ۲۰۶ تیپ ۵")).toBeNull();
  });
});
