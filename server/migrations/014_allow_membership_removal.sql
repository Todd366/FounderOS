ALTER TABLE business_memberships ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_business_memberships_active_user ON business_memberships (user_id, business_id) WHERE revoked_at IS NULL;
