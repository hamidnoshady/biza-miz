import { NextRequest, NextResponse } from "next/server";
import { requirePermissions, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import {
  attachWarehouseDocumentAttachment,
  detachWarehouseDocumentAttachment,
  listWarehouseDocumentAttachmentsResponse,
  type WarehouseDocumentAttachmentContext,
} from "@/lib/warehouse-document-attachments-route";

export const GET = withTenantScope(async (_request: NextRequest, context: WarehouseDocumentAttachmentContext) => {
  const guard = await requirePermissions(PERMISSIONS.inventoryView, PERMISSIONS.mediaView);
  if (guard.error) return guard.error;
  return listWarehouseDocumentAttachmentsResponse("retail", guard.session, guard.membership, context);
});

export const POST = withTenantScope(async (request: NextRequest, context: WarehouseDocumentAttachmentContext) => {
  const guard = await requirePermissions(PERMISSIONS.inventoryAdjust, PERMISSIONS.mediaManage);
  if (guard.error) return guard.error;
  return attachWarehouseDocumentAttachment("retail", guard.session, request, context);
});

export const DELETE = withTenantScope(async (request: NextRequest, context: WarehouseDocumentAttachmentContext) => {
  const guard = await requirePermissions(PERMISSIONS.inventoryAdjust, PERMISSIONS.mediaManage);
  if (guard.error) return guard.error;
  return detachWarehouseDocumentAttachment("retail", guard.session, request, context);
});
