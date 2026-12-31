import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  requirePlatformCapability: vi.fn(),
  requireRecentAuth: vi.fn(),
  audit: vi.fn(async () => {}),
  list: vi.fn(),
  get: vi.fn(),
  revisions: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  rollback: vi.fn(),
  archive: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformAdmin: mocks.requirePlatformAdmin,
  requirePlatformCapability: mocks.requirePlatformCapability,
  withPlatformScope: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
  platformAudit: mocks.audit,
}));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: mocks.requireRecentAuth }));
vi.mock("@/lib/playbooks/studio-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/playbooks/studio-service")>();
  return {
    ...actual,
    listStudioTemplates: mocks.list,
    getStudioTemplate: mocks.get,
    listStudioTemplateRevisions: mocks.revisions,
    saveStudioTemplate: mocks.save,
    publishStudioTemplate: mocks.publish,
    rollbackStudioTemplate: mocks.rollback,
    archiveStudioTemplate: mocks.archive,
  };
});

import { GET, POST } from "./route";
import { GET as GET_ONE, POST as ACT } from "./[templateKey]/route";
import { POST as PREVIEW } from "./preview/route";
import { StudioServiceError } from "@/lib/playbooks/studio-service";
import { playbookByKey } from "@/lib/playbooks/catalog";

const LEAD = playbookByKey("crm.follow_up_new_lead")!;
const ADMIN = { session: { padmin: "admin-1", role: "owner" }, error: null };
const DENIED = { session: null, error: new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }) };
const ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RECORD = {
  id: ID,
  templateKey: LEAD.key,
  template: LEAD,
  status: "draft" as const,
  version: 2,
  publishedVersion: null,
  updatedBy: "admin-1",
  updatedAt: "2026-12-31T10:00:00.000Z",
  publishedAt: null,
};

