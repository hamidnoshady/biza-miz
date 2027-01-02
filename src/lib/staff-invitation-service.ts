/**
 * Issue #1581 / ESH-228 — phone-first staff invitations, server side.
 *
 * The owner saves a pending invitation carrying a canonical mobile number,
 * name, role and optional branch. Nothing about the person's credentials is
 * ever entered or stored by the owner:
 *
 *   owner saves invitation
 *     → short-lived single-use SMS link (only its salted hash is stored)
 *     → invitee proves the intended mobile with a purpose-bound OTP
 *     → canonical identity is created/reused by verified phone
 *     → membership lands via the existing invitation acceptance service
 *     → invitee sets their own PIN (PIN roles) or password (privileged roles)
 *
 * SMS provider absence/failure is reported truthfully and never claims a link
 * was delivered. The invitation stays recoverable (pending / delivery_failed)
 * so the owner can resend once delivery is configured.
 */
import { EncryptJWT, jwtDecrypt } from "jose";
import { createHash } from "node:crypto";
import { getPool, query, withoutTenantScope, withoutTenantScopeTransaction } from "./db";
import { getRealmSecret } from "./jwt-secret";
import { getBusinessIndustry } from "./industry-guard";
import { readDeploymentProfile } from "./deployment-mode";
import { staffRoleCatalog, type StaffRoleCatalog } from "./staff-roles";
import { getSetting, SETTING_KEYS } from "./settings";
import { normalizeSelectedApps } from "./setup-apps";
import { industryProfile } from "./industry-profile";
import {
  buildStaffInviteSms,
  generateStaffInviteToken,
  isStaffInviteToken,
  parseStaffInviteToken,
  staffInvitationExpiry,
  staffInvitationStatus,
  staffInvitationTtlMinutes,
  staffInviteUrl,
  staffSmsReadiness,
  verifyStaffInviteToken,
  maskStaffPhone,
  STAFF_INVITE_OTP_PURPOSE,
  STAFF_INVITE_OTP_SUBJECT_REALM,
  type StaffInvitationDeliveryStatus,
  type StaffInvitationStatus,
} from "./staff-invitation";
import { isPinRole, isPasswordRole } from "./roles";
import type { Role } from "./auth-edge";
import {
  TeamError,
  completeInvitationAcceptance,
  revokeInvitation,
  setPassword,
  setPin,
  verifyPassword,
} from "./team-service";
import { validatePasswordStrength } from "./password-reset";
import {
  consumeAllChallenges,
  issueOtpChallenge,
  normalizeOtpCode,
  redeemOtpChallengeOnClient,
} from "./otp-challenge";
import { checkPhoneOtpRateLimit, maskPhoneE164 } from "./phone-otp";
import { preparePhoneClaim, createVerifiedPersonalIdentity } from "./iam/global-identity-service";
import { resolveSmsProvider, type SmsProviderHandle } from "./sms-config";
import { KavenegarError, KavenegarProvider } from "./sms-kavenegar";
import { SmsNotConfiguredError } from "./sms";
import { recordSecurityAudit } from "./security-audit";
import { toLatinDigits } from "./digits";
import { validateAccessChangeReason } from "./membership-authority";
import type { PermissionOverrides } from "./permissions";

/** Configurable lifetime: default 15 minutes, env override, clamped. */
export function staffInviteTtlFromEnv(): number {
  return staffInvitationTtlMinutes(process.env.STAFF_INVITATION_TTL_MINUTES);
}

export async function staffRoleCatalogForBusiness(
  businessId: string,
): Promise<StaffRoleCatalog> {
  const [industry, selectedRaw] = await Promise.all([
    getBusinessIndustry(businessId),
    getSetting<unknown>(businessId, SETTING_KEYS.setupSelectedApps).catch(() => null),
  ]);
  const selectedApps = selectedRaw == null ? null : normalizeSelectedApps(selectedRaw);
  // The operations roles live inside the Accounting app (its POS/orders/floor
  // modules). When the owner deselected that app in setup, those modules are
  // not available to the business and the catalogue must not offer them.
  const accountingSelected = selectedApps === null || selectedApps.includes("accounting");
  const profileModules = industry ? industryProfile(industry).modules : [];
  const modules = accountingSelected
    ? profileModules
    : profileModules.filter(
        (module) => module !== "pos" && module !== "orders" && module !== "waiter" && module !== "kitchen",
      );
  return staffRoleCatalog({ industry, modules });
}

