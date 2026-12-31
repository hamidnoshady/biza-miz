import { createWarehouseDocumentAttachmentHandlers } from "@/lib/warehouse-document-attachments-route";

const handlers = createWarehouseDocumentAttachmentHandlers("retail");

export const GET = handlers.GET;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