function request(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(`https://admin.example.test${url}`, init);
}
function jsonRequest(url: string, body: unknown) {
  return request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = (templateKey: string) => ({ params: Promise.resolve({ templateKey }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requirePlatformAdmin.mockResolvedValue(ADMIN);
  mocks.requirePlatformCapability.mockResolvedValue(ADMIN);
  mocks.requireRecentAuth.mockReturnValue(null);
  mocks.list.mockResolvedValue([]);
  mocks.get.mockResolvedValue(RECORD);
  mocks.revisions.mockResolvedValue([]);
  mocks.save.mockResolvedValue({ id: ID, templateKey: LEAD.key, version: 1, created: true });
});

describe("Template Studio registry routes", () => {
  it("requires a platform admin to read and lets any admin list", async () => {
    mocks.requirePlatformAdmin.mockResolvedValueOnce({
      session: null,
      error: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    });
    expect((await GET(request("/api/platform/template-studio"))).status).toBe(401);
    expect(mocks.list).not.toHaveBeenCalled();

    mocks.list.mockResolvedValue([RECORD]);
    const res = await GET(request("/api/platform/template-studio"));
    expect(res.status).toBe(200);
    expect((await res.json()).templates).toHaveLength(1);
  });

  it("denies saves without edit capability and rejects invalid templates before storage", async () => {
    mocks.requirePlatformCapability.mockResolvedValueOnce(DENIED);
    expect((await POST(jsonRequest("/api/platform/template-studio", { template: LEAD }))).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();

    const bad = await POST(jsonRequest("/api/platform/template-studio", { template: { ...LEAD, key: "crm.unknown" } }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("unknown_template_key");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves validated input as the signed-in admin and leaves auditing to the service transaction", async () => {
    const res = await POST(jsonRequest("/api/platform/template-studio", { template: LEAD, expectedVersion: 1 }));
    expect(res.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ templateKey: LEAD.key, template: expect.objectContaining({ key: LEAD.key }) }),
      "admin-1",
      1,
    );
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("allows omitted expectedVersion only for create and rejects malformed tokens", async () => {
    const created = await POST(jsonRequest("/api/platform/template-studio", { template: LEAD }));
    expect(created.status).toBe(200);
    expect(mocks.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ templateKey: LEAD.key }),
      "admin-1",
      undefined,
    );

    mocks.save.mockClear();
    for (const expectedVersion of [null, 0, -1, "1", 1.5]) {
      const res = await POST(
        jsonRequest("/api/platform/template-studio", { template: LEAD, expectedVersion }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("bad_request");
    }
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("maps a stale or missing-token update to 409 and returns detail history on GET one", async () => {
    mocks.save.mockRejectedValueOnce(new StudioServiceError("version_conflict"));
    const conflict = await POST(jsonRequest("/api/platform/template-studio", { template: LEAD, expectedVersion: 1 }));
    expect(conflict.status).toBe(409);
    expect(mocks.audit).not.toHaveBeenCalled();

    mocks.save.mockRejectedValueOnce(new StudioServiceError("version_conflict"));
    const missing = await POST(jsonRequest("/api/platform/template-studio", { template: LEAD }));
    expect(missing.status).toBe(409);
    expect((await missing.json()).error).toBe("version_conflict");

    mocks.revisions.mockResolvedValue([{ version: 2, template: LEAD, createdBy: "a", createdAt: "x", publishedAt: null, live: false }]);
    const detail = await GET_ONE(request(`/api/platform/template-studio/${LEAD.key}`), ctx(LEAD.key));
    expect(detail.status).toBe(200);
    expect((await detail.json()).revisions).toHaveLength(1);
  });
});

describe("Template Studio lifecycle routes", () => {
  it("requires publish capability and recent auth before publishing", async () => {
    mocks.requirePlatformCapability.mockResolvedValueOnce(DENIED);
    expect((await ACT(jsonRequest("/x", { action: "publish", version: 2 }), ctx(LEAD.key))).status).toBe(403);
    expect(mocks.publish).not.toHaveBeenCalled();

    mocks.requireRecentAuth.mockReturnValueOnce(
      new Response(JSON.stringify({ error: "recent_auth_required" }), { status: 403 }),
    );
    const stale = await ACT(jsonRequest("/x", { action: "publish", version: 2 }), ctx(LEAD.key));
    expect(stale.status).toBe(403);
    expect((await stale.json()).error).toBe("recent_auth_required");
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("publishes, rolls back and archives with exact working-copy tokens and service-owned audit", async () => {
    mocks.publish.mockResolvedValue({ ...RECORD, status: "published", publishedVersion: 2 });
    const published = await ACT(jsonRequest("/x", { action: "publish", version: 2 }), ctx(LEAD.key));
    expect(published.status).toBe(200);
    expect(mocks.publish).toHaveBeenCalledWith(LEAD.key, "admin-1", 2);
    expect(mocks.audit).not.toHaveBeenCalled();

    mocks.rollback.mockResolvedValue({ ...RECORD, status: "published", publishedVersion: 3, version: 3 });
    const rolled = await ACT(
      jsonRequest("/x", { action: "rollback", toVersion: 1, version: 2 }),
      ctx(LEAD.key),
    );
    expect(rolled.status).toBe(200);
    expect(mocks.rollback).toHaveBeenCalledWith(LEAD.key, 1, "admin-1", 2);
    expect(mocks.audit).not.toHaveBeenCalled();

    const badRollback = await ACT(
      jsonRequest("/x", { action: "rollback", toVersion: "1", version: 2 }),
      ctx(LEAD.key),
    );
    expect(badRollback.status).toBe(400);
    expect(mocks.rollback).toHaveBeenCalledTimes(1);
    const missingRollbackVersion = await ACT(
      jsonRequest("/x", { action: "rollback", toVersion: 1 }),
      ctx(LEAD.key),
    );
    expect(missingRollbackVersion.status).toBe(400);
    const malformedRollbackVersion = await ACT(
      jsonRequest("/x", { action: "rollback", toVersion: 1, version: "2" }),
      ctx(LEAD.key),
    );
    expect(malformedRollbackVersion.status).toBe(400);
    expect(mocks.rollback).toHaveBeenCalledTimes(1);

    mocks.archive.mockResolvedValue({ ...RECORD, status: "archived" });
    const archived = await ACT(jsonRequest("/x", { action: "archive" }), ctx(LEAD.key));
    expect(archived.status).toBe(200);
    expect(mocks.archive).toHaveBeenCalledWith(LEAD.key, "admin-1");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects missing or malformed publish versions before recent-auth or mutation", async () => {
    for (const body of [
      { action: "publish" },
      { action: "publish", version: null },
      { action: "publish", version: 0 },
      { action: "publish", version: "2" },
      { action: "publish", version: 1.5 },
    ]) {
      const res = await ACT(jsonRequest("/x", body), ctx(LEAD.key));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("bad_request");
    }
    expect(mocks.requireRecentAuth).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("returns 409 for stale publish or rollback tokens without audit", async () => {
    mocks.publish.mockRejectedValueOnce(new StudioServiceError("version_conflict"));
    const stalePublish = await ACT(
      jsonRequest("/x", { action: "publish", version: 1 }),
      ctx(LEAD.key),
    );
    expect(stalePublish.status).toBe(409);
    expect(mocks.publish).toHaveBeenCalledWith(LEAD.key, "admin-1", 1);

    mocks.rollback.mockRejectedValueOnce(new StudioServiceError("version_conflict"));
    const staleRollback = await ACT(
      jsonRequest("/x", { action: "rollback", toVersion: 1, version: 1 }),
      ctx(LEAD.key),
    );
    expect(staleRollback.status).toBe(409);
    expect(mocks.rollback).toHaveBeenCalledWith(LEAD.key, 1, "admin-1", 1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects unknown actions without mutation", async () => {
    const res = await ACT(jsonRequest("/x", { action: "execute" }), ctx(LEAD.key));
    expect(res.status).toBe(400);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.rollback).not.toHaveBeenCalled();
    expect(mocks.archive).not.toHaveBeenCalled();
  });
});

describe("Template Studio preview route", () => {
  it("requires an admin and never calls registry mutations", async () => {
    mocks.requirePlatformAdmin.mockResolvedValueOnce({
      session: null,
      error: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    });
    expect((await PREVIEW(jsonRequest("/api/platform/template-studio/preview", { template: LEAD }))).status).toBe(401);

    const res = await PREVIEW(jsonRequest("/api/platform/template-studio/preview", { template: LEAD }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.publishable).toBe(true);
    expect(body.rows.length).toBeGreaterThan(8);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("rejects malformed previews with 400", async () => {
    const res = await PREVIEW(jsonRequest("/api/platform/template-studio/preview", { template: { key: LEAD.key } }));
    expect(res.status).toBe(400);
  });
});
