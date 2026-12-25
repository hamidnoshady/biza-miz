// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { PosV19 } from "./pos-v19";

vi.mock("@/app/dashboard/payment-ways", () => ({
  usePaymentMethods: () => ({
    methods: [
      { id: "pm-pos", name: "کارتخوان", settlement: "card", requiresReference: false, opensDrawer: false, isDefault: true },
      { id: "pm-cash", name: "نقدی", settlement: "cash", requiresReference: false, opensDrawer: true, isDefault: false },
    ],
    loading: false,
    loaded: true,
    reload: vi.fn(),
  }),
}));

vi.mock("@/lib/printing/client", () => ({
  printSaleReceipt: vi.fn(async () => ({ ok: true, skipped: true })),
  kickDrawer: vi.fn(async () => undefined),
}));

vi.mock("@/app/dashboard/use-business-info", () => ({
  useBusinessInfo: () => ({ name: "فروشگاه نمونه", locationName: "شعبه مرکزی" }),
}));

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const DEFAULT_UI_SETTINGS = {
  defaultMode: "normal" as const,
  requireTable: false,
  requireCustomer: false,
  autoShowReceipt: false,
};

function installCatalogFetch(industry: "accessories" | "watch" | "food_service" = "accessories") {
  fetchMock.mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    if (url === "/api/accessories/items") {
      return jsonResponse({
        items: [
          {
            id: "item-1",
            name: "عینک آفتابی",
            sku: "GL-101",
            barcode: "6260101",
            categoryName: "عینک",
            unitPrice: 4_540_000,
            quantity: "3",
            unit: "عدد",
            variants: [],
          },
          {
            id: "item-zero",
            name: "بند بدون قیمت",
            sku: "GL-102",
            barcode: null,
            categoryName: "عینک",
            unitPrice: 0,
            quantity: "5",
            unit: "عدد",
            variants: [],
          },
        ],
      });
    }
    if (url === "/api/menu" && industry === "food_service") {
      return jsonResponse({
        categories: [{ id: "c-1", name: "قهوه", is_active: true, sort_order: 0 }],
        items: [
          {
            id: "m-1",
            category_id: "c-1",
            name: "اسپرسو",
            description: null,
            sku: "101",
            price: 850_000,
            is_available: true,
            is_active: true,
            sort_order: 0,
            image_media_id: null,
            image_url: null,
          },
        ],
        modifierGroups: [],
        modifiers: [],
        itemModifierGroups: [],
      });
    }
    if (url === "/api/tables") return jsonResponse({ tables: [] });
    if (url === "/api/couriers") return jsonResponse({ couriers: [] });
    if (url === "/api/watch/units") {
      return jsonResponse({
        units: [
          {
            id: "u-1",
            itemId: "w-1",
            itemName: "ساعت تیسوت",
            serialNumber: "TST-5401",
            status: "in_stock",
            warrantyMonths: 24,
            salePrice: 4_540_000,
          },
        ],
      });
    }
    if (url === "/api/watch/items") {
      return jsonResponse({
        items: [
          { id: "w-1", name: "ساعت تیسوت", sku: "W-1", salePrice: 4_540_000 },
          { id: "w-missing", name: "مدل بدون دستگاه", sku: "W-2", salePrice: 9_000_000 },
        ],
      });
    }
    if (url === "/api/stock/items?forCounts=false") {
      return jsonResponse({
        items: [
          {
            id: "stock-mid",
            name: "0581093303100",
            sku: "MID-00005",
            tracking: "none",
            isActive: true,
            isSellable: true,
            quantity: "1",
            unitPrice: 1_230_000,
            barcode: "6260101",
          },
          {
            id: "stock-zero",
            name: "کالای صفر",
            sku: "ZERO-1",
            tracking: "none",
            isActive: true,
            isSellable: true,
            quantity: "0",
            unitPrice: 900_000,
            barcode: null,
          },
        ],
      });
    }
    if (url.startsWith("/api/parties")) return jsonResponse({ parties: [] });
    if (url === "/api/settings/pos-discounts") {
      return jsonResponse({
        presets: [
          { id: "p0", kind: "percent", value: 0 },
          { id: "p5", kind: "percent", value: 5 },
          { id: "p10", kind: "percent", value: 10 },
        ],
      });
    }
    return jsonResponse({ ok: true });
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("POS V19 Slice 1 UI fixes", () => {
  it("renders single currency unit (never double) in Toman and Rial, exposes aria-pressed payment selection, and steps quantity", async () => {
    installCatalogFetch("accessories");
    const user = userEvent.setup();

    const { container, unmount } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    // Wait for catalog to load and normal product picker to be populated
    const picker = await waitFor(() => {
      const btn = container.querySelector<HTMLButtonElement>("#p19-normal-product");
      expect(btn).toBeTruthy();
      expect(btn?.textContent).toContain("عینک آفتابی");
      return btn!;
    });
    expect(picker.className).toContain("productPickerTrigger");

    // Step quantity up from 1 to 2, clamped at available stock (3)
    const incBtn = screen.getByRole("button", { name: "افزایش تعداد" });
    await user.click(incBtn);
    await user.click(incBtn);
    expect(incBtn.hasAttribute("disabled")).toBe(true); // clamped to stock = 3

    // Add to invoice and verify cart shows 3 items and single currency unit (never «تومان تومان»)
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));
    expect(container.textContent).not.toContain("تومان تومان");
    expect(container.textContent).not.toContain("ریال ریال");
    expect(container.textContent).toContain("۱٬۳۶۲٬۰۰۰ تومان");

    // Apply 10% discount and check discount row + payable total still have single unit
    await user.click(screen.getByRole("button", { name: "۱۰٪" }));
    expect(container.textContent).not.toContain("تومان تومان");
    expect(container.textContent).toContain("۱۳۶٬۲۰۰ تومان");
    expect(container.textContent).toContain("۱٬۲۲۵٬۸۰۰ تومان");

    // Payment method selection sets aria-pressed accurately; disabled method stays disabled with tooltip
    const posPayBtn = screen.getByRole("button", { name: "کارتخوان" });
    const cashPayBtn = screen.getByRole("button", { name: "نقدی" });
    const onlinePayBtn = screen.getByRole("button", { name: "آنلاین" });
    expect(posPayBtn.getAttribute("aria-pressed")).toBe("true");
    expect(cashPayBtn.getAttribute("aria-pressed")).toBe("false");
    expect(onlinePayBtn.hasAttribute("disabled")).toBe(true);

    await user.click(cashPayBtn);
    expect(cashPayBtn.getAttribute("aria-pressed")).toBe("true");
    expect(posPayBtn.getAttribute("aria-pressed")).toBe("false");

    unmount();

    // Rial business renders single ریال unit, never ریال ریال
    const rialRender = render(
      <MoneyProvider unit="rial">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );
    await waitFor(() => {
      expect(rialRender.container.querySelector("#p19-normal-product")?.textContent).toContain("عینک آفتابی");
    });
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));
    expect(rialRender.container.textContent).not.toContain("ریال ریال");
    expect(rialRender.container.textContent).toContain("۴٬۵۴۰٬۰۰۰ ریال");
  });

  it("distinguishes locked vs editable unit price and refuses selling at zero price", async () => {
    installCatalogFetch("food_service");
    const { container, unmount } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="food_service"
          isCafe
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    const priceInput = await waitFor(() => {
      const input = container.querySelector<HTMLInputElement>("#p19-normal-price");
      expect(input?.readOnly).toBe(true);
      return input!;
    });
    expect(priceInput.getAttribute("aria-describedby")).toBe("p19-normal-price-hint");
    expect(screen.getByText(/قیمت منو ثابت است/)).toBeTruthy();

    unmount();

    // Retail zero-price product refuses sale with clear Persian error
    installCatalogFetch("accessories");
    const user = userEvent.setup();
    const retail = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );
    const retailPrice = await waitFor(() => {
      const input = retail.container.querySelector<HTMLInputElement>("#p19-normal-price");
      expect(input).toBeTruthy();
      expect(input?.value).not.toBe("");
      return input!;
    });
    expect(retailPrice.readOnly).toBe(false);
    await user.clear(retailPrice);
    await user.type(retailPrice, "0");
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));
    expect(await screen.findByText("قیمت واحد باید بیشتر از صفر باشد.")).toBeTruthy();
  });

  it("renders configured discount presets, supports manual percent & fixed-amount discounts, and hides controls without orders.discount", async () => {
    installCatalogFetch("accessories");
    const user = userEvent.setup();

    // Custom presets including a fixed Toman amount (54,000 Toman = 540,000 Rial)
    const { container, unmount } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          discountPresets={[
            { id: "p-15", kind: "percent", value: 15 },
            { id: "a-54k", kind: "amount", value: 540_000 },
          ]}
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    expect(container.querySelector(".v18-surface-root")).not.toBeNull();
    await waitFor(() => {
      expect(container.querySelector("#p19-normal-product")?.textContent).toContain("عینک آفتابی");
    });
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));

    // Apply fixed amount preset (54,000 تومان -> payable 454,000 - 54,000 = 400,000 تومان)
    await user.click(screen.getByRole("button", { name: "۵۴٬۰۰۰ تومان" }));
    expect(container.textContent).toContain("۴۰۰٬۰۰۰ تومان");

    // Switch to manual amount discount (100,000 تومان -> payable 354,000 تومان)
    await user.click(screen.getByRole("button", { name: "دستی" }));
    await user.click(screen.getByRole("button", { name: "تومان" }));
    const manualAmount = screen.getByLabelText("مبلغ تخفیف دستی (تومان)");
    await user.type(manualAmount, "100000");
    expect(container.textContent).toContain("۳۵۴٬۰۰۰ تومان");
    unmount();

    // Empty presets still render manual discount input directly
    const emptyPresetsRender = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          discountPresets={[]}
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );
    expect(emptyPresetsRender.getByLabelText("درصد تخفیف دستی")).toBeTruthy();
    emptyPresetsRender.unmount();

    // Non-permitted staff (canDiscount=false) see no preset pills and no manual discount controls
    const noPermRender = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount={false}
          discountPresets={[{ id: "p-15", kind: "percent", value: 15 }]}
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );
    expect(noPermRender.queryByRole("button", { name: "۱۵٪" })).toBeNull();
    expect(noPermRender.queryByRole("button", { name: "دستی" })).toBeNull();
  });

  it("pre-fills watch model sale price in POS and lets operator override for that sale only", async () => {
    installCatalogFetch("watch");
    const user = userEvent.setup();
    const { container } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="watch"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector("#p19-normal-product")?.textContent).toContain("ساعت تیسوت");
    });
    // Pre-filled model price in normal form (read-only until option drawer opens)
    const normalPrice = container.querySelector<HTMLInputElement>("#p19-normal-price");
    expect(normalPrice?.readOnly).toBe(true);
    await waitFor(() => expect(normalPrice?.value).toBe("۴۵۴٬۰۰۰"));

    // Open watch option drawer and confirm pre-filled price + override for this sale
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));
    const watchPriceInput = await screen.findByLabelText("قیمت فروش (تومان)") as HTMLInputElement;
    expect(watchPriceInput.value).toBe("۴۵۴٬۰۰۰");
    expect(screen.getByText(/تغییر اینجا فقط برای همین فروش است/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /افزودن به سبد/ }));
    expect(container.textContent).toContain("۴۵۴٬۰۰۰ تومان");
    expect(container.textContent).not.toContain("تومان تومان");
  });

  it("finds serialized watch models by model code and links the no-device picker state to Watch Operations", async () => {
    installCatalogFetch("watch");
    const user = userEvent.setup();
    const { container } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="watch"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    const trigger = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("#p19-normal-product");
      expect(button?.textContent).toContain("ساعت تیسوت");
      return button!;
    });
    await user.click(trigger);

    const search = await screen.findByPlaceholderText("نام، کد یا بارکد…");
    await user.type(search, "W-1");
    expect(await screen.findByRole("option", { name: /ساعت تیسوت — TST-5401/ })).toBeTruthy();

    await user.clear(search);
    await user.type(search, "W-2");
    expect(
      await screen.findByText(/این مدل هنوز دستگاه سریال‌دار آمادهٔ فروش ندارد/),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "عملیات ساعت · ثبت دستگاه" });
    expect(link.getAttribute("href")).toBe("/accounting/watch");
  });

  it("finds ordinary in-stock watch stock in the invoice picker and explains unavailable matches", async () => {
    installCatalogFetch("watch");
    const user = userEvent.setup();
    const { container } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="watch"
          isCafe={false}
          initialTableId={null}
          uiSettings={{ ...DEFAULT_UI_SETTINGS, defaultMode: "easy" }}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    const search = await screen.findByLabelText("جستجوی محصول");
    await user.type(search, "MID-00005");
    const ordinaryCard = await screen.findByRole("button", { name: /0581093303100/ });
    expect(ordinaryCard.textContent).toContain("۱۲۳٬۰۰۰ تومان");
    await user.click(ordinaryCard);
    await waitFor(() => {
      expect(screen.getAllByText("0581093303100").length).toBeGreaterThan(1);
    });
    expect(container.textContent).toContain("۱۲۳٬۰۰۰ تومان");

    await user.clear(search);
    await user.type(search, "ZERO-1");
    expect(await screen.findByText("این کالا در انبار موجود نیست")).toBeTruthy();
    expect(screen.getByRole("link", { name: /عملیات ساعت · ثبت دستگاه/ }).getAttribute("href")).toBe(
      "/accounting/watch",
    );

    await user.clear(search);
    await user.type(search, "W-2");
    expect(await screen.findByText("این مدل هنوز دستگاه سریال‌دار آمادهٔ فروش ندارد")).toBeTruthy();
  });

  it("keeps normal watch searches and keyboard selection working across picker empty states", async () => {
    installCatalogFetch("watch");
    const user = userEvent.setup();
    const { container } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="watch"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    const trigger = container.querySelector<HTMLButtonElement>("#p19-normal-product")!;
    await waitFor(() => expect(trigger.textContent).toContain("ساعت تیسوت"));
    await user.click(trigger);
    const search = await screen.findByPlaceholderText("نام، کد یا بارکد…");
    for (const [query, message] of [
      ["NOSUCH-999", "نتیجه‌ای یافت نشد."],
      ["ZERO-1", "این کالا در انبار موجود نیست."],
      ["W-2", "این مدل هنوز دستگاه سریال‌دار آمادهٔ فروش ندارد؛ از عملیات ساعت دستگاه ثبت کنید."],
    ]) {
      await user.clear(search);
      await user.type(search, query);
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByRole("option")).toBeNull();
    }
    await user.clear(search);
    await user.type(search, "MID-00005");
    await screen.findByRole("option", { name: /0581093303100/ });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(trigger.textContent).toContain("0581093303100"));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("clears lifted manual discount input state on cart clear and blocks per-line discount inputs when canDiscount is false", async () => {
    installCatalogFetch("accessories");
    const user = userEvent.setup();
    const { container, unmount } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector("#p19-normal-product")?.textContent).toContain("عینک آفتابی");
    });

    // Add item, open manual discount, type value, then click clear cart
    await user.click(screen.getByRole("button", { name: "افزودن به فاکتور" }));
    await user.click(screen.getByRole("button", { name: "دستی" }));
    const manualInput = await screen.findByLabelText(/درصد تخفیف دستی/) as HTMLInputElement;
    await user.type(manualInput, "15");
    expect(manualInput.value).not.toBe("");

    await user.click(screen.getByRole("button", { name: "پاک کردن" }));
    expect(screen.queryByLabelText(/درصد تخفیف دستی/)).toBeNull();
    unmount();

    // Non-permitted cashier: per-line discount input is disabled and option drawer hides discount input
    const nonPerm = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="accessories"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount={false}
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(nonPerm.container.querySelector("#p19-normal-product")?.textContent).toContain("عینک آفتابی");
    });
    const normalDiscountInput = nonPerm.container.querySelector<HTMLInputElement>("#p19-normal-discount");
    expect(normalDiscountInput?.disabled).toBe(true);
    expect(nonPerm.container.querySelector("#p19-option-discount")).toBeNull();
  });

  it("disables #p19-service-discount on service trades when canDiscount is false and submits discount 0", async () => {
    installCatalogFetch("accessories");
    const user = userEvent.setup();
    const { container } = render(
      <MoneyProvider unit="toman">
        <PosV19
          industry="advertising_agency"
          isCafe={false}
          initialTableId={null}
          uiSettings={DEFAULT_UI_SETTINGS}
          defaultVatPercent={0}
          canDiscount={false}
          canManageCustomers
          canManageDelivery
          goldDefaults={{ wage: 7, profit: 7 }}
        />
      </MoneyProvider>,
    );

    const serviceDesc = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>("#p19-service-description");
      expect(el).not.toBeNull();
      return el!;
    });
    const servicePrice = container.querySelector<HTMLInputElement>("#p19-service-price")!;
    const serviceDiscount = container.querySelector<HTMLInputElement>("#p19-service-discount")!;
    expect(serviceDiscount.disabled).toBe(true);
    expect(serviceDiscount.value).toBe("");

    await user.type(serviceDesc, "مشاوره طراحی");
    await user.type(servicePrice, "500000");
    await user.click(screen.getByRole("button", { name: "افزودن خدمت به فاکتور" }));

    await user.click(screen.getByRole("button", { name: /ثبت و تسویه/ }));

    await waitFor(() => {
      const invoiceCall = fetchMock.mock.calls.find((c) => String(c[0]) === "/api/sales/invoices");
      expect(invoiceCall).toBeTruthy();
      const body = JSON.parse(String(invoiceCall?.[1]?.body));
      expect(body.lines).toHaveLength(1);
      expect(body.lines[0].discount).toBe(0);
    });
  });
});
