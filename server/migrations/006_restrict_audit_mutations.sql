DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='founderos_app') THEN
    REVOKE UPDATE, DELETE ON TABLE audit_events FROM founderos_app;
  END IF;
END;
$$;
