import { describe, expect, it } from "vitest";
import { buildWarehousePrintData, type PrintableWarehouseDocument } from "./warehouse-document-print";

function document(overrides: Partial<PrintableWarehouseDocument> = {}): PrintableWarehouseDocument {
  return {
    id: "doc-1",
    kind: "receipt",
    locationId: "loc-1",
    locationName: "شعبه اصلی",
    locationTimezone: "Asia/Tehran",
    supplierName: "تأمین‌کننده آزمون",
    recipient: null,
    documentNumber: "D-1",
    internalVoucherNumber: "RCV-1",
    voucherNumber: "RCV-1",
    businessDate: "2026-01-01",
    createdAt: "2026-01-01T00:00:00Z",
    createdByName: "کاربر آزمون",
    note: "یادداشت سند",
    reversalReason: null,
    isReversal: false,
    reversedOfVoucher: null,
    totalValueRial: "1000",
    attachmentNames: [],
    lines: [{
      name: "کالای آزمون",
      unit: "عدد",
      quantity: "1",
      unitCost: "1000",
      valueRial: "1000",
      note: null,
    }],
    ...overrides,
  };
}

describe("warehouse printable sheet attachment names", () => {
  it("lists attached file names in the printed note", () => {
    const data = buildWarehousePrintData({
      document: document({ attachmentNames: ["delivery-note.pdf", "damage-photo.jpg"] }),
      business: { name: "کسب‌وکار آزمون" },
      unit: "rial",
    });
    expect(data.note).toContain("یادداشت سند");
    expect(data.note).toContain("پیوست‌ها: delivery-note.pdf، damage-photo.jpg");
  });

  it("leaves the note free of an attachment section when none exist", () => {
    const data = buildWarehousePrintData({
      document: document(),
      business: { name: "کسب‌وکار آزمون" },
      unit: "rial",
    });
    expect(data.note).toBe("یادداشت سند");
  });
});
