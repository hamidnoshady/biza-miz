import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, sessionCookieOptions, signSession, type Role } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { createSession } from "@/lib/employee-service";
import { resolveDeviceId } from "@/lib/device-service";
import { TeamError } from "@/lib/team-service";
import {
  STAFF_INVITE_COOKIE,
  completeStaffInviteEnrollment,
  readStaffInviteContinuation,
  staffInviteContinuationCookieOptions,
  type StaffInviteContinuationMember,
} from "@/lib/staff-invitation-service";
import {
  filterActiveMfaEnrolments,
  getAccountMfaEnrolments,
  getMfaGracePeriod,
  signMfaPendingToken,
} from "@/lib/mfa-service";
import {
  distinctSecondFactorMethods,
  enrolmentRequirement,
  mfaAppliesToRole,
  shouldChallengeMfaOnLogin,
} from "@/lib/mfa";
import { getMfaPolicy } from "@/lib/mfa-policy";
import { countRemainingRecoveryCodes } from "@/lib/mfa-recovery";

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

function clearContinuation(res: NextResponse): void {
  res.cookies.set(STAFF_INVITE_COOKIE, "", {
    ...staffInviteContinuationCookieOptions(),
    maxAge: 0,
  });
}

async function mintSession(
  member: StaffInviteContinuationMember,
  request: NextRequest,
): Promise<NextResponse> {
  const deviceLabel = request.headers.get("user-agent")?.slice(0, 120) ?? "staff invitation";
  const { session: employeeSession } = await createSession(
    member.userId,
    member.businessId,
    {
      locationId: member.locationId,
      deviceLabel,
      deviceId: await resolveDeviceId(undefined, member.businessId),
      loginMethod: "invitation",
      userAgent: request.headers.get("user-agent"),
    },
  );
  const sessionToken = await signSession({
    sub: member.userId,
    role: member.role,
    businessId: member.businessId,
    businessSlug: member.businessSlug,
    businessSubdomain: member.businessSubdomain,
    locationId: member.locationId,
    fullName: member.fullName,
    platformUserId: member.platformUserId,
    mfaVerified: false,
    recentAuthAt: Math.floor(Date.now() / 1000),
    employeeSessionId: employeeSession.id,
  });
  const res = noStore(
    NextResponse.json({
      ok: true,
      next: "/dashboard",
      role: member.role,
    }),
  );
  res.cookies.set(SESSION_COOKIE, sessionToken, sessionCookieOptions());
  return res;
}

/**
 * Issue #1581 — finish enrollment after the phone was proven: the member sets
 * their own PIN (PIN roles) or strong password (privileged roles). Privileged
 * roles keep the existing MFA ceremony; a PIN is never accepted for them.
 */
export async function POST(request: NextRequest) {
  let body: {
    pin?: unknown;
    pinConfirm?: unknown;
    password?: unknown;
    passwordConfirm?: unknown;
    currentPassword?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return noStore(NextResponse.json({ error: "bad_request" }, { status: 400 }));
  }

  const continuation = request.cookies.get(STAFF_INVITE_COOKIE)?.value;
  const member = await readStaffInviteContinuation(continuation);
  if (!member) {
    return noStore(NextResponse.json({ error: "invalid_session" }, { status: 401 }));
  }

  try {
    await completeStaffInviteEnrollment(member, {
      pin: typeof body.pin === "string" ? body.pin : null,
      pinConfirm: typeof body.pinConfirm === "string" ? body.pinConfirm : null,
      password: typeof body.password === "string" ? body.password : null,
      passwordConfirm:
        typeof body.passwordConfirm === "string" ? body.passwordConfirm : null,
      currentPassword:
        typeof body.currentPassword === "string" ? body.currentPassword : null,
    });
  } catch (err) {
    if (err instanceof TeamError) {
      return noStore(
        NextResponse.json({ error: err.message }, { status: err.status }),
      );
    }
    throw err;
  }

  if (member.role === "owner" || member.role === "admin" || member.role === "manager" || member.role === "accountant") {
    const mfa = await withTenant(member.businessId, async () => {
      const policy = await getMfaPolicy(member.businessId);
      const requiresMfa = mfaAppliesToRole(member.role, policy);
      const enrolments = filterActiveMfaEnrolments(
        await getAccountMfaEnrolments("platform_user", member.platformUserId),
      );
      if (!requiresMfa && enrolments.length === 0) return null;
      const graceUntil = await getMfaGracePeriod("platform_user", member.platformUserId);
      const requirement = enrolmentRequirement({
        hasPrimary: enrolments.length > 0,
        graceUntil,
        hasGraceRecord: graceUntil !== null,
        role: member.role as Role,
      });
      if (
        !shouldChallengeMfaOnLogin({
          hasConfirmedEnrolment: enrolments.length > 0,
          appliesToRole: requiresMfa,
          requirement,
        })
      ) {
        return null;
      }
      // SMS was the primary proof for this invitation; use a distinct factor.
      const methods = distinctSecondFactorMethods(enrolments, "password").filter(
        (method) => method !== "sms_otp",
      );
      const remainingRecoveryCodes = await countRemainingRecoveryCodes(
        "platform_user",
        member.platformUserId,
      );
      const mfaToken = await signMfaPendingToken({
        sub: member.platformUserId,
        method: methods[0] ?? null,
        authRealm: "tenant_password",
        businessId: member.businessId,
        primaryAuth: "password",
        invitationId: member.invitationId,
      });
      return { mfaToken, methods, remainingRecoveryCodes, requirement };
    });

    if (mfa) {
      const res = noStore(
        NextResponse.json({
          ok: false,
          mfaRequired: true,
          mfaState: mfa.requirement,
          mfaToken: mfa.mfaToken,
          mfaMethod: mfa.methods[0] ?? null,
          availableMethods: mfa.methods,
          remainingRecoveryCodes: mfa.remainingRecoveryCodes,
          businessId: member.businessId,
        }),
      );
      clearContinuation(res);
      return res;
    }
  }

  const res = await mintSession(member, request);
  clearContinuation(res);
  return res;
}
