import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import * as auth from "@/lib/auth";
import * as authorizeModule from "@/lib/authorize";
import { PERMISSIONS } from "@/lib/permissions";
import * as fnb from "./inventory/warehouse-documents/[id]/attachments/route";
import * as retail from "./stock/warehouse-documents/[id]/attachments/route";

const queryMock = vi.fn();

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermissions: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
  };
});

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, query: (...args: unknown[]) => queryMock(...args) };
});

vi.mock("@/lib/authorize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authorize")>();
  return {
    ...actual,
    authorize: vi.fn(),
    denialResponse: vi.fn((denied: { status?: number; code?: string }) =>
      NextResponse.json(
        { error: "forbidden", code: denied.code ?? "LOCATION_FORBIDDEN" },
        { status: denied.status ?? 403 },
      ),
    ),
  };
});

const BUSINESS_ID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const USER_ID = "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";
const DOC_ID = "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a13";
const ASSET_ID = "d0eebc99-9c0b-4ef8-bb6d-6bb9bd380a14";
const LOCATION_A = "e0eebc99-9c0b-4ef8-bb6d-6bb9bd380a15";
const LOCATION_B = "f0eebc99-9c0b-4ef8-bb6d-6bb9bd380a16";

const SESSION = { businessId: BUSINESS_ID, sub: USER_ID };
const MEMBERSHIP = {
  permissions: new Set([
    PERMISSIONS.inventoryView,
    PERMISSIONS.inventoryAdjust,
    PERMISSIONS.mediaView,
    PERMISSIONS.mediaManage,
  ]),
} as never;
const context = { params: Promise.resolve({ id: DOC_ID }) };

function request(url: string, body?: unknown) {
  return { url, json: async () => body } as unknown as NextRequest;
}

function target(overrides: Record<string, unknown> = {}) {
  return {
    id: DOC_ID,
    location_id: LOCATION_A,
    is_reversal: false,
    has_reversal: false,
    ...overrides,
  };
}

function attachmentRow() {
  return {
    media_asset_id: ASSET_ID,
    file_name: "delivery-note.pdf",
    mime_type: "application/pdf",
    created_at: "2026-01-01T00:00:00Z",
    created_by_name: "کاربر آزمون",
    available: true,
  };
}

const FAMILIES = [
  {
    label: "F&B",
    routes: fnb,
    attachmentsTable: "warehouse_document_attachments",
  },
  {
    label: "retail",
    routes: retail,
    attachmentsTable: "retail_warehouse_document_attachments",
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  queryMock.mockReset();
  vi.mocked(auth.requirePermissions).mockResolvedValue({
    session: SESSION,
    membership: MEMBERSHIP,
    error: null,
  } as never);
  vi.mocked(authorizeModule.authorize).mockResolvedValue({ ok: true } as never);
});

