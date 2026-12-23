import { PGlite } from "@electric-sql/pglite";
import type { Logger } from "drizzle-orm/logger";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as schema from "@/db/schema";
import type { Db } from "@/db/client";

const root = path.resolve(__dirname, "../..");
const migrationsFolder = path.join(root, "drizzle");
const cacheFolder = path.join(root, "node_modules/.cache/icl-enroll-test-db");

let server: Promise<PGlite> | null = null;
let latest = 0;

/** Named after everything that shapes the database, so a changed migration never meets an old copy. */
function snapshotFile(): string {
  const hash = createHash("sha256").update(readFileSync(path.join(root, "node_modules/@electric-sql/pglite/package.json")));
  const migrations = readdirSync(migrationsFolder).filter((f) => f.endsWith(".sql")).sort();
  for (const f of [...migrations, "meta/_journal.json"]) hash.update(f).update(readFileSync(path.join(migrationsFolder, f)));
  return path.join(cacheFolder, `${hash.digest("hex").slice(0, 16)}.tar`);
}

/** Creating and migrating a database takes seconds, so do it once and keep a copy for the next test file. */
async function migratedServer(): Promise<PGlite> {
  const file = snapshotFile();
  if (existsSync(file)) {
    const client = new PGlite({ loadDataDir: new Blob([readFileSync(file)]) });
    await client.waitReady;
    return client;
  }
  const client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  const copy = Buffer.from(await (await client.dumpDataDir("none")).arrayBuffer());
  mkdirSync(cacheFolder, { recursive: true });
  const unfinished = `${file}.${process.pid}`;
  writeFileSync(unfinished, copy);
  try {
    renameSync(unfinished, file);
  } catch {
    rmSync(unfinished, { force: true }); // another test file is using its own copy already
  }
  return client;
}

/**
 * An empty database with every migration applied. Call it once per test: it clears what the test
 * before left, and that test's own handle stops working, so nothing it left running can reach here.
 */
export async function createTestDb(logger?: Logger): Promise<Db> {
  server ??= migratedServer();
  const client = await server;
  const mine = ++latest;
  const { rows } = await client.query<{ name: string }>("select quote_ident(tablename) as name from pg_tables where schemaname = 'public'");
  await client.exec(`truncate ${rows.map((r) => r.name).join(", ")} restart identity cascade`);
  const handle = new Proxy(client, {
    get(target, key) {
      if (mine !== latest && (key === "query" || key === "exec" || key === "transaction")) {
        throw new Error("This test has finished, so its database is gone");
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return drizzle(handle, { schema, logger }) as unknown as Db;
}
