import { requirePermissions } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { createWarehouseDocumentAttachmentHandlers } from "@/lib/warehouse-document-attachments-route";

const handlers = createWarehouseDocumentAttachmentHandlers("retail", {
  read: () => requirePermissions(PERMISSIONS.inventoryView, PERMISSIONS.mediaView),
  write: () => requirePermissions(PERMISSIONS.inventoryAdjust, PERMISSIONS.mediaManage),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
