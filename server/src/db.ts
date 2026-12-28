import pg from "pg";
import { config } from "./config.js";

function createPool(connectionString: string) {
  const instance = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: config.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
  });
  instance.on("error", error => {
    console.error("Unexpected PostgreSQL pool error", error);
  });
  return instance;
}

export const pool = createPool(config.DATABASE_URL);
export const migrationPool = config.MIGRATION_DATABASE_URL
  ? createPool(config.MIGRATION_DATABASE_URL)
  : pool;

export async function withTransaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
