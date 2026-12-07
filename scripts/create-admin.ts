/**
 * Create an ICL admin, or set an existing admin's password.
 * Admins' reset links are never emailed (the outbox is per academy), so this script is how they get in.
 *
 *   npx tsx scripts/create-admin.ts "<name>" <email> <password>
 */
import { eq } from "drizzle-orm";
import { getDb } from "../src/db/client";
import { users } from "../src/db/schema";
import { normalEmail } from "../src/services/auth";
import { checkNewPassword, hashPassword } from "../src/services/passwords";

async function main() {
  const [name, rawEmail, password] = process.argv.slice(2);
  if (!name || !rawEmail || !password) {
    console.error('Usage: npx tsx scripts/create-admin.ts "<name>" <email> <password>');
    process.exit(1);
  }
  checkNewPassword(password);
  const email = normalEmail(rawEmail);
  const db = getDb();
  const passwordHash = await hashPassword(password);
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing && existing.role !== "admin") {
    console.error(`${email} already belongs to a ${existing.role} account`);
    process.exit(1);
  }
  if (existing) {
    await db.update(users).set({ name, passwordHash, failedLogins: 0, lockedUntil: null }).where(eq(users.id, existing.id));
  } else {
    await db.insert(users).values({ academyId: null, role: "admin", name, email, passwordHash, emailVerifiedAt: new Date() });
  }
  console.log(`Admin ${email} can now sign in at /login`);
  process.exit(0);
}

main();
