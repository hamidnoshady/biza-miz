import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import * as auth from "@/lib/auth";
import * as setupState from "@/lib/setup-state";
import * as draftService from "@/lib/setup-draft-service";
import * as setupApps from "@/lib/setup-apps-service";
import { DELETE, GET, PUT } from "./route";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
  };
});

vi.mock("@/lib/setup-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-state")>();
  return {
    ...actual,
    requireManager: vi.fn(),
    requireSetupStepForIndustry: vi.fn(),
    isSetupComplete: vi.fn(),
  };
});

vi.mock("@/lib/setup-draft-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-draft-service")>();
  return {
    ...actual,
    getSetupDraft: vi.fn(),
    applySetupDraftPatch: vi.fn(),
    deleteSetupDraft: vi.fn(),
  };
});

vi.mock("@/lib/setup-apps-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-apps-service")>();
  return {
    ...actual,
    getSetupAppCatalog: vi.fn(async () => ({
      cards: [{ key: "crm", label: "CRM", selectable: true }],
    })),
  };
});

const SESSION = { businessId: "biz-1", sub: "user-1", role: "owner" };
const DRAFT = {
  step: "business",
  revision: 2,
  values: { businessName: "کافه" },
  fieldMeta: {},
  updatedAt: null,
  updatedBy: null,
};

function request(
  url: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
): NextRequest {
  return new NextRequest(`http://localhost:3000${url}`, init);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(setupState.requireManager).mockResolvedValue({ session: SESSION, error: null } as never);
  vi.mocked(setupState.requireSetupStepForIndustry).mockResolvedValue(null);
  vi.mocked(setupState.isSetupComplete).mockResolvedValue(false);
  vi.mocked(draftService.getSetupDraft).mockResolvedValue(DRAFT as never);
  vi.mocked(draftService.applySetupDraftPatch).mockResolvedValue({
    ok: true,
    draft: { ...DRAFT, revision: 3 },
    accepted: { businessName: "کافه" },
    rejected: [],
    needsReview: [],
  } as never);
});

describe("GET /api/setup/draft", () => {
  it("requires authentication/authorization from requireManager", async () => {
    vi.mocked(setupState.requireManager).mockResolvedValue({
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    } as never);
    const response = await GET(request("/api/setup/draft?step=business"));
    expect(response.status).toBe(403);
    expect(draftService.getSetupDraft).not.toHaveBeenCalled();
  });

  it("rejects an unknown step and a step outside the business industry", async () => {
    let response = await GET(request("/api/setup/draft?step=not_a_step"));
    expect(response.status).toBe(400);

    vi.mocked(setupState.requireSetupStepForIndustry).mockResolvedValueOnce(
      NextResponse.json({ error: "step_not_in_industry" }, { status: 403 }),
    );
    response = await GET(request("/api/setup/draft?step=costing"));
    expect(response.status).toBe(403);
  });

  it("returns the persisted draft for the caller's tenant", async () => {
    const response = await GET(request("/api/setup/draft?step=business"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: DRAFT });
    expect(draftService.getSetupDraft).toHaveBeenCalledWith("biz-1", "business");
  });
});

describe("PUT /api/setup/draft", () => {
  it("writes a manual patch and clamps a client-claimed AI source to manual", async () => {
    const response = await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({
          step: "business",
          expectedRevision: 2,
          patch: { businessName: "کافه" },
          source: "ai",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(draftService.applySetupDraftPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz-1",
        step: "business",
        expectedRevision: 2,
        source: "manual",
        actorUserId: "user-1",
      }),
    );
  });

  it("returns 409 with the newer draft on a revision conflict", async () => {
    vi.mocked(draftService.applySetupDraftPatch).mockResolvedValueOnce({
      ok: false,
      conflict: true,
      draft: { ...DRAFT, revision: 5 },
    } as never);
    const response = await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({ step: "business", expectedRevision: 2, patch: { businessName: "x" } }),
      }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "draft_conflict",
      draft: { revision: 5 },
    });
  });

  it("rejects a malformed patch or negative revision before touching the service", async () => {
    let response = await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({ step: "business", expectedRevision: -1, patch: {} }),
      }),
    );
    expect(response.status).toBe(400);
    response = await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({ step: "business", expectedRevision: 1, patch: ["x"] }),
      }),
    );
    expect(response.status).toBe(400);
    expect(draftService.applySetupDraftPatch).not.toHaveBeenCalled();
  });

  it("validates the apps selection against the live catalog allow-list", async () => {
    await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({ step: "apps", expectedRevision: 0, patch: { selectedApps: ["crm"] } }),
      }),
    );
    expect(setupApps.getSetupAppCatalog).toHaveBeenCalledWith("biz-1");
    expect(draftService.applySetupDraftPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        step: "apps",
        context: expect.objectContaining({
          optionOverrides: { apps: [{ value: "crm", label: "CRM" }] },
        }),
      }),
    );
  });

  it("refuses draft edits after setup is complete", async () => {
    vi.mocked(setupState.isSetupComplete).mockResolvedValueOnce(true);
    const response = await PUT(
      request("/api/setup/draft", {
        method: "PUT",
        body: JSON.stringify({ step: "business", expectedRevision: 0, patch: { businessName: "x" } }),
      }),
    );
    expect(response.status).toBe(409);
  });
});

describe("DELETE /api/setup/draft", () => {
  it("clears the draft for an authorized tenant step", async () => {
    const response = await DELETE(request("/api/setup/draft?step=business", { method: "DELETE" }));
    expect(response.status).toBe(200);
    expect(draftService.deleteSetupDraft).toHaveBeenCalledWith("biz-1", "business");
  });

  it("rejects an unknown step", async () => {
    const response = await DELETE(request("/api/setup/draft?step=nope", { method: "DELETE" }));
    expect(response.status).toBe(400);
    expect(draftService.deleteSetupDraft).not.toHaveBeenCalled();
  });
});