export async function getStaffSmsStatus(): Promise<{
  ready: boolean;
  configured: boolean;
}> {
  const handle = await resolveSmsProvider();
  // Kavenegar's plain-text endpoint (the one carrying the invitation link)
  // needs a sender line as well as an API key; without it the send is a 413
  // and the honest pre-save answer is sms_not_configured, not "ready".
  const senderReady =
    !(handle.provider instanceof KavenegarProvider) ||
    Boolean(process.env.KAVENEGAR_SENDER?.trim());
  return {
    ready:
      staffSmsReadiness({
        configured: handle.configured && senderReady,
        hasSendText: typeof handle.provider.sendText === "function",
      }) === "send",
    configured: handle.configured,
  };
}

export type StaffSmsSendOutcome =
  | { outcome: "sent" }
  | { outcome: "sms_not_configured" }
  | { outcome: "delivery_failed"; error: string };

/**
 * Dispatch one plain-text staff invitation through the resolved provider.
 *
 * The caller records the returned outcome on the invitation row. Deliberately
 * pure with respect to the database so unit tests can drive every branch with
 * a mock provider (no real SMS is ever sent in tests).
 */
export async function sendStaffInviteSms(input: {
  provider: SmsProviderHandle;
  phoneE164: string;
  message: string;
}): Promise<StaffSmsSendOutcome> {
  const ready = staffSmsReadiness({
    configured: input.provider.configured,
    hasSendText: typeof input.provider.provider.sendText === "function",
  });
  if (ready !== "send") return { outcome: "sms_not_configured" };
  try {
    await input.provider.provider.sendText!(input.phoneE164, input.message);
    return { outcome: "sent" };
  } catch (err) {
    if (
      err instanceof SmsNotConfiguredError ||
      (err instanceof Error && err.message === "sms_not_configured") ||
      (err instanceof KavenegarError && err.status === 413)
    ) {
      // Missing plain-text sender configuration is a configuration gap, not a
      // transient delivery fault: keep the invitation recoverable as
      // sms_not_configured so the owner is told exactly what to fix.
      return { outcome: "sms_not_configured" };
    }
    const code =
      err instanceof KavenegarError
        ? `kavenegar_${err.status ?? "unknown"}`
        : "sms_dispatch_failed";
    return { outcome: "delivery_failed", error: code };
  }
}

export interface CreateStaffInvitationInput {
  businessId: string;
  role: Role;
  fullName: string;
  phone: string;
  locationId?: string | null;
  origin: string;
  actorId: string;
  overrides?: PermissionOverrides;
  customRoleId?: string | null;
  reason?: string;
}

export interface StaffInvitationDeliveryResult {
  status: StaffInvitationStatus;
  maskedPhone: string;
  ttlMinutes: number;
  delivery: StaffSmsSendOutcome;
}

export interface CreatedStaffInvitation extends StaffInvitationDeliveryResult {
  invitationId: string;
}

interface InvitationTokenRow extends Record<string, unknown> {
  id: string;
  business_id: string;
  business_name?: string;
  role: Role;
  full_name: string;
  channel: string;
  phone_e164: string | null;
  token_hash: string;
  token_salt: string | null;
  delivery_status: StaffInvitationDeliveryStatus;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

function fullNameOrThrow(raw: string | null | undefined): string {
  const fullName = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!fullName || fullName.length > 200) throw new TeamError("missing_fields", 400);
  return fullName;
}

function phoneOrThrow(raw: string | null | undefined): string {
  const prepared = preparePhoneClaim(raw);
  if (!prepared.ok) throw new TeamError("invalid_phone", 400);
  return prepared.phoneE164;
}

/** The trusted server-side gate: role must be eligible for the trade. */
export async function assertStaffRoleEligible(
  businessId: string,
  role: Role,
): Promise<void> {
  const catalog = await staffRoleCatalogForBusiness(businessId);
  if (!catalog.allowedRoles.includes(role)) {
    throw new TeamError("role_not_available_for_industry", 400);
  }
}

/**
 * Create a pending phone invitation and attempt its SMS delivery.
 * The plaintext token never leaves this function except inside the SMS text.
 */
