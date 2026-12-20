// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SpecialistAttributes } from "./specialist-attributes";
import { __resetResourceIdentityForTests, invalidateResourceIdentity } from "../resource-identity";

const apiMock = vi.fn();
vi.mock("../ui", async (original) => ({ ...await original<typeof import("../ui")>(), api: (...args: unknown[]) => apiMock(...args) }));

const model = {
  id: "m1",
  name: "ساعت آبی",
  sku: "W-1",
  isActive: true,
  attributes: {
    referenceNo: "R77",
    movement: "quartz",
    caseMaterial: "استیل",
    caseDiameterMm: 40.5,
    caseDimensionsMm: [40.5, 12.2],
    waterResistanceM: 0,
    dialColor: "سرمه‌ای",
    braceletMaterial: "چرم",
    braceletColor: "آبی",
    claspType: "پروانه‌ای",
    caseColor: "طلایی",
    caseShape: "گرد",
    gender: "men",
  },
};
const inactiveModel = {
  id: "m2",
  name: "ساعت کلاسیک",
  sku: "W-2",
  isActive: false,
  attributes: null,
};
const jewelry = {
  id: "j1",
  name: "انگشتر",
  sku: "J-1",
  isActive: true,
  purity: "18",
  netWeight: "3.2",
  grossWeight: "3.5",
  status: "in_stock",
  unitCostPerGram: null,
  stoneCost: 0,
  consignorId: null,
  consignorName: null,
};
const car = {
  serialId: "v1",
  displayName: "پژو",
  stockNumber: "C-1",
  locationId: "b1",
  condition: "used",
  state: "in_stock",
  mileageKm: 0,
};
const list = {
  vehicles: [car],
  total: 1,
  activeLocationId: "b1",
  locations: [{ id: "b1", name: "مرکزی" }],
};
const vehicle = {
  ...car,
  condition: "used",
  vehicleYearCalendar: "jalali",
  modelYear: 1402,
  productionYear: null,
  bodyType: "sedan",
  transmission: "manual",
  fuelType: "petrol",
  mileageKm: 0,
};

beforeEach(() => {
  __resetResourceIdentityForTests();
  apiMock.mockReset();
  apiMock.mockImplementation(async (url: string) => ({
    ok: true,
    aborted: false,
    status: 200,
    data:
      url === "/api/watch/items"
        ? { items: [model, inactiveModel] }
        : url === "/api/jewelry/items"
          ? { items: [jewelry] }
          : url.startsWith("/api/jewelry/items/")
            ? { item: { id: "j1" }, stones: [{ id: "s1", stoneType: "الماس", carat: "0.25" }] }
            : url.includes("?")
              ? list
              : { vehicle },
  }));
});
afterEach(cleanup);

