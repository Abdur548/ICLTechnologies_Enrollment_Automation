import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import * as schema from "@/db/schema";
import type { Db } from "@/db/client";

let migrated: Promise<File | Blob> | null = null;

/** Migrate once per test worker, then clone that data directory for every test. */
function migratedSnapshot(): Promise<File | Blob> {
  migrated ??= (async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: path.resolve(__dirname, "../../drizzle") });
    const dump = await client.dumpDataDir("none");
    await client.close();
    return dump;
  })();
  return migrated;
}

/** A fresh in-memory Postgres with every migration applied. */
export async function createTestDb(): Promise<Db> {
  const client = new PGlite({ loadDataDir: await migratedSnapshot() });
  return drizzle(client, { schema }) as unknown as Db;
}