export async function createStaffInvitation(
  input: CreateStaffInvitationInput,
): Promise<CreatedStaffInvitation> {
  const fullName = fullNameOrThrow(input.fullName);
  const phoneE164 = phoneOrThrow(input.phone);
  await assertStaffRoleEligible(input.businessId, input.role);

  // Same cloud/hybrid boundary as the email invitation door: a Hybrid site
  // may only apply membership decisions the cloud owns, never originate one.
  const profile = (await readDeploymentProfile(input.businessId)).profile;
  if (profile === "hybrid") throw new TeamError("cloud_confirmation_required", 409);

  const overrides = input.overrides ?? {};
  const customRoleId = input.customRoleId ?? null;
  const grantsExtra =
    customRoleId !== null ||
    ((overrides.granted?.length ?? 0) > 0);
  let invitationReason: string | null = null;
  if (grantsExtra) {
    const validated = validateAccessChangeReason(input.reason);
    if (!validated.ok) throw new TeamError(validated.error, 400);
    invitationReason = validated.reason;
  }

  const ttlMinutes = staffInviteTtlFromEnv();
  const expiresAt = staffInvitationExpiry(ttlMinutes);
  const generated = generateStaffInviteToken();
  const invitationId = generated.invitationId;

  const businessName = await withoutTenantScopeTransaction("staff_invitation", async (client) => {
    const { rows: businessRows } = await client.query<{ name: string }>(
      "SELECT name FROM businesses WHERE id = $1",
      [input.businessId],
    );
    if (!businessRows[0]) throw new TeamError("not_found", 404);

    // Ownership/duplicate conflict: a number already attached to any membership
    // in this business (active or historical) — including one whose verified
    // phone lives on the canonical platform identity — must not be silently
    // re-invited.
    const { rows: taken } = await client.query(
      `SELECT 1 FROM users u
         LEFT JOIN platform_users pu ON pu.id = u.platform_user_id
        WHERE u.business_id = $1
          AND (u.phone_e164 = $2 OR pu.phone_e164 = $2)
        LIMIT 1`,
      [input.businessId, phoneE164],
    );
    if (taken.length > 0) throw new TeamError("phone_taken", 409);

    // Duplicate pending invitation: the owner should resend the existing link
    // (which rotates its token) rather than silently creating a second one.
    const { rows: pending } = await client.query(
      `SELECT 1 FROM invitations
        WHERE business_id = $1 AND channel = 'sms' AND phone_e164 = $2
          AND accepted_at IS NULL AND revoked_at IS NULL
        LIMIT 1`,
      [input.businessId, phoneE164],
    );
    if (pending.length > 0) throw new TeamError("invitation_already_pending", 409);

    let locationId: string | null = null;
    if (input.locationId) {
      const { rows: loc } = await client.query<{ id: string }>(
        "SELECT id FROM locations WHERE business_id = $1 AND id = $2 AND is_active",
        [input.businessId, input.locationId],
      );
      if (!loc[0]) throw new TeamError("unknown_location", 400);
      locationId = loc[0].id;
    } else {
      // Optional branch: default to the business's oldest active branch.
      const { rows: loc } = await client.query<{ id: string }>(
        `SELECT id FROM locations WHERE business_id = $1 AND is_active
          ORDER BY created_at LIMIT 1`,
        [input.businessId],
      );
      locationId = loc[0]?.id ?? null;
    }

    try {
      await client.query(
        `INSERT INTO invitations
           (id, business_id, email, channel, phone_e164, role, full_name, permissions,
            location_ids, token_hash, token_salt, delivery_status, expires_at,
            invited_by, location_scope, default_location_id, custom_role_id, reason)
         VALUES ($1, $2, NULL, 'sms', $3, $4, $5, $6::jsonb, $7, $8, $9, 'pending',
                 $10, $11, $12, $13, $14, $15)`,
        [
          invitationId,
          input.businessId,
          phoneE164,
          input.role,
          fullName,
          JSON.stringify(overrides),
          locationId ? [locationId] : [],
          generated.tokenHash,
          generated.tokenSalt,
          expiresAt,
          input.actorId,
          locationId ? "home" : "none",
          locationId,
          customRoleId,
          invitationReason,
        ],
      );
    } catch (err) {
      // The partial unique index is the race authority: a concurrent save for
      // the same number loses here and must see the same duplicate refusal.
      if ((err as { code?: string }).code === "23505") {
        throw new TeamError("invitation_already_pending", 409);
      }
      throw err;
    }

    await client.query(
      `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
       VALUES ($1, $2, 'team.staff_invited', 'invitation', $3, $4)`,
      [
        input.businessId,
        input.actorId,
        invitationId,
        JSON.stringify({
          role: input.role,
          channel: "sms",
          maskedPhone: maskPhoneE164(phoneE164),
          locationId,
          ttlMinutes,
          expiresAt: expiresAt.toISOString(),
        }),
      ],
    );

    return businessRows[0].name;
  });

  const provider = await resolveSmsProvider();
  const message = buildStaffInviteSms({
    businessName,
    url: staffInviteUrl(input.origin, generated.token),
    expiresMinutes: ttlMinutes,
  });
  const delivery = await sendStaffInviteSms({
    provider,
    phoneE164,
    message,
  });

  const recorded = await recordDelivery({
    businessId: input.businessId,
    invitationId,
    delivery,
    expiresAt,
  });

  return {
    invitationId,
    maskedPhone: maskStaffPhone(phoneE164),
    ttlMinutes,
    ...recorded,
  };
}

