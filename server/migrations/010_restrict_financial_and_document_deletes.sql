REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM founderos_app;

GRANT DELETE ON TABLE clients, projects, founder_tasks, founder_events TO founderos_app;

REVOKE UPDATE, DELETE ON TABLE invoice_payments FROM founderos_app;
REVOKE UPDATE, DELETE ON TABLE business_document_versions FROM founderos_app;
REVOKE UPDATE, DELETE ON TABLE audit_events FROM founderos_app;
REVOKE ALL ON TABLE schema_migrations FROM founderos_app;

ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public
  REVOKE DELETE ON TABLES FROM founderos_app;
ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO founderos_app;
