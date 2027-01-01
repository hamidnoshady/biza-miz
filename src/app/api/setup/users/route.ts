import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { markStepDone } from "@/lib/settings";
import { requireManager } from "@/lib/setup-state";
import { withTenantScope } from "@/lib/auth";
import { TeamError } from "@/lib/team-service";
import { sanitizeOverrides } from "@/lib/team";
import {
  grantRefusalMessage,
  loadCustomRole,
  membershipGrantRefusal,
  projectGrantedPermissions,
  resolveMembershipAuthority,
} from "@/lib/membership-authority";
import { maskStaffPhone } from "@/lib/staff-invitation";
import {
  createStaffInvitation,
  getStaffSmsStatus,
  listStaffInvitations,
  staffRoleCatalogForBusiness,
} from "@/lib/staff-invitation-service";
import type { Role } from "@/lib/auth";

/** Roles & initial users (owner already exists from bootstrap/seed). Optional step. */
export const GET = withTenantScope(async () => {
  const { session, error } = await requireManager();
  if (error) return error;

  const [{ rows: users }, { rows: locations }, invitations, catalog, sms] =
    await Promise.all([
      query<{
        id: string;
        role: Role;
        full_name: string;
        phone_e164: string | null;
        is_active: boolean;
        has_pin: boolean;
      }>(
        `SELECT u.id, u.role, u.full_name, u.phone_e164, u.is_active,
                (u.pin_hash IS NOT NULL OR EXISTS (
                  SELECT 1 FROM employee_credentials ec
                   WHERE ec.employee_id = u.id AND ec.business_id = u.business_id AND ec.credential_type = 'pin'
                     AND ec.status = 'active'
                )) AS has_pin
           FROM users u WHERE u.business_id = $1
          ORDER BY u.created_at`,
        [session.businessId],
      ),
      query<{ id: string; name: string }>(
        `SELECT id, name FROM locations
          WHERE business_id = $1 AND is_active
          ORDER BY created_at`,
        [session.businessId],
      ),
      listStaffInvitations(session.businessId),
      staffRoleCatalogForBusiness(session.businessId),
      getStaffSmsStatus().catch(() => ({ ready: false, configured: false })),
    ]);

  return NextResponse.json({
    users: users.map((u) => ({
      id: u.id,
      role: u.role,
      full_name: u.full_name,
      phone: u.phone_e164 ? maskStaffPhone(u.phone_e164) : null,
      is_active: u.is_active,
      has_pin: u.has_pin,
      status: u.is_active ? "active" : "inactive",
    })),
    invitations,
    locations,
    catalog,
    sms,
  });
});

/**
 * Saves a phone-first staff invitation during setup (issue #1581).
 *
 * Nothing owner-typed becomes a credential: the person receives a short-lived
 * single-use SMS link, proves the number, then sets their own PIN or password.
 * The token is only ever inside the SMS, never in this response.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireManager();
  if (error) return error;

  let body: {
    role?: Role;
    fullName?: string;
    phone?: string;
    locationId?: string | null;
    permissions?: unknown;
    customRoleId?: string | null;
    reason?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const role = body.role;
  if (!role) return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  if (!body.fullName?.trim()) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  if (!body.phone?.trim()) {
    return NextResponse.json({ error: "invalid_phone" }, { status: 400 });
  }

  if (body.customRoleId !== undefined && body.customRoleId !== null) {
    if (body.customRoleId === "") body.customRoleId = null;
    else if (
      typeof body.customRoleId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        body.customRoleId,
      )
    ) {
      return NextResponse.json({ error: "invalid_custom_role" }, { status: 400 });
    }
  }

  const actor = await resolveMembershipAuthority(session.businessId, session.sub);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const overrides = sanitizeOverrides(body.permissions);
  const customRole = body.customRoleId
    ? await loadCustomRole(session.businessId, body.customRoleId)
    : null;
  if (body.customRoleId && !customRole) {
    return NextResponse.json({ error: "custom_role_not_found" }, { status: 400 });
  }
  const refusal = membershipGrantRefusal({
    actor,
    nextRole: role,
    nextPermissions: projectGrantedPermissions({
      role,
      overrides,
      customRolePermissions: customRole?.permissions ?? null,
    }),
    customRole,
    isSelf: false,
    isCreation: true,
    roleChanges: true,
    changesAccess: true,
  });
  if (refusal) {
    return NextResponse.json(
      { error: refusal, message: grantRefusalMessage(refusal) },
      { status: 403 },
    );
  }

  try {
    const created = await createStaffInvitation({
      businessId: session.businessId,
      role,
      fullName: body.fullName,
      phone: body.phone,
      locationId: body.locationId || null,
      origin: request.nextUrl.origin,
      actorId: session.sub,
      overrides,
      customRoleId: body.customRoleId ?? null,
      reason: body.reason,
    });
    const progress = await markStepDone(session.businessId, "users");
    return NextResponse.json(
      {
        ok: true,
        invitationId: created.invitationId,
        status: created.status,
        maskedPhone: created.maskedPhone,
        ttlMinutes: created.ttlMinutes,
        delivery: created.delivery,
        progress,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof TeamError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
