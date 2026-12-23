/**
 * Throwaway local stack, for the end-to-end test and `npm run dev:local`: an in-memory Postgres
 * (PGlite) on a local port, migrated and seeded with the demo academy and accounts
 * (scripts/demo-data.ts), then `next dev` pointed at it.
 * Everything is lost when it stops.
 *
 * With Safepay sandbox keys in .env.local, the demo academy takes cards through Safepay's sandbox.
 * In the end-to-end test a stand-in plays Safepay instead, and those keys are left alone.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "../src/db/client";
import * as schema from "../src/db/schema";
import type { Actor } from "../src/domain/permissions";
import { connectSafepay } from "../src/services/safepay/connection";
import { seedDemo } from "./demo-data";

const DB_PORT = Number(process.env.E2E_DB_PORT ?? 54329);
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3100);
const STAND_IN_PORT = 54330;
const APP_URL = `http://localhost:${APP_PORT}`;
const N8N_API_KEY = "e2e-n8n-key";
const ENV_FILE = path.resolve(__dirname, "../.env.local");

/** The demo academy's Safepay keys, or null when there are none. Also sets what the app needs to use them. */
async function safepayKeys(): Promise<{ publicKey: string; secretKey: string } | null> {
  process.env.SECRETS_KEY = randomBytes(32).toString("base64");
  process.env.SAFEPAY_ENV = "sandbox";
  if (process.env.E2E_FAKE_SAFEPAY === "1") {
    const { FakeSafepay, serveFakeSafepay } = await import("../tests/helpers/fake-safepay");
    const fake = new FakeSafepay();
    await serveFakeSafepay(fake, STAND_IN_PORT);
    process.env.SAFEPAY_URL = `http://127.0.0.1:${STAND_IN_PORT}`;
    process.env.SAFEPAY_TEST_INTERVAL_MINUTES = "0";
    return fake.account();
  }
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  process.env.SAFEPAY_TEST_INTERVAL_MINUTES ??= "3"; // later instalments minutes apart instead of months, to watch them all
  const { SAFEPAY_SANDBOX_PUBLIC_KEY: publicKey, SAFEPAY_SANDBOX_SECRET_KEY: secretKey } = process.env;
  return publicKey && secretKey ? { publicKey, secretKey } : null;
}

/** What the owner would do in Settings. Without Safepay the demo still runs: the owner marks payments as paid. */
async function connectDemo(db: Db, owner: Actor): Promise<void> {
  const keys = await safepayKeys();
  if (!keys) return console.log("[demo] Card payments are off: .env.local has no Safepay sandbox keys");
  try {
    await connectSafepay(db, owner, { ...keys, webhookSecret: null });
    console.log("[demo] Card payments are on, with Safepay's test cards only");
  } catch (e) {
    console.warn(`[demo] Card payments are off. ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function main() {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });
  await migrate(db, { migrationsFolder: path.resolve(__dirname, "../drizzle") });
  await connectDemo(db as unknown as Db, await seedDemo(db as unknown as Db));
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
      APP_URL,
      N8N_API_KEY,
      PAYMENTS_API_KEY: "e2e-payments-key",
    },
  });
  // On a live site n8n collects the reminders every few minutes, and that is when payments are checked too.
  const collecting = setInterval(() => {
    fetch(`${APP_URL}/api/n8n/reminders`, { headers: { "x-icl-key": N8N_API_KEY } }).catch(() => {}); // the app may still be starting
  }, 60_000);
  const stop = async () => {
    clearInterval(collecting);
    next.kill();
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  next.on("exit", stop);
}

main();
