import { NextRequest, NextResponse } from "next/server";
import { requirePermissions, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { evidenceScope } from "@/lib/journal-evidence-access";
import { EvidenceError } from "@/lib/journal-evidence";
import { addJournalEvidence, listJournalEvidence, removeDraftEvidence } from "@/lib/journal-evidence-service";
import { GET as streamMedia } from "@/app/api/media/[id]/file/route";

interface Context { params: Promise<{ target: string; id: string }> }

// This endpoint authorizes the association. The canonical file handler still
// enforces the current session, storage-key ownership, ranges and safe disposition.
async function evidence(request: NextRequest, context: Context) {
  const { session, membership, error } = await requirePermissions(PERMISSIONS.ledgerView, PERMISSIONS.mediaView);
  if (error) return error;
  const { target, id } = await context.params;
  if (target !== "draft" && target !== "entry" && target !== "rejection") {
    return NextResponse.json({ error: "document_not_found" }, { status: 404 });
  }
  const doc = { id, target } as const;
  const params = request.nextUrl.searchParams;
  try {
    const scope = await evidenceScope(session, membership.permissions);
    if (request.method === "GET") {
      const items = await listJournalEvidence(scope, doc);
      const link = params.get("file");
      if (link !== null) {
        const item = items.find((row) => row.id === link);
        if (!item) throw new EvidenceError("evidence_not_found", 404);
        const response = await streamMedia(request, { params: Promise.resolve({ id: item.assetId }) });
        response.headers.set("Cache-Control", "private, no-store");
        // Preserve the canonical filename and only opt a PDF into inline display.
        // Other formats keep the stream's existing safe disposition.
        const disposition = response.headers.get("Content-Disposition");
        if (disposition && params.get("download") === "1") {
          response.headers.set("Content-Disposition", disposition.replace(/^inline;/i, "attachment;"));
        } else if (disposition && response.headers.get("Content-Type") === "application/pdf") {
          response.headers.set("Content-Disposition", disposition.replace(/^attachment;/i, "inline;"));
          response.headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
        }
        return response;
      }
      return NextResponse.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (request.method === "DELETE") {
      if (target !== "draft") throw new EvidenceError("forbidden", 403);
      return NextResponse.json(await removeDraftEvidence(scope, id, params.get("link") ?? ""));
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new EvidenceError("invalid_evidence");
    return NextResponse.json(await addJournalEvidence(scope, doc, body.files, body.reason));
  } catch (err) {
    if (err instanceof EvidenceError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}

export const GET = withTenantScope(evidence);
export const POST = withTenantScope(evidence);
export const DELETE = withTenantScope(evidence);
