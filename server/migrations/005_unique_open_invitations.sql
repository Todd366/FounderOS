UPDATE business_invitations
SET revoked_at=now()
WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=now();

CREATE UNIQUE INDEX IF NOT EXISTS business_invitations_one_open_per_email
  ON business_invitations(business_id,email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
