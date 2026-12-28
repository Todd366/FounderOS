import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pool } from "./db.js";

async function main() {
  const sql = await readFile(resolve(process.cwd(), "migrations/001_initial.sql"), "utf8");
  await pool.query(sql);
  console.log("FounderOS database migration 001 applied.");
  await pool.end();
}
main().catch(async error => {
  console.error("Database migration failed", error);
  await pool.end();
  process.exitCode = 1;
});
