REVOKE UPDATE ON TABLE users FROM founderos_app;
GRANT UPDATE (session_version) ON TABLE users TO founderos_app;

COMMENT ON COLUMN users.session_version IS
  'Incrementing this value revokes every previously issued bearer session for the account.';