async function recordDelivery(input: {
  businessId: string;
  invitationId: string;
  delivery: StaffSmsSendOutcome;
  expiresAt: Date;
}): Promise<{ status: StaffInvitationStatus; delivery: StaffSmsSendOutcome }> {
  let deliveryStatus: StaffInvitationDeliveryStatus = "pending";
  let error: string | null = null;
  if (input.delivery.outcome === "sent") {
    deliveryStatus = "sent";
  } else if (input.delivery.outcome === "delivery_failed") {
    deliveryStatus = "delivery_failed";
    error = input.delivery.error;
  } else {
    // Missing SMS configuration is not a failed invitation: keep it pending so
    // the owner can resend once the provider is configured.
    deliveryStatus = "pending";
    error = "sms_not_configured";
  }

  await withoutTenantScope("staff_invitation", () =>
    query(
      `UPDATE invitations
          SET delivery_status = $3,
              delivery_error = $4,
              last_sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE last_sent_at END
        WHERE id = $1 AND business_id = $2`,
      [input.invitationId, input.businessId, deliveryStatus, error],
    ),
  );

  await withoutTenantScope("staff_invitation", () =>
    query(
      `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
       VALUES ($1, NULL, 'team.staff_invitation_delivery', 'invitation', $2, $3)`,
      [
        input.businessId,
        input.invitationId,
        JSON.stringify({
          channel: "sms",
          deliveryStatus,
          outcome: input.delivery.outcome,
          error,
        }),
      ],
    ),
  ).catch(() => {
    // Delivery state is already recorded; a failed audit insert must not make
    // the owner think the SMS was not recorded.
  });

  return {
    status: staffInvitationStatus({
      channel: "sms",
      deliveryStatus,
      expiresAt: input.expiresAt,
      acceptedAt: null,
      revokedAt: null,
    }),
    delivery: input.delivery,
  };
}

export interface StaffInvitationListRow {
  id: string;
  fullName: string;
  role: Role;
  maskedPhone: string;
  status: StaffInvitationStatus;
  deliveryStatus: StaffInvitationDeliveryStatus;
  deliveryError: string | null;
  expiresAt: string;
  createdAt: string;
  lastSentAt: string | null;
}

export async function listStaffInvitations(
  businessId: string,
): Promise<StaffInvitationListRow[]> {
  return withoutTenantScope("staff_invitation", async () => {
    const { rows } = await query<{
      id: string;
      full_name: string;
      role: Role;
      phone_e164: string | null;
      delivery_status: StaffInvitationDeliveryStatus;
      delivery_error: string | null;
      expires_at: Date;
      created_at: Date;
      last_sent_at: Date | null;
      accepted_at: Date | null;
      revoked_at: Date | null;
      member_is_active: boolean | null;
    }>(
      `SELECT i.id, i.full_name, i.role, i.phone_e164, i.delivery_status,
              i.delivery_error, i.expires_at, i.created_at, i.last_sent_at,
              i.accepted_at, i.revoked_at,
              CASE WHEN u.id IS NULL THEN NULL ELSE (
                u.is_active AND (
                  pu.password_hash IS NOT NULL OR EXISTS (
                    SELECT 1 FROM employee_credentials ec
                     WHERE ec.employee_id = u.id AND ec.business_id = u.business_id
                       AND ec.credential_type = 'pin' AND ec.status = 'active'
                  )
                )
              ) END AS member_is_active
         FROM invitations i
         LEFT JOIN users u ON u.id = i.accepted_user_id
         LEFT JOIN platform_users pu ON pu.id = u.platform_user_id
        WHERE i.business_id = $1 AND i.channel = 'sms'
        ORDER BY i.created_at DESC
        LIMIT 50`,
      [businessId],
    );
    return rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      role: row.role,
      maskedPhone: maskStaffPhone(row.phone_e164),
      status: staffInvitationStatus({
        channel: "sms",
        deliveryStatus: row.delivery_status,
        expiresAt: row.expires_at,
        acceptedAt: row.accepted_at,
        revokedAt: row.revoked_at,
        memberIsActive: row.member_is_active,
      }),
      deliveryStatus: row.delivery_status,
      deliveryError: row.delivery_error,
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
      lastSentAt: row.last_sent_at ? new Date(row.last_sent_at).toISOString() : null,
    }));
  });
}

