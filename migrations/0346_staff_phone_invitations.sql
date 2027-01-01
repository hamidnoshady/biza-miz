-- ============================================================================
-- 0346_staff_phone_invitations.sql — issue #1581 / ESH-228.
--
-- The setup wizard and team doors used to create members directly with a
-- credential the owner typed for them (email+password or PIN). That made the
-- owner a holder of every staff credential. Phone-first invitations replace
-- that: the owner saves a pending invitation carrying the intended mobile
-- number, a short-lived single-use link is delivered by SMS, and only after
-- the invitee proves control of the number do they set their own PIN (or
-- strong password + MFA for privileged roles).
--
-- This migration is additive:
--
--   * `invitations.email` becomes nullable so a phone-only invitation needs no
--     address. The existing pending-email unique index keeps working (NULLs
--     are distinct), and a new partial unique index enforces one pending SMS
--     invitation per (business, phone).
--   * `channel`, `phone_e164`, `token_salt`, `delivery_status`, `last_sent_at`
--     and `delivery_error` let one invitation table carry both the legacy
--     email flow and the phone-first flow truthfully. Phone links store only
--     a salted hash of the token (`token_salt` + `token_hash`), never the
--     plaintext link or OTP.
--   * `staff_invitation` becomes its own OTP purpose and rate-limit realm so a
--     code minted to prove an invitation phone can never be spent as a login,
--     a signup or a password recovery (and its send budget is separate).
--
-- Rollback (reverse order, only when no phone invitations remain live):
--   ALTER TABLE mfa_challenges DROP CONSTRAINT mfa_challenges_purpose_check;
--   ALTER TABLE mfa_challenges ADD CONSTRAINT mfa_challenges_purpose_check
--     CHECK (purpose IN ('login','verify_login_phone','change_login_phone',
--       'mfa_login','mfa_enrol_sms','step_up_sms','password_recovery',
--       'contract_signing','signup'));
--   ALTER TABLE auth_login_attempts DROP CONSTRAINT auth_login_attempts_realm_check;
--   ALTER TABLE auth_login_attempts ADD CONSTRAINT auth_login_attempts_realm_check
--     CHECK (realm IN ('tenant_password','platform_admin','directory',
--       'mfa_challenge','phone_otp','tenant_telegram','signup'));
--   DROP INDEX IF EXISTS idx_invitations_pending_phone;
--   ALTER TABLE invitations DROP COLUMN IF EXISTS delivery_error,
--     DROP COLUMN IF EXISTS last_sent_at, DROP COLUMN IF EXISTS delivery_status,
--     DROP COLUMN IF EXISTS token_salt, DROP COLUMN IF EXISTS phone_e164,
--     DROP COLUMN IF EXISTS channel;
--   -- Only after removing phone-only rows:
--   ALTER TABLE invitations ALTER COLUMN email SET NOT NULL;
-- ============================================================================

ALTER TABLE invitations
    ALTER COLUMN email DROP NOT NULL;

ALTER TABLE invitations
    ADD COLUMN IF NOT EXISTS channel          text NOT NULL DEFAULT 'email',
    ADD COLUMN IF NOT EXISTS phone_e164       text,
    ADD COLUMN IF NOT EXISTS token_salt       text,
    ADD COLUMN IF NOT EXISTS delivery_status  text NOT NULL DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS last_sent_at     timestamptz,
    ADD COLUMN IF NOT EXISTS delivery_error    text;

ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_channel_check;
ALTER TABLE invitations ADD CONSTRAINT invitations_channel_check
    CHECK (channel IN ('email', 'sms'));

ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_delivery_status_check;
ALTER TABLE invitations ADD CONSTRAINT invitations_delivery_status_check
    CHECK (delivery_status IN ('pending', 'sent', 'delivery_failed'));

ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_phone_shape;
ALTER TABLE invitations ADD CONSTRAINT invitations_phone_shape
    CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_channel_identity;
ALTER TABLE invitations ADD CONSTRAINT invitations_channel_identity
    CHECK (
        (channel = 'email' AND email IS NOT NULL)
        OR (channel = 'sms' AND phone_e164 IS NOT NULL AND token_salt IS NOT NULL)
    );

-- One pending SMS invitation per (business, phone). Re-inviting supersedes the
-- old row in the same transaction, so two live links can never coexist.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_pending_phone
    ON invitations (business_id, phone_e164)
 WHERE channel = 'sms' AND phone_e164 IS NOT NULL
   AND accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invitations_business_channel
    ON invitations (business_id, channel, created_at DESC);

-- ---------------------------------------------------------------------------
-- A distinct phone-proof purpose + send budget for staff invitations
-- ---------------------------------------------------------------------------
ALTER TABLE mfa_challenges DROP CONSTRAINT IF EXISTS mfa_challenges_purpose_check;
ALTER TABLE mfa_challenges
    ADD CONSTRAINT mfa_challenges_purpose_check CHECK (purpose IN (
        'login',
        'verify_login_phone',
        'change_login_phone',
        'mfa_login',
        'mfa_enrol_sms',
        'step_up_sms',
        'password_recovery',
        'contract_signing',
        'signup',
        'staff_invitation'
    ));

ALTER TABLE auth_login_attempts DROP CONSTRAINT IF EXISTS auth_login_attempts_realm_check;
ALTER TABLE auth_login_attempts ADD CONSTRAINT auth_login_attempts_realm_check
  CHECK (realm IN (
    'tenant_password',
    'platform_admin',
    'directory',
    'mfa_challenge',
    'phone_otp',
    'tenant_telegram',
    'signup',
    'staff_invitation'
  ));

COMMENT ON COLUMN invitations.channel IS
    'Delivery channel of the invitation: legacy email link or phone-first SMS invite (#1581).';
COMMENT ON COLUMN invitations.phone_e164 IS
    'Canonical E.164 mobile the SMS invitation is sent to. Never logged or returned unmasked.';
COMMENT ON COLUMN invitations.token_salt IS
    'Random per-row salt used with token_hash for phone-first invitation links (#1581).';
COMMENT ON COLUMN invitations.delivery_status IS
    'Truthful SMS delivery state for channel=sms: pending, sent or delivery_failed. Never set to sent without a configured provider accepting the message.';
