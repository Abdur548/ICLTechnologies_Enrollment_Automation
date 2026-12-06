/**
 * Throwaway stack for the end-to-end test: an in-memory Postgres (PGlite) on a local port,
 * migrated and seeded with one ICL admin, then `next dev` pointed at it.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../src/db/schema";

const DB_PORT = Number(process.env.E2E_DB_PORT ?? 54329);
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3100);

async function main() {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });
  await migrate(db, { migrationsFolder: path.resolve(__dirname, "../drizzle") });
  await db.insert(schema.users).values({ academyId: null, role: "admin", name: "ICL Admin", email: "admin@icl.test" });
  const server = new PGLiteSocketServer({ db: pg, port: DB_PORT, maxConnections: 10 } as ConstructorParameters<typeof PGLiteSocketServer>[0]);
  await server.start();
  console.log(`[e2e] PGlite listening on ${DB_PORT}`);

  const next = spawn("npx", ["next", "dev", "-p", String(APP_PORT)], {
    stdio: "inherit",
    shell: true,
    env: {
      ...process.env,
      DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`,
      DB_POOL_MAX: "1",
      APP_URL: `http://localhost:${APP_PORT}`,
      N8N_API_KEY: "e2e-n8n-key",
      PAYMENTS_API_KEY: "e2e-payments-key",
      APP_SECRET: "e2e-secret",
    },
  });
  const stop = async () => {
    next.kill();
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  next.on("exit", stop);
}

main();
