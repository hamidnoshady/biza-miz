import { NextRequest, NextResponse } from "next/server";
import { requirePermissions, withTenantScope } from "./auth";
import { PERMISSIONS } from "./permissions";
import { query } from "./db";
import { authorize, denialResponse } from "./authorize";
import { isUuid } from "./uuid";
import {
  isWarehouseDocumentAttachmentLocked,
  listWarehouseDocumentAttachments,
  readWarehouseDocumentAttachmentTarget,
  WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES,
  type WarehouseDocumentAttachmentFamily,
} from "./warehouse-document-attachments";

type Context = { params: Promise<{ id: string }> };

/**
 * Shared handlers for both warehouse-document families. The document's own
 * branch is authorized on every request, including list/read and delete; the
 * client never supplies a branch id. Deleting an attachment removes only the
 * link — the canonical Media Library asset is left untouched.
 */
export function createWarehouseDocumentAttachmentHandlers(
  family: WarehouseDocumentAttachmentFamily,
) {
  const tables = WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES[family];

  const GET = withTenantScope(async (_request: NextRequest, context: Context) => {
    const { session, membership, error } = await requirePermissions(
      PERMISSIONS.inventoryView,
      PERMISSIONS.mediaView,
    );
    if (error) return error;
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    const target = await readWarehouseDocumentAttachmentTarget(family, session.businessId, id);
    if (!target) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const decision = await authorize(session, { locationId: target.location_id });
    if (!decision.ok) return denialResponse(decision);

    const attachments = await listWarehouseDocumentAttachments(family, session.businessId, id);
    const readOnly = isWarehouseDocumentAttachmentLocked(target);
    const permissions = membership?.permissions;
    const canManage = !readOnly && Boolean(
      permissions?.has?.(PERMISSIONS.inventoryAdjust)
      && permissions?.has?.(PERMISSIONS.mediaManage),
    );
    return NextResponse.json({ attachments, readOnly, canManage });
  });

  const POST = withTenantScope(async (request: NextRequest, context: Context) => {
    const { session, error } = await requirePermissions(
      PERMISSIONS.inventoryAdjust,
      PERMISSIONS.mediaManage,
    );
    if (error) return error;
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    const mediaAssetId = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).mediaAssetId
      : null;
    if (typeof mediaAssetId !== "string" || !isUuid(mediaAssetId)) {
      return NextResponse.json({ error: "bad_request", field: "mediaAssetId" }, { status: 400 });
    }

    const target = await readWarehouseDocumentAttachmentTarget(family, session.businessId, id);
    if (!target) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const decision = await authorize(session, { locationId: target.location_id });
    if (!decision.ok) return denialResponse(decision);
    if (isWarehouseDocumentAttachmentLocked(target)) {
      return NextResponse.json({ error: "document_locked" }, { status: 409 });
    }

    const { rows: assets } = await query<{ id: string }>(
      `SELECT id FROM media_assets
        WHERE id = $2 AND business_id = $1 AND kind = 'document' AND deleted_at IS NULL`,
      [session.businessId, mediaAssetId],
    );
    if (!assets[0]) return NextResponse.json({ error: "asset_not_found" }, { status: 404 });

    const { rows } = await query<{ media_asset_id: string }>(
      `INSERT INTO ${tables.attachments}
         (business_id, document_id, media_asset_id, created_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (business_id, document_id, media_asset_id) DO NOTHING
       RETURNING media_asset_id`,
      [session.businessId, id, mediaAssetId, session.sub],
    );
    return NextResponse.json(
      { ok: true, duplicate: rows.length === 0 },
      { status: rows.length ? 201 : 200 },
    );
  });

  const DELETE = withTenantScope(async (request: NextRequest, context: Context) => {
    const { session, error } = await requirePermissions(
      PERMISSIONS.inventoryAdjust,
      PERMISSIONS.mediaManage,
    );
    if (error) return error;
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const mediaAssetId = new URL(request.url).searchParams.get("mediaAssetId") ?? "";
    if (!isUuid(mediaAssetId)) {
      return NextResponse.json({ error: "bad_request", field: "mediaAssetId" }, { status: 400 });
    }

    const target = await readWarehouseDocumentAttachmentTarget(family, session.businessId, id);
    if (!target) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const decision = await authorize(session, { locationId: target.location_id });
    if (!decision.ok) return denialResponse(decision);
    if (isWarehouseDocumentAttachmentLocked(target)) {
      return NextResponse.json({ error: "document_locked" }, { status: 409 });
    }

    const { rows } = await query<{ media_asset_id: string }>(
      `DELETE FROM ${tables.attachments}
        WHERE business_id = $1 AND document_id = $2 AND media_asset_id = $3
        RETURNING media_asset_id`,
      [session.businessId, id, mediaAssetId],
    );
    if (!rows[0]) return NextResponse.json({ error: "attachment_not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  });

  return { GET, POST, DELETE };
}
