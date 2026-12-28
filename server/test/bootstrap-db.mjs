import pg from "pg";

const adminUrl = process.env.MIGRATION_DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!adminUrl || !appPassword) throw new Error("Migration URL and runtime password are required");

const pool = new pg.Pool({ connectionString: adminUrl });
try {
  const escaped = appPassword.replaceAll("'", "''");
  await pool.query(`CREATE ROLE founderos_app LOGIN PASSWORD '${escaped}'`);
  await pool.query("GRANT CONNECT ON DATABASE founderos TO founderos_app");
  await pool.query("GRANT USAGE ON SCHEMA public TO founderos_app");
  await pool.query("ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO founderos_app");
  await pool.query("ALTER DEFAULT PRIVILEGES FOR ROLE founderos_admin IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO founderos_app");
} finally {
  await pool.end();
}
