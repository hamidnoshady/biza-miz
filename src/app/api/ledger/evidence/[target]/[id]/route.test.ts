import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/permissions";
import { EvidenceError } from "@/lib/journal-evidence";
import { DELETE, GET, POST } from "./route";

const mock = vi.hoisted(() => ({ guard: vi.fn(), scope: vi.fn(), list: vi.fn(), file: vi.fn(), add: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requirePermissions: mock.guard }));
vi.mock("@/lib/journal-evidence-access", () => ({ evidenceScope: mock.scope }));
vi.mock("@/lib/journal-evidence-service", () => ({
  listJournalEvidence: mock.list, addJournalEvidence: mock.add, removeDraftEvidence: mock.remove,
}));
vi.mock("@/app/api/media/[id]/file/route", () => ({ GET: mock.file }));

const ctx = (target = "entry") => ({ params: Promise.resolve({ target, id: "document" }) });
const url = "https://example.test/api/ledger/evidence/entry/document";
const permissions = new Set([PERMISSIONS.ledgerView, PERMISSIONS.mediaView]);
beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ membership: { permissions }, session: { sub: "actor", businessId: "business" } });
  mock.scope.mockResolvedValue({ businessId: "business", actorId: "actor", locationIds: ["branch"] });
});

describe("voucher evidence route", () => {
  it("requires both capabilities and does not consult storage for denied viewers", async () => {
    mock.guard.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
    expect((await GET(new NextRequest(`${url}?file=link`), ctx())).status).toBe(403);
    expect(mock.guard).toHaveBeenCalledWith(PERMISSIONS.ledgerView, PERMISSIONS.mediaView);
    expect(mock.list).not.toHaveBeenCalled();
    expect(mock.file).not.toHaveBeenCalled();
  });

  it("opens only the existing asset selected by an authorized association, never a raw request asset ID", async () => {
    mock.list.mockResolvedValue([{ id: "link", assetId: "real-asset" }]);
    mock.file.mockResolvedValue(new NextResponse("existing-stream"));
    const request = new NextRequest(`${url}?file=link&assetId=wrong`);
    expect(await (await GET(request, ctx())).text()).toBe("existing-stream");
    expect(await mock.file.mock.calls[0][1].params).toEqual({ id: "real-asset" });
    expect((await GET(new NextRequest(`${url}?file=not-linked`), ctx())).status).toBe(404);
    expect(mock.file).toHaveBeenCalledTimes(1);
  });

  it("keeps evidence bytes private and distinguishes PDF preview from explicit download", async () => {
    mock.list.mockResolvedValue([{ id: "link", assetId: "real-asset" }]);
    mock.file.mockImplementation(() => new NextResponse("existing-stream", { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": "attachment; filename*=UTF-8''receipt.pdf",
    } }));
    const preview = await GET(new NextRequest(`${url}?file=link`), ctx());
    expect(preview.headers.get("Content-Disposition")).toBe("inline; filename*=UTF-8''receipt.pdf");
    expect(preview.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(preview.headers.get("Cache-Control")).toBe("private, no-store");
    const download = await GET(new NextRequest(`${url}?file=link&download=1`), ctx());
    expect(download.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''receipt.pdf");
  });

  it("does not open media on a branch denial and does not expose posted evidence deletion", async () => {
    mock.list.mockRejectedValue(new EvidenceError("document_not_found", 404));
    expect((await GET(new NextRequest(`${url}?file=link`), ctx())).status).toBe(404);
    expect(mock.file).not.toHaveBeenCalled();
    expect((await DELETE(new NextRequest(`${url}?link=link`, { method: "DELETE" }), ctx())).status).toBe(403);
    expect(mock.remove).not.toHaveBeenCalled();
  });

  it("rejects malformed mutation bodies before touching associations", async () => {
    const res = await POST(new NextRequest(url, { method: "POST", body: "{" }), ctx());
    expect(res.status).toBe(400);
    expect(mock.add).not.toHaveBeenCalled();
  });
});
