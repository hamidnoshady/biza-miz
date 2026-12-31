import { requirePermission } from "@/lib/auth";
import { denialResponse } from "@/lib/authorize";
import { canViewCrmSection } from "@/lib/crm-permissions";
import type { Permission } from "@/lib/permissions";

/** Enforce both the action and the page's management-tier inbox access. */
export async function requireInboxPermission(permission: Permission): ReturnType<typeof requirePermission> {
  const access = await requirePermission(permission);
  if (access.error) return access;
  if (!canViewCrmSection(access.membership.permissions, "inbox")) {
    return { session: null, error: denialResponse({ ok: false, code: "MISSING_PERMISSION", status: 403 }) };
  }
  return access;
}
