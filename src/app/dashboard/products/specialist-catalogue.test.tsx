// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MoneyProvider } from "@/components/money/money-context";
import { __resetResourceIdentityForTests, invalidateResourceIdentity } from "../resource-identity";
import { SpecialistCatalogue } from "./specialist-catalogue";

const apiMock = vi.fn();
vi.mock("../ui", async (original) => ({ ...await original<typeof import("../ui")>(), api: (...args: unknown[]) => apiMock(...args) }));
const gold = { id: "gold-1", name: "انگشتر", sku: "JEW-1", isActive: true, purity: "18", netWeight: "3.2", grossWeight: "3.5", status: "in_stock", stoneCost: 0, consignorName: "امانت‌گذار" };
const models = [{ id: "m1", name: "مدل آبی", sku: "W-1", isActive: true, attributes: { referenceNo: "R-77", caseMaterial: "استیل", movement: "quartz", caseDiameterMm: 40.5, caseDimensionsMm: [40.5, 12.2], waterResistanceM: 0, braceletColor: "آبی", gender: "unisex" } }, { id: "m2", name: "مدل قرمز", sku: "W-2", isActive: true, attributes: null }];
const units = [{ id: "u1", itemId: "m1", itemName: "مدل آبی", serialNumber: "SN-22", status: "in_stock", unitCost: 0, warrantyMonths: 12, warrantyEnd: null }, { id: "u2", itemId: "m1", itemName: "مدل آبی", serialNumber: "SN-23", status: "sold", unitCost: null, warrantyMonths: 6, warrantyEnd: null }];
function renderFor(industry: "watch" | "jewelry", canEdit = false) {
  return render(<MoneyProvider unit="rial"><SpecialistCatalogue industry={industry} canEdit={canEdit} /></MoneyProvider>);
}
/** The table row that carries this model/piece name. */
function rowFor(name: string): HTMLElement {
  return screen.getByText(name).closest("tr") as HTMLElement;
}
beforeEach(() => {
  apiMock.mockReset();
  apiMock.mockImplementation(async (url: string) => ({ ok: true, data: url === "/api/watch/items" ? { items: models } : url === "/api/watch/units" ? { units } : { items: [gold] } }));
});
afterEach(() => {
  cleanup();
  __resetResourceIdentityForTests();
});

describe("native specialist catalogue", () => {
  it("shows weighted pieces in the shared table with their native status, purity and branch data, without mutation controls to a viewer", async () => {
    renderFor("jewelry");
    expect(await screen.findByText("انگشتر")).toBeTruthy();
    const row = rowFor("انگشتر");
    expect(row.textContent).toContain("موجود");
    expect(row.textContent).toContain("۱۸ عیار");
    expect(row.textContent).toContain("۳٫۲");
    expect(row.textContent).toContain("امانت‌گذار");
    expect(screen.getByText("۱ قطعه در فهرست")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /مدیریت تخصصی/ })).toBeNull();
    expect(apiMock.mock.calls.map(([url]) => url)).toEqual(["/api/jewelry/items"]);
    fireEvent.change(screen.getByLabelText("جستجوی نام، کد یا امانت‌گذار"), { target: { value: "unknown" } });
    expect(screen.getByText("موردی مطابق جستجو پیدا نشد.")).toBeTruthy();
  });

  it("lists one row per watch model — including a model with no units — and searches serial numbers", async () => {
    renderFor("watch", true);
    expect(await screen.findByText("مدل آبی")).toBeTruthy();
    expect(screen.getByText("مدل قرمز")).toBeTruthy();
    // Zero registered units is not zero stock shown as a price or hidden row.
    expect(rowFor("مدل قرمز").textContent).toContain("۰ دستگاه موجود");
    expect(rowFor("مدل قرمز").textContent).toContain("از ۰ دستگاه ثبت‌شده");
    expect(rowFor("مدل آبی").textContent).toContain("۱ دستگاه موجود");
    expect(rowFor("مدل آبی").textContent).toContain("از ۲ دستگاه ثبت‌شده");
    expect(rowFor("مدل آبی").textContent).toContain("R-77");

    fireEvent.change(screen.getByLabelText("جستجوی مدل، کد یا سریال"), { target: { value: "SN-22" } });
    expect(screen.queryByText("مدل قرمز")).toBeNull();
    expect(screen.getByText("مدل آبی")).toBeTruthy();

    fireEvent.click(within(rowFor("مدل آبی")).getByRole("button", { name: /جزئیات/ }));
    const details = document.body.textContent ?? "";
    expect(details).toContain("SN-22");
    expect(details).toContain("SN-23");
    expect(details).toContain("استیل");
    expect(details).toContain("کوارتز");
    expect(details).toContain("ابعاد قاب");
    expect(details).toContain("۴۰٫۵ × ۱۲٫۲");
    expect(details).toContain("مقاومت در برابر آب");
    expect(details).toContain("۰ متر");
    expect(details).toContain("یونیسکس");
    expect(details).toContain("تعیین نشده");
    expect(screen.getByRole("link", { name: "مدیریت تخصصی ساعت" }).getAttribute("href")).toBe("/accounting/watch");
    expect(apiMock.mock.calls.map(([url]) => url).sort()).toEqual(["/api/watch/items", "/api/watch/units"]);
  });

  it("filters watch models by the status of their physical units", async () => {
    renderFor("watch");
    await screen.findByText("مدل آبی");
    fireEvent.change(screen.getByLabelText("وضعیت دستگاه در مدل"), { target: { value: "sold" } });
    expect(screen.queryByText("مدل قرمز")).toBeNull();
    expect(screen.getByText("مدل آبی")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("وضعیت دستگاه در مدل"), { target: { value: "in_repair" } });
    expect(screen.getByText("موردی مطابق جستجو پیدا نشد.")).toBeTruthy();
  });

  it("re-reads the branch-scoped list when the active branch changes in place", async () => {
    renderFor("watch");
    await screen.findByText("مدل آبی");
    expect(apiMock).toHaveBeenCalledTimes(2);
    act(() => invalidateResourceIdentity());
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(4));
  });

  it("treats a partial failure as an error, not an empty or incomplete catalogue, and retries", async () => {
    let failed = false;
    apiMock.mockImplementation(async (url: string) => {
      if (url === "/api/watch/units" && !failed) { failed = true; return { ok: false, data: {} }; }
      return { ok: true, data: url === "/api/watch/items" ? { items: models } : { units } };
    });
    renderFor("watch");
    fireEvent.click(await screen.findByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("مدل آبی")).toBeTruthy();
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(4));
  });
});
