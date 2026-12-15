/**
 * Issue #1005 — the rehire route's contract.
 *
 * The service ceremony owns the identity/branch/grant rules; this pins the
 * route surface around it: both permission gates, server-derived tenant and
 * actor ids, validation that never reaches the service, the recovery-link
 * response shape, and actionable Persian refusals passed through verbatim.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as auth from "@/lib/auth";
import * as teamService from "@/lib/team-service";
import { PERMISSIONS } from "@/lib/permissions";
import { lockoutMessage } from "@/lib/team";
import type { Role } from "@/lib/auth";
import { POST } from "./route";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<Response>) => handler,
  };
});

vi.mock("@/lib/team-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team-service")>();
  return {
    ...actual,
    rehireMembership: vi.fn(),
  };
});

const ACTOR_ID = "actor-1";
const TARGET_ID = "target-1";
const session = { businessId: "biz-1", sub: ACTOR_ID, role: "owner" as Role };

function actingWith(permissions: readonly string[]) {
  vi.mocked(auth.requirePermission).mockImplementation((async (permission: string) => {
    if (permissions.includes(permission)) return { session, error: null };
    return {
      session: null,
      error: {
        status: 403,
        json: async () => ({ error: "forbidden", code: "MISSING_PERMISSION", permission }),
      },
    };
  }) as never);
}

async function post(body: unknown, targetId = TARGET_ID, origin = "https://acme.bizamiz.test") {
  const res = await POST(
    new NextRequest(`${origin}/api/team/${targetId}/rehire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: targetId }) } as never,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  actingWith([PERMISSIONS.teamManage, PERMISSIONS.teamPermissionsManage]);
  vi.mocked(teamService.rehireMembership).mockResolvedValue({ status: "rehired" });
});

describe("POST /api/team/[id]/rehire — permission gates", () => {
  it("requires team.manage before doing anything", async () => {
    actingWith([PERMISSIONS.teamPermissionsManage]);
    const res = await post({ reason: "دلیل کافی برای بازگشت" });
    expect(res.status).toBe(403);
    expect(teamService.rehireMembership).not.toHaveBeenCalled();
  });

  it("requires team.permissions.manage because a rehire re-grants access", async () => {
    actingWith([PERMISSIONS.teamManage]);
    const res = await post({ reason: "دلیل کافی برای بازگشت" });
    expect(res.status).toBe(403);
    expect(teamService.rehireMembership).not.toHaveBeenCalled();
  });
});

describe("POST /api/team/[id]/rehire — server-derived identity", () => {
  it("passes the session business/actor and the email to the ceremony", async () => {
    const res = await post({
      email: "returning@example.com",
      locationScope: "selected",
      locationIds: ["loc-1"],
      reason: "بازگشت دوباره با ایمیل",
      businessId: "attacker-biz",
      actorId: "attacker-actor",
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(teamService.rehireMembership).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz-1",
        actorId: ACTOR_ID,
        userId: TARGET_ID,
        email: "returning@example.com",
        locationScope: "selected",
        locationIds: ["loc-1"],
      }),
    );
  });

  it("returns a one-time recovery link built from this request's origin", async () => {
    vi.mocked(teamService.rehireMembership).mockResolvedValue({
      status: "recovery_invited",
      recovery: { token: "tok_abc", invitationId: "inv-1", email: "new@example.com" },
    });
    const res = await post({ email: "new@example.com", reason: "بازگشت با ایمیل تازه" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      recovery: { url: "https://acme.bizamiz.test/invite/tok_abc", email: "new@example.com" },
    });
  });
});

describe("POST /api/team/[id]/rehire — refusals", () => {
  it("refuses malformed location scopes before calling the service", async () => {
    const bad = await post({ locationScope: "everywhere" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_location_scope");
    const empty = await post({ locationScope: "selected", locationIds: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("selected_locations_required");
    expect(teamService.rehireMembership).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_request");
  });

  it("passes the service's Persian reason through verbatim", async () => {
    vi.mocked(teamService.rehireMembership).mockRejectedValue(
      new teamService.TeamError(
        "email_required",
        409,
        "این عضو ایمیل ثبت‌شده ندارد؛ برای بازگشت به کار ایمیل او را وارد کنید تا لینک تأیید هویت ساخته شود.",
      ),
    );
    const res = await post({ reason: "بازگشت بدون ایمیل" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("email_required");
    expect(res.body.reason).toContain("ایمیل");
  });

  it("keeps the last-owner lockout message on the rehire refusal", async () => {
    vi.mocked(teamService.rehireMembership).mockRejectedValue(
      new teamService.TeamError("last_owner", 409),
    );
    const res = await post({ reason: "بازگشت مالک آخر" });
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe(lockoutMessage("last_owner"));
  });

  it("answers a cross-tenant or unknown member as not_found from the service", async () => {
    vi.mocked(teamService.rehireMembership).mockRejectedValue(
      new teamService.TeamError("not_found", 404),
    );
    const res = await post({ reason: "بازگشت عضو ناموجود" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
});
