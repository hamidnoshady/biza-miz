// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { PRE_OWNED_SOURCES } from "@/lib/watch-crm-service";
import { WatchV20Workspace } from "./watch-v20";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../knowledge-help", () => ({
  KnowledgeHelpButton: ({ section }: { section: string }) => <button type="button">راهنما {section}</button>,
}));
vi.mock("../../item-audit-panel", () => ({
  ItemAuditPanel: ({ itemId }: { itemId: string }) => <div>تاریخچه {itemId}</div>,
}));
vi.mock("../../customer-picker", () => ({
  CustomerPicker: () => <div>انتخاب مشتری</div>,
}));
vi.mock("../../jalali-date-picker", () => ({
  JalaliDatePicker: ({ value }: { value: string }) => <input aria-label="تاریخ شمسی" value={value} readOnly />,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/locations/active") {
      return { ok: true, status: 200, json: async () => ({ active: { id: "loc-1", name: "شعبه ولیعصر" }, locations: [{ id: "loc-1", name: "شعبه ولیعصر" }], canSwitch: false }) };
    }
    if (url === "/api/watch/items") {
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [{ id: "m-1", name: "تیسوت PRX", sku: "T137", salePrice: 450_000_000 }] }) };
    }
    if (url.startsWith("/api/watch/items/") && url.endsWith("/price")) {
      return { ok: true, status: 200, json: async () => ({ ok: true, itemId: "m-1", salePrice: 520_000_000, previousPrice: 450_000_000, changed: true }) };
    }
    if (url === "/api/watch/units") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          canSeeCost: true,
          units: [
            {
              id: "u-1",
              itemId: "m-1",
              itemName: "تیسوت PRX",
              serialNumber: "TS-9901",
              status: "in_stock",
              unitCost: 340_000_000,
              salePrice: 450_000_000,
              warrantyMonths: 24,
              soldAt: null,
              warrantyStart: null,
              warrantyEnd: null,
              preOwned: false,
              conditionGrade: null,
              boxAndPapers: false,
            },
            {
              id: "u-2",
              itemId: "m-1",
              itemName: "رولکس دیت‌جاست",
              serialNumber: "RL-2002",
              status: "in_stock",
              unitCost: 800_000_000,
              salePrice: null,
              warrantyMonths: 12,
              soldAt: null,
              warrantyStart: null,
              warrantyEnd: null,
              preOwned: false,
              conditionGrade: null,
              boxAndPapers: false,
            },
          ],
        }),
      };
    }
    if (url.endsWith("/transfer")) {
      return { ok: true, status: 200, json: async () => ({ destinations: [] }) };
    }
    if (url.endsWith("/detail")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          detail: {
            serialNumber: "TS-9901",
            status: "in_stock",
            unitCost: 340_000_000,
            warrantyMonths: 24,
            soldAt: null,
            preOwned: false,
            conditionGrade: null,
            boxAndPapers: false,
            model: {
              name: "تیسوت PRX",
              sku: "T137",
              serviceIntervalMonths: 36,
              attributes: {
                referenceNo: "T137.407.11",
                movement: "automatic",
                caseMaterial: "استیل",
                caseDiameterMm: 40,
                waterResistanceM: 100,
                dialColor: "سرمه‌ای",
                braceletMaterial: "استیل",
                gender: "men",
              },
            },
            warranty: null,
            owner: null,
            preOwnedIntake: null,
            repairs: [],
            activeReservation: null,
            transfers: [],
          },
        }),
      };
    }
    if (url.endsWith("/pre-owned")) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url === "/api/watch/repairs") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tickets: [
            {
              id: "t-1",
              ticketNumber: 101,
              serialId: "u-1",
              itemDescription: "سرویس لونژین",
              reportedIssue: "تنظیم موتور",
              status: "in_progress",
              underWarranty: false,
              nonCoveredReason: null,
              laborCharge: 15_000_000,
              vatPercent: 10,
              estimatedTotalRial: 20_000_000,
              estimatedLaborRial: 15_000_000,
              estimatedPartsRial: 5_000_000,
              estimatedDiscountRial: 0,
              estimatedVatRial: 0,
              estimateVersion: 1,
              estimateApprovedVersion: null,
              estimateApprovedAt: null,
              closedAt: null,
              createdAt: "2026-12-20T10:00:00Z",
            },
            {
              id: "t-2",
              ticketNumber: 102,
              serialId: "u-2",
              itemDescription: "تعمیر امگا",
              reportedIssue: "تعویض شیشه",
              status: "ready",
              underWarranty: false,
              nonCoveredReason: null,
              laborCharge: 10_000_000,
              vatPercent: 10,
              estimatedTotalRial: 11_000_000,
              estimatedLaborRial: 10_000_000,
              estimatedPartsRial: 0,
              estimatedDiscountRial: 0,
              estimatedVatRial: 1_000_000,
              estimateVersion: 2,
              estimateApprovedVersion: 2,
              estimateApprovedAt: "2026-12-20T11:00:00Z",
              closedAt: null,
              createdAt: "2026-12-20T10:30:00Z",
            },
          ],
        }),
      };
    }
    if (url.startsWith("/api/watch/repairs/t-")) {
      return { ok: true, status: 200, json: async () => ({ ok: true, parts: [] }) };
    }
    if (url === "/api/watch/returns") return { ok: true, status: 200, json: async () => ({ returns: [] }) };
    if (url === "/api/watch/reservations") return { ok: true, status: 200, json: async () => ({ reservations: [] }) };
    if (url === "/api/watch/reminders") return { ok: true, status: 200, json: async () => ({ reminders: [] }) };
    if (url === "/api/watch/reports") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          warranty: { rows: [], counts: { active: 1, expiring: 0, expired: 0 } },
          repairs: { rows: [], byStatus: {}, totals: { revenue: 0, partsCost: 0, margin: 0 } },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WatchV20Workspace", () => {
  it("fetches watch APIs, honors canImportExcel prop, switches tabs, and opens drawers with tabs", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel canEditProduct />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0);
    });

    expect(screen.getByRole("link", { name: /ورود از اکسل/ })).toBeTruthy();

    // Open unit detail drawer and switch drawer tabs
    fireEvent.click(screen.getAllByText("تیسوت PRX")[0]);
    const preOwnedTab = await screen.findByRole("tab", { name: "سند دست‌دوم" });
    expect(preOwnedTab.getAttribute("data-detail-tab")).toBe("preowned");
    expect(screen.getByRole("link", { name: "جزئیات محصول" }).getAttribute("href")).toBe("/accounting/products/m-1");
    fireEvent.click(preOwnedTab);
    expect(preOwnedTab.getAttribute("aria-selected")).toBe("true");

    // Switch to repairs tab
    fireEvent.click(screen.getByRole("tab", { name: /تعمیرات/ }));
    expect(screen.getAllByText(/سرویس لونژین/).length).toBeGreaterThan(0);
  });

  it("hides Excel import link when canImportExcel is false", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel={false} />
      </MoneyProvider>,
    );
    await waitFor(() => expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0));
    expect(screen.queryByRole("link", { name: /ورود از اکسل/ })).toBeNull();
  });

  it("loads serial passport /detail, submits allowed PRE_OWNED_SOURCES with full provenance, and resets pre* fields across units", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0));

    // Open unit 1 -> verifies /api/watch/units/u-1/detail passport renders
    fireEvent.click(screen.getAllByText("تیسوت PRX")[0]);
    await waitFor(() => expect(screen.getByText("T137.407.11")).toBeTruthy());

    // Switch to pre-owned tab, fill full provenance fields, and submit
    fireEvent.click(screen.getByRole("tab", { name: "سند دست‌دوم" }));
    const sourceSelect = screen.getByLabelText("منبع دریافت") as HTMLSelectElement;
    expect(PRE_OWNED_SOURCES).toContain(sourceSelect.value);
    fireEvent.change(sourceSelect, { target: { value: "direct_purchase" } });
    fireEvent.change(screen.getByLabelText("شماره سند"), { target: { value: "DOC-795" } });
    fireEvent.change(screen.getByLabelText("سال ساخت"), { target: { value: "2021" } });
    fireEvent.change(screen.getByLabelText("متعلقات"), { target: { value: "بند اضافی" } });
    fireEvent.change(screen.getByLabelText("سابقه سرویس"), { target: { value: "سرویس کامل ۱۴۰۳" } });
    fireEvent.click(screen.getByLabelText("اصالت بررسی و تأیید شد"));
    fireEvent.change(screen.getByLabelText("توضیح بررسی اصالت"), { target: { value: "تطابق سریال بدنه" } });

    fireEvent.click(screen.getByRole("button", { name: "ثبت سند دست‌دوم" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/watch/units/u-1/pre-owned");
      expect(call).toBeTruthy();
      const payload = JSON.parse(String(call?.[1]?.body));
      expect(PRE_OWNED_SOURCES).toContain(payload.source);
      expect(payload).toMatchObject({
        source: "direct_purchase",
        documentNo: "DOC-795",
        productionYear: 2021,
        accessories: "بند اضافی",
        serviceHistory: "سرویس کامل ۱۴۰۳",
        authenticityVerified: true,
        authenticityNotes: "تطابق سریال بدنه",
        partyId: null,
      });
    });

    // Open unit 2 -> stale pre* state must be reset
    fireEvent.click(screen.getAllByText("رولکس دیت‌جاست")[0]);
    fireEvent.click(screen.getByRole("tab", { name: "سند دست‌دوم" }));
    expect((screen.getByLabelText("منبع دریافت") as HTMLSelectElement).value).toBe("customer_tradein");
    expect((screen.getByLabelText("شماره سند") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("سال ساخت") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("متعلقات") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("سابقه سرویس") as HTMLInputElement).value).toBe("");
  });

  it("uses cash/bank/credit for repair close and renders estimate breakdown, approval guard, and print action", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("tab", { name: /تعمیرات/ }));
    fireEvent.click(screen.getAllByText(/تعمیر امگا/)[0]);

    const paySelect = (await screen.findByLabelText("روش پرداخت تسویه")) as HTMLSelectElement;
    const optionValues = Array.from(paySelect.options).map((o) => o.value);
    expect(optionValues).toEqual(["cash", "bank", "credit"]);
    expect(optionValues).not.toContain("card");

    // Check Estimate tab breakdown, approval disable guard, and print button
    fireEvent.click(screen.getByRole("tab", { name: "برآورد مشتری" }));
    expect(screen.getByText("تأیید مشتری ثبت شده است.")).toBeTruthy();
    const approveBtn = screen.getByRole("button", { name: "ثبت تأیید مشتری" }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "چاپ برآورد" }));
    expect(openSpy).toHaveBeenCalledWith("/api/watch/repairs/t-2/estimate/print", "_blank");

    // Switch back to info tab and close with credit
    fireEvent.click(screen.getByRole("tab", { name: "وضعیت و تسویه" }));
    fireEvent.change(screen.getByLabelText("روش پرداخت تسویه"), { target: { value: "credit" } });
    fireEvent.click(screen.getByRole("button", { name: "بستن و تحویل به مشتری" }));

    await waitFor(() => {
      const closeCall = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/watch/repairs/t-2/close");
      expect(closeCall).toBeTruthy();
      expect(JSON.parse(String(closeCall?.[1]?.body))).toEqual({ paymentMethod: "credit" });
    });
    openSpy.mockRestore();
  });

  it("redacts cost KPI/columns when canSeeCost is false, wraps hero repair margin in bdi, and shows errors inside open drawers", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/locations/active") {
        return { ok: true, status: 200, json: async () => ({ active: { id: "loc-1", name: "شعبه ولیعصر" }, locations: [{ id: "loc-1", name: "شعبه ولیعصر" }], canSwitch: false }) };
      }
      if (url === "/api/watch/items") {
        if (init?.method === "POST") {
          return { ok: false, status: 400, json: async () => ({ message: "نام مدل تکراری است" }) };
        }
        return { ok: true, status: 200, json: async () => ({ items: [{ id: "m-1", name: "تیسوت PRX", sku: "T137" }] }) };
      }
      if (url === "/api/watch/units") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            canSeeCost: false,
            units: [
              {
                id: "u-1",
                itemId: "m-1",
                itemName: "تیسوت PRX",
                serialNumber: "TS-9901",
                status: "in_stock",
                unitCost: null,
                warrantyMonths: 24,
                soldAt: null,
                warrantyStart: null,
                warrantyEnd: null,
                preOwned: false,
                conditionGrade: null,
                boxAndPapers: false,
              },
            ],
          }),
        };
      }
      if (url === "/api/watch/repairs") return { ok: true, status: 200, json: async () => ({ tickets: [] }) };
      if (url === "/api/watch/returns") return { ok: true, status: 200, json: async () => ({ returns: [] }) };
      if (url === "/api/watch/reservations") return { ok: true, status: 200, json: async () => ({ reservations: [] }) };
      if (url === "/api/watch/reminders") return { ok: true, status: 200, json: async () => ({ reminders: [] }) };
      if (url === "/api/watch/reports") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            warranty: { rows: [], counts: { active: 1, expiring: 0, expired: 0 } },
            repairs: { rows: [], byStatus: {}, totals: { revenue: 1_000_000, partsCost: 2_000_000, margin: -1_000_000 } },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const { container } = render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel={false} />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0));
    // Cost hero title is replaced by active stock count when canSeeCost=false
    expect(screen.getByText("موجودی فعال دستگاه‌های ساعت")).toBeTruthy();
    expect(screen.queryByText("ارزش بهای تمام‌شده دستگاه‌های موجود در انبار")).toBeNull();
    // Hero repair margin is wrapped in <bdi dir="ltr">
    const bdis = Array.from(container.querySelectorAll('bdi[dir="ltr"]'));
    expect(bdis.some((el) => el.textContent?.includes("تومان"))).toBe(true);

    // Open Add Model drawer, submit failing request, verify error renders INSIDE the open dialog
    fireEvent.click(screen.getByRole("button", { name: /افزودن مدل/ }));
    const dialog = screen.getByRole("dialog", { name: "افزودن مدل ساعت" });
    const nameInput = dialog.querySelector("input[required]") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "مدل تکراری" } });
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(dialog.textContent).toContain("نام مدل تکراری است"));
  });

  it("ports PR #1705 watch model sale price UI: displays unit model sale price, creates model with salePrice, and PATCHes /api/watch/items/[id]/price", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("۴۵٬۰۰۰٬۰۰۰ تومان").length).toBeGreaterThan(0));
    expect(screen.getAllByText("ثبت‌نشده").length).toBeGreaterThan(0);

    // Create model with optional salePrice (in Toman -> Rial) and verify field reset
    fireEvent.click(screen.getByRole("button", { name: /افزودن مدل/ }));
    const modelDialog = screen.getByRole("dialog", { name: "افزودن مدل ساعت" });
    const nameInput = modelDialog.querySelector("input[required]") as HTMLInputElement;
    const modelPriceInput = screen.getByLabelText("قیمت فروش مدل") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "سیکو ۵" } });
    fireEvent.change(modelPriceInput, { target: { value: "12000000" } });
    fireEvent.submit(modelDialog.querySelector("form")!);

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        (c) => String(c[0]) === "/api/watch/items" && c[1]?.method === "POST",
      );
      expect(postCall).toBeTruthy();
      expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
        name: "سیکو ۵",
        salePrice: 120_000_000,
      });
    });
    expect(modelPriceInput.value).toBe("");

    // Open unit detail drawer -> switch to قیمت فروش tab -> verify price list link & PATCH /api/watch/items/m-1/price
    fireEvent.click(screen.getAllByText("تیسوت PRX")[0]);
    const priceTab = await screen.findByRole("tab", { name: "قیمت فروش" });
    expect(priceTab.getAttribute("data-detail-tab")).toBe("sale_price");
    fireEvent.click(priceTab);

    const priceListLink = screen.getByRole("link", { name: "باز کردن لیست قیمت" });
    expect(priceListLink.getAttribute("href")).toBe("/accounting/products/prices");

    fireEvent.change(screen.getByLabelText("قیمت فروش جدید مدل"), { target: { value: "52000000" } });
    fireEvent.change(screen.getByLabelText("علت تغییر قیمت"), { target: { value: "تغییر نرخ ارز" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ قیمت فروش" }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        (c) => String(c[0]) === "/api/watch/items/m-1/price" && c[1]?.method === "PATCH",
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        salePrice: 520_000_000,
        reason: "تغییر نرخ ارز",
      });
    });
  });
});
