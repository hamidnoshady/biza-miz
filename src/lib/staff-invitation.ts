/**
 * Issue #1581 / ESH-228 — pure rules for phone-first staff invitations.
 *
 * Everything here is deterministic and unit-testable without a database:
 * short-lived token generation/verification (salted hash, only the hash is
 * stored), the configurable 15-minute default validity, the truthful status
 * vocabulary, phone masking and the SMS message/url builder.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export const STAFF_INVITATION_CHANNEL = "sms" as const;
export const STAFF_INVITE_TOKEN_PREFIX = "sinv";
export const DEFAULT_STAFF_INVITATION_TTL_MINUTES = 15;
export const MIN_STAFF_INVITATION_TTL_MINUTES = 1;
export const MAX_STAFF_INVITATION_TTL_MINUTES = 1440;
export const STAFF_INVITE_PATH_PREFIX = "/staff-invite/";

export const STAFF_INVITE_OTP_SUBJECT_REALM = "staff_invitation";
export const STAFF_INVITE_OTP_PURPOSE = "staff_invitation" as const;
export const STAFF_INVITE_RATE_LIMIT_REALM = "staff_invitation" as const;

/** How long the in-memory continuation token lasts after phone proof. */
export const STAFF_INVITE_CONTINUATION_TTL = "10m";

/**
 * Parse the configured lifetime in minutes. Defaults to 15, clamps to a sane
 * range, and refuses garbage rather than widening the link's life.
 */
export function staffInvitationTtlMinutes(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_STAFF_INVITATION_TTL_MINUTES;
  }
  const value = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(value)) return DEFAULT_STAFF_INVITATION_TTL_MINUTES;
  const minutes = Math.floor(value);
  if (minutes < MIN_STAFF_INVITATION_TTL_MINUTES) return MIN_STAFF_INVITATION_TTL_MINUTES;
  if (minutes > MAX_STAFF_INVITATION_TTL_MINUTES) return MAX_STAFF_INVITATION_TTL_MINUTES;
  return minutes;
}