/** Resend rotates the link's secret/salt/expiry and invalidates the old link. */
export async function resendStaffInvitation(input: {
  businessId: string;
  invitationId: string;
  origin: string;
  actorId: string;
}): Promise<StaffInvitationDeliveryResult> {
  const ttlMinutes = staffInviteTtlFromEnv();
  const expiresAt = staffInvitationExpiry(ttlMinutes);
  const fresh = generateStaffInviteToken(input.invitationId);
  if (!isStaffInviteToken(fresh.token)) throw new TeamError("bad_request", 400);

  const loaded = await withoutTenantScopeTransaction("staff_invitation", async (client) => {
    const { rows } = await client.query<{
      id: string;
      full_name: string;
      phone_e164: string | null;
      token_hash: string;
      token_salt: string | null;
      expires_at: Date;
      accepted_at: Date | null;
      revoked_at: Date | null;
      delivery_status: StaffInvitationDeliveryStatus;
      business_name: string;
    }>(
      `SELECT i.id, i.full_name, i.phone_e164, i.token_hash, i.token_salt,
              i.expires_at, i.accepted_at, i.revoked_at, i.delivery_status,
              b.name AS business_name
         FROM invitations i
         JOIN businesses b ON b.id = i.business_id
        WHERE i.id = $1 AND i.business_id = $2
          AND i.channel = 'sms' AND i.phone_e164 IS NOT NULL
        FOR UPDATE OF i`,
      [input.invitationId, input.businessId],
    );
    const row = rows[0];
    if (!row) throw new TeamError("not_found", 404);
    if (row.accepted_at) throw new TeamError("invitation_accepted", 409);
    if (row.revoked_at) throw new TeamError("invitation_revoked", 409);

    await client.query(
      `UPDATE invitations
          SET token_hash = $3, token_salt = $4, expires_at = $5,
              delivery_status = 'pending', delivery_error = NULL
        WHERE id = $1 AND business_id = $2`,
      [
        input.invitationId,
        input.businessId,
        fresh.tokenHash,
        fresh.tokenSalt,
        expiresAt,
      ],
    );

    await client.query(
      `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
       VALUES ($1, $2, 'team.staff_invitation_resent', 'invitation', $3, $4)`,
      [
        input.businessId,
        input.actorId,
        input.invitationId,
        JSON.stringify({
          maskedPhone: maskPhoneE164(row.phone_e164!),
          ttlMinutes,
          expiresAt: expiresAt.toISOString(),
        }),
      ],
    );
    return { phoneE164: row.phone_e164!, businessName: row.business_name };
  });

  const provider = await resolveSmsProvider();
  const delivery = await sendStaffInviteSms({
    provider,
    phoneE164: loaded.phoneE164,
    message: buildStaffInviteSms({
      businessName: loaded.businessName,
      url: staffInviteUrl(input.origin, fresh.token),
      expiresMinutes: ttlMinutes,
    }),
  });
  const recorded = await recordDelivery({
    businessId: input.businessId,
    invitationId: input.invitationId,
    delivery,
    expiresAt,
  });
  return {
    maskedPhone: maskStaffPhone(loaded.phoneE164),
    ttlMinutes,
    ...recorded,
  };
}

export async function revokeStaffInvitation(
  businessId: string,
  invitationId: string,
  actorId: string | null,
): Promise<void> {
  await revokeInvitation(businessId, invitationId, actorId);
}

// ---------------------------------------------------------------------------
// Invitee side (public, token is the bearer credential)
// ---------------------------------------------------------------------------

async function loadInvitationByToken(token: string): Promise<InvitationTokenRow> {
  const parsed = parseStaffInviteToken(token);
  if (!parsed) throw new TeamError("invalid_invitation", 404);

  const row = await withoutTenantScope("staff_invitation", async () => {
    const { rows } = await query<InvitationTokenRow>(
      `SELECT i.id, i.business_id, b.name AS business_name, i.role, i.full_name,
              i.channel, i.phone_e164, i.token_hash, i.token_salt,
              i.delivery_status, i.expires_at, i.accepted_at, i.revoked_at
         FROM invitations i
         JOIN businesses b ON b.id = i.business_id
        WHERE i.id = $1 AND i.channel = 'sms'
        LIMIT 1`,
      [parsed.invitationId],
    );
    return rows[0] ?? null;
  });

  if (
    !row ||
    !row.token_salt ||
    !verifyStaffInviteToken(token, row.id, row.token_salt, row.token_hash)
  ) {
    throw new TeamError("invalid_invitation", 404);
  }
  if (!row.phone_e164) throw new TeamError("invalid_invitation", 404);
  return row;
}

function assertInvitationUsable(row: InvitationTokenRow): void {
  if (row.accepted_at) throw new TeamError("invitation_accepted", 409);
  if (row.revoked_at) throw new TeamError("invitation_revoked", 409);
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw new TeamError("invitation_expired", 409);
  }
}

export interface StaffInvitationPreview {
  businessName: string;
  fullName: string;
  role: Role;
  maskedPhone: string;
  pinRequired: boolean;
  passwordRequired: boolean;
  expiresAt: string;
}

export async function previewStaffInvitation(
  token: string,
): Promise<StaffInvitationPreview> {
  const row = await loadInvitationByToken(token);
  assertInvitationUsable(row);
  return {
    businessName: row.business_name ?? "",
    fullName: row.full_name,
    role: row.role,
    maskedPhone: maskStaffPhone(row.phone_e164),
    pinRequired: isPinRole(row.role),
    passwordRequired: isPasswordRole(row.role),
    expiresAt: new Date(row.expires_at).toISOString(),
  };
}

