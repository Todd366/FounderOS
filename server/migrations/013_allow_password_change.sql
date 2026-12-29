REVOKE UPDATE ON TABLE users FROM founderos_app;
GRANT UPDATE (password_hash, session_version) ON TABLE users TO founderos_app;

COMMENT ON COLUMN users.password_hash IS
  'Password verifier updated only through the authenticated password-change workflow.';
