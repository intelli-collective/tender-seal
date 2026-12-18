import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function connect() {
  const pool = new Pool({
    connectionString: requireEnv("DATABASE_URL"),
    max: 10,
  });
  return { pool, database: drizzle(pool, { schema }) };
}

let connection: ReturnType<typeof connect> | undefined;

export function database() {
  return (connection ??= connect()).database;
}

export async function closeDatabase() {
  await connection?.pool.end();
  connection = undefined;
}
