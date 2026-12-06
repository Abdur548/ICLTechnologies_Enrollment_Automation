import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let current: Db | null = null;

/** The app's database. Created on first use from DATABASE_URL. */
export function getDb(): Db {
  if (!current) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    current = drizzle(new Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX) || 10 }), { schema }) as unknown as Db;
  }
  return current;
}

/** Replace the database (tests only). Pass null to go back to DATABASE_URL. */
export function setDb(db: Db | null): void {
  current = db;
}
