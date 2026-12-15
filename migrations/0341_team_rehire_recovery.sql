-- ============================================================================
-- 0341_team_rehire_recovery.sql — issue #1005: let the owner bring back an
-- offboarded password-role member who has no email (or whose email was only
-- typed into the membership, never verified).
--
-- Two additive columns:
--
--   * `invitations.recovery_user_id` — a recovery invitation belongs to an
--     existing offboarded membership instead of creating a new one. Accepting
--     it runs the ordinary verified-identity ceremony (token → password/MFA →
--     accept) and then restores *that* membership row, with its stored role,
--     permissions, history and the branch policy the owner chose.
--   * `users.email_unverified` — an email an owner set from the member edit
--     form is a contact address, not a verified login identity. Rehire must not
--     silently link an existing global account from it; it goes through the
--     same recovery invitation so the person proves control first. Emails
--     created through the creation/invitation flow keep the default (false),
--     preserving the existing rehire ceremony for retained addresses.
--
-- Rollback: additive; older code ignores both columns.
-- ============================================================================

ALTER TABLE invitations
    ADD COLUMN IF NOT EXISTS recovery_user_id uuid REFERENCES users(id) ON DELETE CASCADE;

-- One live recovery link per membership: re-issuing supersedes the previous
-- one (the service revokes first, under the membership lock), and this index
-- makes a concurrent duplicate impossible at the database too.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_pending_recovery
    ON invitations (business_id, recovery_user_id)
    WHERE recovery_user_id IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email_unverified boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN users.email_unverified IS
    'True when the membership email was set by an owner edit and has not yet been proven through an invitation acceptance.';
