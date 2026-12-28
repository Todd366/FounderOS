#!/bin/sh
set -eu
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD must be set for the runtime database role}"

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 --set=app_password="$APP_DB_PASSWORD" <<'SQL'
CREATE ROLE founderos_app LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE founderos TO founderos_app;
GRANT USAGE ON SCHEMA public TO founderos_app;
ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO founderos_app;
ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO founderos_app;
SQL