export type StaffInviteOtpRequestResult =
  | { ok: true; maskedPhone: string; expiresInSeconds: number }
  | { ok: false; error: "rate_limited"; retryAfterMs: number }
  | { ok: false; error: "sms_not_configured" | "sms_dispatch_failed" | "invalid_invitation" | "invitation_expired" | "invitation_revoked" | "invitation_accepted" };

function staffOtpRateKey(invitationId: string, phoneE164: string): string {
  return `staff_invitation:${createHash("sha256")
    .update(`${invitationId}:${phoneE164}`, "utf8")
    .digest("hex")}`;
}

export async function requestStaffInvitationOtp(
  token: string,
  options: {
    sendOtp?: (phoneE164: string, code: string) => Promise<void>;
    provider?: SmsProviderHandle;
  } = {},
): Promise<StaffInviteOtpRequestResult> {
  let row: InvitationTokenRow;
  try {
    row = await loadInvitationByToken(token);
    assertInvitationUsable(row);
  } catch (err) {
    if (err instanceof TeamError) {
      const code = err.message;
      if (
        code === "invalid_invitation" ||
        code === "invitation_expired" ||
        code === "invitation_revoked" ||
        code === "invitation_accepted"
      ) {
        return { ok: false, error: code };
      }
    }
    throw err;
  }

  const phone = row.phone_e164!;
  const identityKey = staffOtpRateKey(row.id, phone);
  const limit = await checkPhoneOtpRateLimit(identityKey, "staff_invitation");
  if (!limit.allowed) {
    return { ok: false, error: "rate_limited", retryAfterMs: limit.retryAfterMs };
  }

  let sendOtp = options.sendOtp;
  if (!sendOtp) {
    const handle = options.provider ?? (await resolveSmsProvider());
    if (!handle.configured) return { ok: false, error: "sms_not_configured" };
    sendOtp = (to, code) => handle.provider.sendOtp(to, code);
  }

  const issued = await issueOtpChallenge({
    subjectRealm: STAFF_INVITE_OTP_SUBJECT_REALM,
    subjectId: row.id,
    purpose: STAFF_INVITE_OTP_PURPOSE,
    candidatePhoneE164: phone,
  });

  const attemptId = await withoutTenantScope("staff_invitation", async () => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO auth_login_attempts (realm, identity_key, outcome)
       VALUES ('staff_invitation', $1, 'reserved')
       RETURNING id`,
      [identityKey],
    );
    return rows[0].id;
  });

  try {
    await sendOtp(phone, issued.code);
  } catch (err) {
    await consumeAllChallenges({
      subjectRealm: STAFF_INVITE_OTP_SUBJECT_REALM,
      subjectId: row.id,
      purpose: STAFF_INVITE_OTP_PURPOSE,
    }).catch(() => {});
    await withoutTenantScope("staff_invitation", () =>
      query(`UPDATE auth_login_attempts SET outcome = 'failed' WHERE id = $1`, [attemptId]),
    ).catch(() => {});
    if (
      err instanceof SmsNotConfiguredError ||
      (err instanceof Error && err.message === "sms_not_configured") ||
      (err instanceof KavenegarError && err.status === 413)
    ) {
      return { ok: false, error: "sms_not_configured" };
    }
    return { ok: false, error: "sms_dispatch_failed" };
  }

  await withoutTenantScope("staff_invitation", () =>
    query(`UPDATE auth_login_attempts SET outcome = 'success' WHERE id = $1`, [attemptId]),
  ).catch(() => {});

  await recordSecurityAudit({
    realm: "platform",
    action: "auth.staff_invitation.otp_sent",
    entity: "invitation",
    entityId: row.id,
    payload: { maskedPhone: maskPhoneE164(phone) },
  }).catch(() => {});

  return {
    ok: true,
    maskedPhone: maskStaffPhone(phone),
    expiresInSeconds: 5 * 60,
  };
}

export interface StaffInviteAcceptedResult {
  businessId: string;
  businessSlug: string;
  businessSubdomain: string;
  userId: string;
  platformUserId: string;
  role: Role;
  fullName: string;
  locationId: string | null;
  locationScope: "all" | "selected" | "home" | "none";
  invitationId: string;
  pinRequired: boolean;
  passwordRequired: boolean;
}

export async function verifyStaffInvitationOtp(
  token: string,
  rawCode: string | null | undefined,
): Promise<
  | { ok: true; accepted: StaffInviteAcceptedResult }
  | {
      ok: false;
      error:
        | "invalid_code"
        | "invalid_invitation"
        | "invitation_expired"
        | "invitation_revoked"
        | "invitation_accepted"
        | "identity_conflict";
    }
> {
  let row: InvitationTokenRow;
  try {
    row = await loadInvitationByToken(token);
    assertInvitationUsable(row);
  } catch (err) {
    if (err instanceof TeamError) {
      return { ok: false, error: err.message as "invalid_invitation" };
    }
    throw err;
  }
  const code = normalizeOtpCode(rawCode);
  if (!code) return { ok: false, error: "invalid_code" };

  // Redeem the code and create/reuse the canonical phone identity in ONE
  // transaction: a failure after the code was consumed must not leave the
  // invitee trapped with no live challenge and no identity to retry against.
  const staged = await withoutTenantScopeTransaction("staff_invitation", async (client) => {
    const redeemed = await redeemOtpChallengeOnClient(client, {
      subjectRealm: STAFF_INVITE_OTP_SUBJECT_REALM,
      subjectId: row.id,
      purpose: STAFF_INVITE_OTP_PURPOSE,
      code,
      expectedPhoneE164: row.phone_e164!,
    });
    if (!redeemed.ok) return { ok: false as const, error: "invalid_code" as const };

    const identity = await createVerifiedPersonalIdentity({
      fullName: row.full_name,
      phone: row.phone_e164,
    });
    if (!identity.ok) {
      // `createVerifiedPersonalIdentity` either refuses the shape of the
      // number or found conflicting identities for the verified phone; both
      // keep the existing membership untouched and surface as a conflict.
      return { ok: false as const, error: "identity_conflict" as const };
    }
    return {
      ok: true as const,
      platformUserId: identity.platformUserId,
      identityCreated: identity.created,
    };
  });
  if (!staged.ok) return { ok: false, error: staged.error };
  const identity = {
    platformUserId: staged.platformUserId,
    created: staged.identityCreated,
  };

  try {
    const result = await completeInvitationAcceptance({
      invitationId: row.id,
      platformUserId: identity.platformUserId,
    });

    // Bind the verified mobile onto the membership so the PIN door and the
    // person's phone login know this member proved it.
    await withoutTenantScope("staff_invitation", () =>
      query(
        `UPDATE users
            SET phone_e164 = $3, phone_verified_at = now(), updated_at = now()
          WHERE id = $1 AND business_id = $2`,
        [result.userId, result.businessId, row.phone_e164],
      ),
    );

    await withoutTenantScope("staff_invitation", () =>
      query(
        `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
         VALUES ($1, $2, 'team.staff_invitation_verified', 'user', $3, $4)`,
        [
          result.businessId,
          result.userId,
          result.userId,
          JSON.stringify({
            invitationId: row.id,
            maskedPhone: maskPhoneE164(row.phone_e164!),
            identityCreated: identity.created,
          }),
        ],
      ),
    ).catch(() => {});

    return {
      ok: true,
      accepted: {
        ...result,
        invitationId: row.id,
        pinRequired: isPinRole(result.role),
        passwordRequired: isPasswordRole(result.role),
      },
    };
  } catch (err) {
    if (err instanceof TeamError) {
      const allowed = [
        "invalid_invitation",
        "invitation_expired",
        "invitation_revoked",
        "invitation_accepted",
        "already_a_member",
      ];
      if (allowed.includes(err.message)) {
        return {
          ok: false,
          error:
            err.message === "already_a_member"
              ? "identity_conflict"
              : (err.message as "invalid_invitation"),
        };
      }
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Short-lived continuation between phone proof and credential enrollment
// ---------------------------------------------------------------------------

export const STAFF_INVITE_COOKIE = "pos_staff_invite";
export const STAFF_INVITE_CONTINUATION_SECONDS = 15 * 60;

interface StaffInviteContinuationClaims {
  realm?: string;
  uid?: string;
  bid?: string;
  iid?: string;
}

export async function signStaffInviteContinuation(input: {
  userId: string;
  businessId: string;
  invitationId: string;
}): Promise<string> {
  const secret = await getRealmSecret("platform");
  return new EncryptJWT({
    realm: "staff_invite_setup",
    uid: input.userId,
    bid: input.businessId,
    iid: input.invitationId,
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(`${STAFF_INVITE_CONTINUATION_SECONDS}s`)
    .encrypt(secret);
}

export function staffInviteContinuationCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: STAFF_INVITE_CONTINUATION_SECONDS,
  };
}

export interface StaffInviteContinuationMember {
  userId: string;
  businessId: string;
  invitationId: string;
  businessSlug: string;
  businessSubdomain: string;
  role: Role;
  fullName: string;
  platformUserId: string;
  locationId: string | null;
  hasPassword: boolean;
}

export async function readStaffInviteContinuation(
  token: string | null | undefined,
): Promise<StaffInviteContinuationMember | null> {
  if (!token || token.length > 4096) return null;
  try {
    const secret = await getRealmSecret("platform");
    const { payload } = await jwtDecrypt<StaffInviteContinuationClaims>(token, secret);
    if (
      payload.realm !== "staff_invite_setup" ||
      typeof payload.uid !== "string" ||
      typeof payload.bid !== "string" ||
      typeof payload.iid !== "string"
    ) {
      return null;
    }
    const uid = payload.uid;
    const bid = payload.bid;
    const iid = payload.iid;
    return await withoutTenantScope("staff_invitation", async () => {
      const { rows } = await query<{
        user_id: string;
        business_id: string;
        business_slug: string;
        business_subdomain: string;
        role: Role;
        full_name: string;
        platform_user_id: string;
        location_id: string | null;
        has_password: boolean;
      }>(
        `SELECT u.id AS user_id, u.business_id, b.slug::text AS business_slug,
                b.subdomain::text AS business_subdomain, u.role, u.full_name,
                u.platform_user_id, u.location_id,
                (pu.password_hash IS NOT NULL) AS has_password
           FROM users u
           JOIN invitations i ON i.id = $1 AND i.business_id = $2
                              AND i.accepted_user_id = u.id
           JOIN businesses b ON b.id = u.business_id
           LEFT JOIN platform_users pu ON pu.id = u.platform_user_id
          WHERE u.id = $3 AND u.business_id = $2 AND u.is_active
          LIMIT 1`,
        [iid, bid, uid],
      );
      const row = rows[0];
      if (!row || !row.platform_user_id) return null;
      return {
        userId: row.user_id,
        businessId: row.business_id,
        invitationId: iid,
        businessSlug: row.business_slug,
        businessSubdomain: row.business_subdomain,
        role: row.role,
        fullName: row.full_name,
        platformUserId: row.platform_user_id,
        locationId: row.location_id,
        hasPassword: row.has_password,
      };
    });
  } catch {
    return null;
  }
}

export interface StaffInviteEnrollmentInput {
  pin?: string | null;
  pinConfirm?: string | null;
  password?: string | null;
  passwordConfirm?: string | null;
  currentPassword?: string | null;
}

/**
 * Set the invitee's own credential after their verified first login.
 *
 * PIN roles set a 4–12 digit PIN (through `setPin`, the canonical credential
 * service — never by the owner before acceptance). Privileged roles keep the
 * strong-password model: an identity with no password yet sets one, and an
 * existing password must be presented (phone proof alone never overwrites it).
 */
export async function completeStaffInviteEnrollment(
  member: StaffInviteContinuationMember,
  input: StaffInviteEnrollmentInput,
): Promise<void> {
  if (isPinRole(member.role)) {
    const pin = toLatinDigits(String(input.pin ?? "")).trim();
    const confirm = toLatinDigits(String(input.pinConfirm ?? "")).trim();
    if (!/^\d{4,12}$/.test(pin)) throw new TeamError("invalid_pin", 400);
    if (pin !== confirm) throw new TeamError("pin_mismatch", 400);
    // The continuation cookie is a short-lived enrollment ticket, not a
    // standing PIN-rotation credential: once this member has an active PIN,
    // replaying the cookie must not be able to replace it. Rotations belong to
    // a signed-in profile session.
    const existing = await withoutTenantScope("staff_invitation", () =>
      query<{ has_pin: boolean }>(
        `SELECT (
           EXISTS (
             SELECT 1 FROM employee_credentials ec
              WHERE ec.employee_id = $1 AND ec.business_id = $2
                AND ec.credential_type = 'pin' AND ec.status = 'active'
           ) OR EXISTS (
             SELECT 1 FROM users u
              WHERE u.id = $1 AND u.business_id = $2 AND u.pin_hash IS NOT NULL
           )
         ) AS has_pin`,
        [member.userId, member.businessId],
      ),
    );
    if (existing.rows[0]?.has_pin) throw new TeamError("already_enrolled", 409);
    await setPin(member.businessId, member.userId, pin, member.userId, {
      selfService: true,
    });
    return;
  }

  if (isPasswordRole(member.role)) {
    if (member.hasPassword) {
      const current = String(input.currentPassword ?? "");
      if (!current) throw new TeamError("current_password_required", 400);
      const ok = await verifyPassword(member.userId, current);
      if (!ok) throw new TeamError("invalid_credentials", 401);
      return;
    }
    const password = String(input.password ?? "");
    const confirm = String(input.passwordConfirm ?? "");
    const strength = validatePasswordStrength(password);
    if (!strength.ok) throw new TeamError(strength.error, 400);
    if (password !== confirm) throw new TeamError("password_mismatch", 400);
    await setPassword(member.businessId, member.userId, password, member.userId);
    return;
  }

  throw new TeamError("role_not_invitable", 400);
}

// Re-export a few pure helpers for callers/tests that only need the vocabulary.
export { staffInvitationStatus };