describe("specialist product attributes (V20 swatch-ledger + left-edge drawer)", () => {
  it("renders V20 toolbar, numbered watch specimen cards with status filter, and opens full specs in CatalogueDrawer without writing", async () => {
    render(<SpecialistAttributes industry="watch" />);
    expect(await screen.findByText("دفتر مشخصات شعبه")).toBeTruthy();
    expect(screen.getByText("۲ مدل")).toBeTruthy();
    expect(screen.getByTestId("specialist-readonly-badge").textContent).toContain("فقط‌خواندنی از سامانهٔ تخصصی");

    // Numbered specimen cards + chip cap (+N overflow when > 6)
    const cards = screen.getByTestId("specialist-cards");
    expect(within(cards).getByText("۱")).toBeTruthy();
    expect(within(cards).getByText("۲")).toBeTruthy();
    expect(within(cards).getByText("+۲")).toBeTruthy();

    // Status filter segment ("همه ۲" / "فعال ۱" / "غیرفعال ۱")
    const statusGroup = screen.getByRole("group", { name: "فیلتر وضعیت" });
    const activeBtn = within(statusGroup).getByRole("button", { name: /^فعال/ });
    const inactiveBtn = within(statusGroup).getByRole("button", { name: /^غیرفعال/ });
    expect(activeBtn.textContent).toContain("۱");
    expect(inactiveBtn.textContent).toContain("۱");

    fireEvent.click(inactiveBtn);
    expect(screen.getByText("ساعت کلاسیک")).toBeTruthy();
    expect(screen.queryByText("ساعت آبی")).toBeNull();
    expect(screen.getByText("۱ مدل")).toBeTruthy();

    fireEvent.click(activeBtn);
    expect(screen.getByText("ساعت آبی")).toBeTruthy();
    expect(screen.queryByText("ساعت کلاسیک")).toBeNull();

    // Open left-edge RTL CatalogueDrawer and inspect fractional dimensions + zero
    fireEvent.click(screen.getByRole("button", { name: "مشخصات ساعت آبی W-1" }));
    const drawer = await screen.findByRole("dialog", { name: "ساعت آبی" });
    expect(drawer.classList.contains("v18-slideover")).toBe(true);
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(within(drawer).getByText("۴۰٫۵ × ۱۲٫۲ میلی‌متر")).toBeTruthy();
    expect(within(drawer).getByText("۰ متر")).toBeTruthy();
    expect(within(drawer).getByText("پروانه‌ای")).toBeTruthy();

    // Escape closes the drawer
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "ساعت آبی" })).toBeNull());

    // Reference search keeps matching model visible
    fireEvent.change(screen.getByRole("searchbox", { name: "جستجوی مشخصات محصول" }), { target: { value: "R77" } });
    expect(screen.getByText("ساعت آبی")).toBeTruthy();
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /ذخیره|ثبت/ })).toBeNull();
  });

  it("renders jewelry specimen cards and loads stones inside CatalogueDrawer with retry support", async () => {
    render(<SpecialistAttributes industry="jewelry" />);
    expect(await screen.findByText("دفتر مشخصات شعبه")).toBeTruthy();
    expect(screen.getByText("۱ قطعه")).toBeTruthy();
    expect(screen.getByText("عیار: ۱۸ عیار")).toBeTruthy();
    expect(screen.getByText("وزن خالص: ۳٫۲ گرم")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "مشخصات انگشتر J-1" }));
    const drawer = await screen.findByRole("dialog", { name: "انگشتر" });
    expect(drawer.classList.contains("v18-slideover")).toBe(true);
    expect(await within(drawer).findByText("الماس")).toBeTruthy();
    expect(within(drawer).getByText("۰٫۲۵ قیراط")).toBeTruthy();
    expect(within(drawer).getByText("۳٫۲ گرم")).toBeTruthy();
    expect(apiMock.mock.calls.map(([url]) => url)).toEqual(["/api/jewelry/items", "/api/jewelry/items/j1"]);
  });

  it("loads automotive detail from the selected branch inside CatalogueDrawer and displays its native technical fields", async () => {
    render(<SpecialistAttributes industry="automotive" />);
    expect(await screen.findByText("شعبهٔ فعال: مرکزی")).toBeTruthy();
    expect(screen.getByText("۱ خودرو")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "مشخصات پژو C-1" }));
    const drawer = await screen.findByRole("dialog", { name: "پژو" });
    expect(drawer.classList.contains("v18-slideover")).toBe(true);
    expect(await within(drawer).findByText("دنده‌ای")).toBeTruthy();
    expect(within(drawer).getByText("۱۴۰۲")).toBeTruthy();
    expect(within(drawer).getByText("۰ کیلومتر")).toBeTruthy();
    expect(apiMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/automotive/vehicles?limit=20&offset=0&q=",
      "/api/automotive/vehicles/v1",
    ]);
  });

  it("refuses automotive detail from a different branch inside the drawer", async () => {
    apiMock.mockImplementation(async (url: string) => ({
      ok: true,
      aborted: false,
      status: 200,
      data: url.includes("?") ? list : { vehicle: { ...vehicle, locationId: "b2" } },
    }));
    render(<SpecialistAttributes industry="automotive" />);
    fireEvent.click(await screen.findByRole("button", { name: "مشخصات پژو C-1" }));
    const drawer = await screen.findByRole("dialog", { name: "پژو" });
    expect(await within(drawer).findByRole("alert")).toBeTruthy();
    expect(within(drawer).queryByText("دنده‌ای")).toBeNull();
  });

  it("reports failed requests rather than showing false empty data and offers retry", async () => {
    apiMock.mockResolvedValueOnce({ ok: false, aborted: false, status: 503, data: {} });
    render(<SpecialistAttributes industry="jewelry" />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("فهرست مشخصات دریافت نشد.");
    fireEvent.click(within(alert).getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("انگشتر")).toBeTruthy();
  });

  it("explains missing active branch for automotive 409 no_location cleanly", async () => {
    apiMock.mockResolvedValueOnce({ ok: false, aborted: false, status: 409, data: { error: "no_location" } });
    render(<SpecialistAttributes industry="automotive" />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("شعبهٔ فعالی برای این کسب‌وکار انتخاب نشده است.");
  });

  it("reloads active branch items and closes the open drawer on in-place branch switch", async () => {
    const branch2Item = { ...jewelry, id: "j2", name: "گردنبند شعبه دو", sku: "J-2" };
    let callCount = 0;
    apiMock.mockImplementation(async (url: string) => {
      if (url === "/api/jewelry/items") {
        callCount += 1;
        return { ok: true, aborted: false, status: 200, data: { items: callCount === 1 ? [jewelry] : [branch2Item] } };
      }
      return { ok: true, aborted: false, status: 200, data: { item: { id: "j1" }, stones: [] } };
    });

    render(<SpecialistAttributes industry="jewelry" />);
    fireEvent.click(await screen.findByRole("button", { name: "مشخصات انگشتر J-1" }));
    expect(await screen.findByRole("dialog", { name: "انگشتر" })).toBeTruthy();

    act(() => {
      invalidateResourceIdentity();
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("گردنبند شعبه دو")).toBeTruthy();
    expect(screen.queryByText("انگشتر")).toBeNull();
  });

  it("does not present Gregorian years as Shamsi or invent an exact conversion", async () => {
    apiMock.mockImplementation(async (url: string) => ({
      ok: true,
      aborted: false,
      status: 200,
      data: url.includes("?") ? list : { vehicle: { ...vehicle, vehicleYearCalendar: "gregorian", modelYear: 2024 } },
    }));
    render(<SpecialistAttributes industry="automotive" />);
    fireEvent.click(await screen.findByRole("button", { name: "مشخصات پژو C-1" }));
    const drawer = await screen.findByRole("dialog", { name: "پژو" });
    expect(await within(drawer).findByText("سال شمسی ثبت نشده")).toBeTruthy();
    expect(document.body.textContent).not.toContain("۲۰۲۴");
  });
});
