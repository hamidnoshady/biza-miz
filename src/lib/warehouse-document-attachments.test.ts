import { describe, expect, it } from "vitest";
import {
  isWarehouseDocumentAttachmentLocked,
  WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES,
} from "./warehouse-document-attachments";

describe("warehouse document attachment policy", () => {
  it("is writable while the posted document has not been reversed", () => {
    expect(isWarehouseDocumentAttachmentLocked({ is_reversal: false, has_reversal: false })).toBe(false);
  });

  it("is read-only for a reversal document or a reversed original", () => {
    expect(isWarehouseDocumentAttachmentLocked({ is_reversal: true, has_reversal: false })).toBe(true);
    expect(isWarehouseDocumentAttachmentLocked({ is_reversal: false, has_reversal: true })).toBe(true);
    expect(isWarehouseDocumentAttachmentLocked({ is_reversal: true, has_reversal: true })).toBe(true);
  });

  it("maps both warehouse stock models to their own tables", () => {
    expect(WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES.fnb).toEqual({
      header: "warehouse_documents",
      attachments: "warehouse_document_attachments",
    });
    expect(WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES.retail).toEqual({
      header: "retail_warehouse_documents",
      attachments: "retail_warehouse_document_attachments",
    });
  });
});
