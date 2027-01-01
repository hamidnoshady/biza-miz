import { query } from "./db";

export type WarehouseDocumentAttachmentFamily = "fnb" | "retail";

export const WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES = {
  fnb: {
    header: "warehouse_documents",
    attachments: "warehouse_document_attachments",
  },
  retail: {
    header: "retail_warehouse_documents",
    attachments: "retail_warehouse_document_attachments",
  },
} as const;

export interface WarehouseDocumentAttachmentTarget extends Record<string, unknown> {
  id: string;
  location_id: string;
  is_reversal: boolean;
  has_reversal: boolean;
}

export interface WarehouseDocumentAttachmentRow extends Record<string, unknown> {
  media_asset_id: string;
  file_name: string;
  mime_type: string;
  created_at: string;
  created_by_name: string | null;
  available: boolean;
}

/**
 * Warehouse documents are posted at creation and immutable afterwards. Their
 * supporting files are historical evidence too: a reversal document, or an
 * original document that has been reversed, may only be read.
 */
export function isWarehouseDocumentAttachmentLocked(
  target: Pick<WarehouseDocumentAttachmentTarget, "is_reversal" | "has_reversal">,
): boolean {
  return target.is_reversal === true || target.has_reversal === true;
}

/** Resolve the document's tenant row before its branch is authorized. */
export async function readWarehouseDocumentAttachmentTarget(
  family: WarehouseDocumentAttachmentFamily,
  businessId: string,
  documentId: string,
): Promise<WarehouseDocumentAttachmentTarget | null> {
  const tables = WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES[family];
  const { rows } = await query<WarehouseDocumentAttachmentTarget>(
    `SELECT d.id, d.location_id, d.is_reversal,
            EXISTS (
              SELECT 1 FROM ${tables.header} rev
               WHERE rev.reversed_of = d.id AND rev.business_id = d.business_id
            ) AS has_reversal
       FROM ${tables.header} d
      WHERE d.id = $2 AND d.business_id = $1`,
    [businessId, documentId],
  );
  return rows[0] ?? null;
}

export async function listWarehouseDocumentAttachments(
  family: WarehouseDocumentAttachmentFamily,
  businessId: string,
  documentId: string,
): Promise<WarehouseDocumentAttachmentRow[]> {
  const tables = WAREHOUSE_DOCUMENT_ATTACHMENT_TABLES[family];
  const { rows } = await query<WarehouseDocumentAttachmentRow>(
    `SELECT a.media_asset_id, m.file_name, m.mime_type, a.created_at,
            creator.full_name AS created_by_name, (m.deleted_at IS NULL) AS available
       FROM ${tables.attachments} a
       JOIN media_assets m ON m.id = a.media_asset_id AND m.business_id = a.business_id
       LEFT JOIN users creator ON creator.id = a.created_by
      WHERE a.business_id = $1 AND a.document_id = $2
      ORDER BY a.created_at, a.media_asset_id`,
    [businessId, documentId],
  );
  return rows;
}
