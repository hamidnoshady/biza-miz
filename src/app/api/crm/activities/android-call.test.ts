import { beforeEach, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { createActivity } from "@/lib/crm-service";
import { POST } from "./route";

vi.mock("@/lib/auth", () => ({ requirePermission: vi.fn(), withTenantScope: (fn: unknown) => fn }));
vi.mock("@/lib/crm-service", () => ({ createActivity: vi.fn(), listActivities: vi.fn() }));
vi.mock("@/lib/business-day-service", () => ({ businessDayContext: vi.fn() }));
vi.mock("@/lib/crm-ownership", () => ({ listAssignableMembers: vi.fn() }));

const session = { businessId: "tenant-a", sub: "member-a", employeeSessionId: "login-a", nativeDeviceId: "device-a", nativeDeviceGeneration: 2 };
const androidCall = { businessId: session.businessId, userId: session.sub, sessionId: session.employeeSessionId, deviceId: session.nativeDeviceId, generation: session.nativeDeviceGeneration };
function submit() {
  return POST({ json: async () => ({ kind: "call", subject: "Synthetic call", androidCall }) } as unknown as NextRequest);
}

beforeEach(() => { vi.clearAllMocks(); });

it.each([{ businessId: "tenant-b" }, { sub: "member-b" }, { employeeSessionId: "login-b" }, { nativeDeviceId: null }, { nativeDeviceGeneration: 3 }])(
  "refuses a confirmed native call if the cookie switched before submission (%j)", async (change) => {
    vi.mocked(requirePermission).mockResolvedValue({ session: { ...session, ...change }, error: null } as never);
    expect((await submit()).status).toBe(403);
    expect(createActivity).not.toHaveBeenCalled();
  },
);

it("allows explicit confirmation for the same registered member without persisting bridge metadata", async () => {
  vi.mocked(requirePermission).mockResolvedValue({ session, error: null } as never);
  expect((await submit()).status).toBe(201);
  expect(createActivity).toHaveBeenCalledOnce();
  expect(vi.mocked(createActivity).mock.calls[0]?.[1]).not.toHaveProperty("androidCall");
});
