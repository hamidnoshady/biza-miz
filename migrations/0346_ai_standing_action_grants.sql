-- Explicit consent for approved non-financial action types. A grant is not RBAC.
CREATE TABLE ai_standing_action_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  actor_user_id text NOT NULL,
  action_type text NOT NULL CHECK (action_type = 'task.status'),
  location_id uuid REFERENCES locations(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  CHECK (expires_at IS NULL OR expires_at > granted_at)
);
CREATE UNIQUE INDEX ai_standing_action_grants_scope
  ON ai_standing_action_grants (
    business_id, actor_user_id, action_type,
    (COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
  );
ALTER TABLE ai_standing_action_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_standing_action_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai_standing_action_grants FOR ALL
  USING (app_rls_bypass() OR business_id = app_current_business())
  WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