export function staffInvitationExpiry(
  minutes: number = DEFAULT_STAFF_INVITATION_TTL_MINUTES,
  now: Date = new Date(),
): Date {
  return new Date(now.getTime() + minutes * 60_000);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 256-bit secret, base64url with `_` folded to `-` so the token keeps exactly
// two `_` separators (`sinv_<uuid>_<secret>`).
const SECRET_RE = /^[A-Za-z0-9-]{43}$/;

export function isStaffInviteToken(token: string | null | undefined): boolean {
  return parseStaffInviteToken(token) !== null;
}

/**
 * Phone tokens are `sinv_<row-uuid>_<256-bit secret>`.
 *
 * The row id is a lookup handle, not a credential; the secret is 256 random
 * bits. The database stores `sha256(salt + ":" + fullToken)` and a random
 * per-row salt, so a leaked row cannot be replayed and two invitations with the
 * same secret (impossible in practice) would still hash differently.
 */
export function formatStaffInviteToken(invitationId: string, secret: string): string {
  return `${STAFF_INVITE_TOKEN_PREFIX}_${invitationId}_${secret}`;
}

export function parseStaffInviteToken(
  token: string | null | undefined,
): { invitationId: string; secret: string } | null {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  const parts = trimmed.split("_");
  if (parts.length !== 3) return null;
  const [prefix, invitationId, secret] = parts;
  if (prefix !== STAFF_INVITE_TOKEN_PREFIX) return null;
  if (!UUID_RE.test(invitationId)) return null;
  if (!SECRET_RE.test(secret)) return null;
  return { invitationId: invitationId.toLowerCase(), secret };
}

export function hashStaffInviteToken(token: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${token}`, "utf8").digest("hex");
}

export function generateStaffInviteSecret(): string {
  return randomBytes(32).toString("base64url").replace(/_/g, "-");
}

export interface GeneratedStaffInviteToken {
  token: string;
  tokenHash: string;
  tokenSalt: string;
}

export function generateStaffInviteToken(
  invitationId: string = randomUUID(),
): GeneratedStaffInviteToken & { invitationId: string } {
  const id = invitationId.toLowerCase();
  const secret = generateStaffInviteSecret();
  const token = formatStaffInviteToken(id, secret);
  const tokenSalt = randomBytes(16).toString("hex");
  return {
    invitationId: id,
    token,
    tokenSalt,
    tokenHash: hashStaffInviteToken(token, tokenSalt),
  };
}

export function verifyStaffInviteToken(
  token: string,
  invitationId: string,
  tokenSalt: string,
  storedHash: string,
): boolean {
  const parsed = parseStaffInviteToken(token);
  if (!parsed) return false;
  if (parsed.invitationId !== invitationId.toLowerCase()) return false;
  if (!/^[0-9a-f]{32}$/i.test(tokenSalt)) return false;
  if (!/^[0-9a-f]{64}$/i.test(storedHash)) return false;
  const candidate = Buffer.from(hashStaffInviteToken(token, tokenSalt), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

export type StaffInvitationStatus =
  | "pending"
  | "sent"
  | "delivery_failed"
  | "accepted"
  | "active"
  | "expired"
  | "revoked";

export type StaffInvitationDeliveryStatus = "pending" | "sent" | "delivery_failed";

export interface StaffInvitationState {
  channel?: "email" | "sms" | null;
  deliveryStatus?: StaffInvitationDeliveryStatus | null;
  expiresAt: Date | string;
  acceptedAt: Date | string | null;
  revokedAt: Date | string | null;
  /** For SMS invitations: the accepted membership's active flag, if known. */
  memberIsActive?: boolean | null;
}

/**
 * The single truthful status vocabulary (#1581). Accepted invitations become
 * `active` once the membership row exists and is active; a pending SMS invite
 * reflects the real delivery outcome (`sent` / `delivery_failed` / `pending`)
 * and never claims delivery that did not happen.
 */
export function staffInvitationStatus(
  row: StaffInvitationState,
  now: Date = new Date(),
): StaffInvitationStatus {
  if (row.acceptedAt) {
    return row.memberIsActive === true ? "active" : "accepted";
  }
  if (row.revokedAt) return "revoked";
  const expires = new Date(row.expiresAt).getTime();
  if (!Number.isFinite(expires) || expires <= now.getTime()) return "expired";
  if (row.channel === "sms") {
    if (row.deliveryStatus === "delivery_failed") return "delivery_failed";
    if (row.deliveryStatus === "sent") return "sent";
    return "pending";
  }
  return "pending";
}

export function maskStaffPhone(phoneE164: string | null | undefined): string {
  if (!phoneE164) return "";
  const digits = phoneE164.replace(/[^\d]/g, "");
  if (digits.length <= 4) return "***";
  return `+${digits.slice(0, 2)}***${digits.slice(-4)}`;
}

export function staffInviteUrl(origin: string, token: string): string {
  return new URL(`${STAFF_INVITE_PATH_PREFIX}${token}`, origin).toString();
}

export function buildStaffInviteSms(input: {
  businessName: string;
  url: string;
  expiresMinutes: number;
}): string {
  const business = input.businessName.replace(/\s+/g, " ").trim().slice(0, 80) || "بیزامیز";
  const minutes = Math.max(1, Math.floor(input.expiresMinutes));
  return `${business}: دعوت به همکاری. لینک اختصاصی شما تا ${minutes} دقیقه معتبر است: ${input.url}`;
}

export type StaffSmsReadiness = "send" | "sms_not_configured";

/** Never pretend a provider without plain-text delivery is configured. */
export function staffSmsReadiness(input: {
  configured: boolean;
  hasSendText: boolean;
}): StaffSmsReadiness {
  return input.configured && input.hasSendText ? "send" : "sms_not_configured";
}