for (const family of FAMILIES) {
  describe(`${family.label} warehouse document attachments`, () => {
    it("requires inventory and Media Library read permissions for list", async () => {
      vi.mocked(auth.requirePermissions).mockResolvedValueOnce({
        session: null,
        error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
      } as never);

      const response = await family.routes.GET(request("http://local/api"), context);
      expect(response.status).toBe(403);
      expect(auth.requirePermissions).toHaveBeenCalledWith(
        PERMISSIONS.inventoryView,
        PERMISSIONS.mediaView,
      );
      expect(queryMock).not.toHaveBeenCalled();
    });

    it("refuses another branch's document before reading attachments", async () => {
      vi.mocked(authorizeModule.authorize).mockResolvedValueOnce({
        ok: false,
        code: "LOCATION_FORBIDDEN",
        status: 403,
      } as never);
      queryMock.mockResolvedValueOnce({ rows: [target({ location_id: LOCATION_B })] });

      const response = await family.routes.GET(request("http://local/api"), context);
      expect(response.status).toBe(403);
      expect(authorizeModule.authorize).toHaveBeenCalledWith(SESSION, { locationId: LOCATION_B });
      expect(queryMock).toHaveBeenCalledTimes(1);
    });

    it("lists own-branch attachments with read-only and manage flags", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target()] })
        .mockResolvedValueOnce({ rows: [attachmentRow()] });

      const response = await family.routes.GET(request("http://local/api"), context);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        attachments: [attachmentRow()],
        readOnly: false,
        canManage: true,
      });
      expect(queryMock).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining(`FROM ${family.attachmentsTable} a`),
        [BUSINESS_ID, DOC_ID],
      );
    });

    it("marks reversed documents read-only and not manageable", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target({ has_reversal: true })] })
        .mockResolvedValueOnce({ rows: [] });

      const response = await family.routes.GET(request("http://local/api"), context);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ attachments: [], readOnly: true, canManage: false });
    });

    it("returns 404 for a non-uuid document without reading anything", async () => {
      const response = await family.routes.GET(request("http://local/api"), {
        params: Promise.resolve({ id: "not-a-uuid" }),
      });
      expect(response.status).toBe(404);
      expect(queryMock).not.toHaveBeenCalled();
    });

    it("blocks attachment writes once the document is reversed", async () => {
      queryMock.mockResolvedValueOnce({ rows: [target({ has_reversal: true })] });

      const response = await family.routes.POST(
        request("http://local/api", { mediaAssetId: ASSET_ID }),
        context,
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "document_locked" });
      expect(queryMock).toHaveBeenCalledTimes(1);
    });

    it("creates an idempotent link to an active same-tenant document asset", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target()] })
        .mockResolvedValueOnce({ rows: [{ id: ASSET_ID }] })
        .mockResolvedValueOnce({ rows: [{ media_asset_id: ASSET_ID }] });

      const response = await family.routes.POST(
        request("http://local/api", { mediaAssetId: ASSET_ID }),
        context,
      );
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ ok: true, duplicate: false });
      expect(queryMock).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining("kind = 'document' AND deleted_at IS NULL"),
        [BUSINESS_ID, ASSET_ID],
      );
      expect(queryMock).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining(`INSERT INTO ${family.attachmentsTable}`),
        [BUSINESS_ID, DOC_ID, ASSET_ID, USER_ID],
      );
      expect(queryMock.mock.calls[2][0]).toContain(
        "ON CONFLICT (business_id, document_id, media_asset_id) DO NOTHING",
      );
    });

    it("returns duplicate success without creating a second association", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target()] })
        .mockResolvedValueOnce({ rows: [{ id: ASSET_ID }] })
        .mockResolvedValueOnce({ rows: [] });

      const response = await family.routes.POST(
        request("http://local/api", { mediaAssetId: ASSET_ID }),
        context,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, duplicate: true });
    });

    it("does not link a missing, trashed, non-document or foreign asset", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target()] })
        .mockResolvedValueOnce({ rows: [] });

      const response = await family.routes.POST(
        request("http://local/api", { mediaAssetId: ASSET_ID }),
        context,
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "asset_not_found" });
      expect(queryMock).toHaveBeenCalledTimes(2);
    });

    it("removes only the attachment link, never the media asset", async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [target()] })
        .mockResolvedValueOnce({ rows: [{ media_asset_id: ASSET_ID }] });

      const response = await family.routes.DELETE(
        request(`http://local/api?mediaAssetId=${ASSET_ID}`),
        context,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(queryMock).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining(`DELETE FROM ${family.attachmentsTable}`),
        [BUSINESS_ID, DOC_ID, ASSET_ID],
      );
      expect(queryMock.mock.calls[1][0]).not.toContain("DELETE FROM media_assets");
    });

    it("re-authorizes the document branch on delete", async () => {
      vi.mocked(authorizeModule.authorize).mockResolvedValueOnce({
        ok: false,
        code: "LOCATION_FORBIDDEN",
        status: 403,
      } as never);
      queryMock.mockResolvedValueOnce({ rows: [target({ location_id: LOCATION_B })] });

      const response = await family.routes.DELETE(
        request(`http://local/api?mediaAssetId=${ASSET_ID}`),
        context,
      );
      expect(response.status).toBe(403);
      expect(queryMock).toHaveBeenCalledTimes(1);
    });
  });
}
