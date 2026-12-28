import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrationPool } from "./db.js";

async function main() {
  const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
  const client = await migrationPool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [741902761]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const files = (await readdir(directory)).filter(name => /^\d+.*\.sql$/.test(name)).sort();
    for (const file of files) {
      const exists = await client.query("SELECT 1 FROM schema_migrations WHERE version=$1", [file]);
      if (exists.rowCount) continue;
      const sql = await (await import("node:fs/promises")).readFile(join(directory, file), "utf8");
      console.log("Applying migration", file);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(version) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    console.log("FounderOS database migrations are current.");
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [741902761]).catch(() => undefined);
    client.release();
    if (migrationPool !== undefined) await migrationPool.end();
  }
}
main().catch(error => {
  console.error("Database migration failed", error);
  process.exitCode = 1;
});
