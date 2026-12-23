import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import {
  filterProducts,
  loadPosCatalog,
  unavailableProductForQuery,
} from "./pos-catalog";

vi.mock("@/app/dashboard/ui", () => ({ api: vi.fn() }));

const request = vi.mocked(api);

function response(data: unknown) {
  return { ok: true, status: 200, aborted: false, data } as never;
}

beforeEach(() => {
  request.mockReset();
  request.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url === "/api/watch/units") {
      return response({
        units: [
          {
            id: "unit-1",
            itemId: "model-1",
            itemName: "ساعت سریال‌دار",
            serialNumber: "SN-100",
            status: "in_stock",
            warrantyMonths: 24,
            salePrice: 5_000_000,
          },
          {
            id: "unit-sold",
            itemId: "model-1",
            itemName: "ساعت سریال‌دار",
            serialNumber: "SN-SOLD",
            status: "sold",
            warrantyMonths: 24,
            salePrice: 5_000_000,
          },
        ],
      });
    }
    if (url === "/api/watch/items") {
      return response({
        items: [
          { id: "model-1", name: "ساعت سریال‌دار", sku: "W-1", salePrice: 5_000_000, isActive: true, isSellable: true },
          { id: "model-2", name: "مدل بدون دستگاه", sku: "W-2", salePrice: 7_000_000, isActive: true, isSellable: true },
          { id: "model-3", name: "مدل با موجودی قدیمی", sku: "W-3", salePrice: 8_000_000, isActive: true, isSellable: true },
        ],
      });
    }
    if (url === "/api/stock/items?forCounts=false") {
      return response({
        items: [
          {
            id: "stock-1",
            name: "0581093303100",
            sku: "MID-00005",
            tracking: "none",
            isActive: true,
            isSellable: true,
            quantity: "1",
            unitPrice: 123_000,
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
            unitPrice: 90_000,
            barcode: null,
          },
          {
            id: "stock-unsellable",
            name: "کالای غیرقابل فروش",
            sku: "NO-SALE",
            tracking: "none",
            isActive: true,
            isSellable: false,
            quantity: "5",
            unitPrice: 500_000,
            barcode: null,
          },
          {
            id: "stock-inactive",
            name: "کالای غیرفعال",
            sku: "INACTIVE-1",
            tracking: "none",
            isActive: false,
            isSellable: true,
            quantity: "5",
            unitPrice: 500_000,
            barcode: null,
          },
          {
            id: "stock-weight",
            name: "کالای وزنی",
            sku: "WEIGHT-1",
            tracking: "weight",
            isActive: true,
            isSellable: true,
            quantity: "5",
            unitPrice: 500_000,
            barcode: null,
          },
          {
            id: "stock-batch",
            name: "کالای دسته‌ای",
            sku: "BATCH-1",
            tracking: "batch",
            isActive: true,
            isSellable: true,
            quantity: "5",
            unitPrice: 500_000,
            barcode: null,
          },
          {
            id: "model-2",
            name: "مدل بدون دستگاه",
            sku: "W-2",
            tracking: "serial",
            isActive: true,
            isSellable: true,
            quantity: "0",
            unitPrice: null,
            barcode: null,
          },
          {
            id: "model-3",
            name: "مدل با موجودی قدیمی",
            sku: "W-3",
            tracking: "serial",
            isActive: true,
            isSellable: true,
            quantity: "1",
            unitPrice: 100,
            barcode: null,
          },
        ],
      });
    }
    return response({});
  });
});

describe("watch POS catalogue eligibility", () => {
  it("lists ordinary in-stock stock by SKU/name with its sale price, and keeps serial units", async () => {
    const catalog = await loadPosCatalog("watch", { vatPercent: 9 });

    expect(catalog.products.map((product) => product.name)).toEqual([
      "ساعت سریال‌دار",
      "0581093303100",
    ]);
    const serial = catalog.products.find((product) => product.sku === "SN-100");
    expect(serial?.kind).toBe("watch");
    expect(serial?.price).toBe(5_000_000);
    expect(serial?.quantity).toBe("1");

    const ordinary = filterProducts(catalog.products, { category: "همه", query: "MID-00005" })[0];
    expect(ordinary?.id).toBe("stock-1");
    expect(ordinary?.kind).toBe("accessory");
    expect(ordinary?.price).toBe(123_000);
    expect(ordinary?.quantity).toBe("1");

    expect(filterProducts(catalog.products, { category: "همه", query: "0581093303100" })).toHaveLength(1);
    expect(filterProducts(catalog.products, { category: "همه", query: "6260101" })).toHaveLength(1);
    // A serialised unit is findable by its model/inventory item code as well
    // as by the physical device serial shown on the card.
    const byModelCode = filterProducts(catalog.products, { category: "همه", query: "W-1" });
    expect(byModelCode).toHaveLength(1);
    expect(byModelCode[0]?.sku).toBe("SN-100");

    // Serial, weight and batch rows never enter the quantity-sale picker, even
    // when an old item_stock quantity remains on the model row.
    expect(filterProducts(catalog.products, { category: "همه", query: "W-3" })).toHaveLength(0);
    expect(unavailableProductForQuery(catalog, "W-3")).toMatchObject({
      name: "مدل با موجودی قدیمی",
      reason: "no_serial_unit",
    });
    expect(filterProducts(catalog.products, { category: "همه", query: "WEIGHT-1" })).toHaveLength(0);
    expect(filterProducts(catalog.products, { category: "همه", query: "BATCH-1" })).toHaveLength(0);
    // Unsellable and inactive stock stays out of the till completely.
    expect(filterProducts(catalog.products, { category: "همه", query: "NO-SALE" })).toHaveLength(0);
    expect(filterProducts(catalog.products, { category: "همه", query: "INACTIVE-1" })).toHaveLength(0);
    expect(unavailableProductForQuery(catalog, "NO-SALE")).toBeNull();
    expect(unavailableProductForQuery(catalog, "INACTIVE-1")).toBeNull();
    // A sold serial is never offered, and a serial model row is not double-counted as ordinary stock.
    expect(filterProducts(catalog.products, { category: "همه", query: "SN-SOLD" })).toHaveLength(0);
    expect(catalog.products.some((product) => product.id === "model-2")).toBe(false);
  });

  it("distinguishes a known model without a serial unit from an out-of-stock ordinary item", async () => {
    const catalog = await loadPosCatalog("watch", { vatPercent: 9 });

    expect(unavailableProductForQuery(catalog, "W-2")).toMatchObject({
      name: "مدل بدون دستگاه",
      sku: "W-2",
      reason: "no_serial_unit",
    });
    expect(unavailableProductForQuery(catalog, "ZERO-1")).toMatchObject({
      name: "کالای صفر",
      sku: "ZERO-1",
      reason: "out_of_stock",
    });
    expect(unavailableProductForQuery(catalog, "NOT-IN-CATALOGUE")).toBeNull();
  });
});
