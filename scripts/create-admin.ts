/**
 * Create an ICL admin (or reuse an existing one) and print a 15-minute sign-in link.
 * Admin links are never emailed: the outbox is per academy, and admins sign in with this script.
 *
 *   npx tsx scripts/create-admin.ts "<name>" <email>
 */
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../src/db/client";
import { loginTokens, users } from "../src/db/schema";
import { appUrl, newToken } from "../src/services/tokens";

async function main() {
  const [name, rawEmail] = process.argv.slice(2);
  if (!name || !rawEmail) {
    console.error('Usage: npx tsx scripts/create-admin.ts "<name>" <email>');
    process.exit(1);
  }
  const email = rawEmail.trim().toLowerCase();
  const db = getDb();
  let [admin] = await db.select().from(users).where(and(isNull(users.academyId), eq(users.email, email)));
  admin ??= (await db.insert(users).values({ academyId: null, role: "admin", name, email }).returning())[0];
  const { token, hash } = newToken();
  await db.insert(loginTokens).values({ userId: admin.id, tokenHash: hash, expiresAt: new Date(Date.now() + 15 * 60_000) });
  console.log(appUrl(`/login/verify?token=${token}`));
  process.exit(0);
}

main();
