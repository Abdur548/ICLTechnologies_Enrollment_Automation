import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isUniqueViolation } from "@/db/errors";
import { academies, loginTokens, sessions, students, users, type LinkPurpose } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { normalizePhone } from "@/domain/people";
import { NotFoundError, ValidationError } from "./errors";
import { enqueue } from "./outbox";
import { checkNewPassword, hashPassword, verifyPassword } from "./passwords";
import { appUrl, hashToken, newToken } from "./tokens";

const SESSION_DAYS = 30;
const LOCK_AFTER_FAILURES = 5;
const LOCK_MINUTES = 15;

type EmailedLink = Exclude<LinkPurpose, "login">;

const LINK_LIFETIME_MS: Record<EmailedLink, number> = {
  verify_email: 24 * 3_600_000,
  password_reset: 30 * 60_000,
  set_password: 7 * 86_400_000,
};
const LINK_PATH: Record<EmailedLink, string> = {
  verify_email: "/verify-email",
  password_reset: "/reset-password",
  set_password: "/reset-password",
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Emails are stored trimmed and lower-cased; every lookup goes through this. */
export const normalEmail = (email: string) => email.trim().toLowerCase();

/** Links are shown on screen only in development, where no email is sent. */
const devOnly = (links: string[]) => (process.env.NODE_ENV === "production" ? [] : links);

const badCredentials = () => new ValidationError("bad_credentials", "Email or password is wrong");
const locked = () => new ValidationError("locked", `Too many tries. Try again in ${LOCK_MINUTES} minutes.`);
const emailTaken = () => new ValidationError("email_taken", "This email already has an account. Sign in instead.");

type UserRow = typeof users.$inferSelect;
const actorOf = (u: UserRow): Actor => ({ userId: u.id, role: u.role, academyId: u.academyId, studentId: u.studentId });

async function startSession(db: Db, userId: string, now: Date): Promise<string> {
  const session = newToken();
  await db.insert(sessions).values({ userId, tokenHash: session.hash, expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000) });
  return session.token;
}

// A real hash of a random password, so an unknown email takes as long to refuse as a known one.
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= hashPassword(randomBytes(16).toString("hex")));

/**
 * Sign in with email and password. After 5 wrong passwords in a row the account is locked for
 * 15 minutes. A switched-off academy is reported only to someone who knows the password.
 */
export async function signIn(db: Db, email: string, password: string, now: Date = new Date()): Promise<{ sessionToken: string; actor: Actor }> {
  const [row] = await db
    .select({ user: users, academyActive: academies.active })
    .from(users)
    .leftJoin(academies, eq(academies.id, users.academyId))
    .where(eq(users.email, normalEmail(email)));
  if (!row) {
    await verifyPassword(password, await dummy());
    throw badCredentials();
  }
  const { user } = row;

  // Every try is counted before the password is checked, in one update that skips a locked
  // account, so tries sent all at once cannot get past the limit. A lock that has run out starts
  // the count afresh. A right password then clears the count.
  const tries = sql`case when ${users.lockedUntil} is null then ${users.failedLogins} + 1 else 1 end`;
  const lockEnds = new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString();
  const [counted] = await db
    .update(users)
    .set({
      failedLogins: tries,
      lockedUntil: sql`case when ${tries} >= ${LOCK_AFTER_FAILURES} then ${lockEnds}::timestamptz else null end`,
    })
    .where(and(eq(users.id, user.id), or(isNull(users.lockedUntil), lte(users.lockedUntil, now))))
    .returning({ id: users.id });
  if (!counted) throw locked();
  if (!(await verifyPassword(password, user.passwordHash))) throw badCredentials();
  await db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id));

  if (user.academyId !== null && row.academyActive !== true) {
    throw new ValidationError("academy_off", "This academy's account is switched off");
  }
  return { sessionToken: await startSession(db, user.id, now), actor: actorOf(user) };
}

/**
 * A new student signs up on their academy's page. They are signed in straight away and sent a
 * link to confirm their email, which they must do before they can enroll.
 */
export async function signUpStudent(
  db: Db, academySlug: string, input: { name: string; email: string; phone: string; password: string }, now: Date = new Date(),
): Promise<{ sessionToken: string; devLinks: string[] }> {
  const [academy] = await db.select().from(academies).where(eq(academies.slug, academySlug.trim().toLowerCase()));
  if (!academy || !academy.active) throw new NotFoundError();
  const name = input.name.trim();
  if (!name) throw new ValidationError("name_required", "Enter your full name");
  const email = normalEmail(input.email);
  if (!EMAIL.test(email)) throw new ValidationError("invalid_email", "Enter a valid email address");
  const phone = normalizePhone(input.phone.trim(), academy.country);
  if (!phone) throw new ValidationError("invalid_phone", "Enter a valid WhatsApp number");
  checkNewPassword(input.password);
  const passwordHash = await hashPassword(input.password);

  try {
    return await db.transaction(async (tx) => {
      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (taken) throw emailTaken();
      const [student] = await tx.insert(students).values({ academyId: academy.id, name, email, phone, createdAt: now }).returning({ id: students.id });
      const [user] = await tx
        .insert(users)
        .values({ academyId: academy.id, role: "student", name, email, studentId: student.id, passwordHash, createdAt: now })
        .returning({ id: users.id });
      const link = await issueLink(tx, user.id, "verify_email", now);
      return { sessionToken: await startSession(tx, user.id, now), devLinks: devOnly([link]) };
    });
  } catch (e) {
    if (isUniqueViolation(e, "users_email")) throw emailTaken();
    throw e;
  }
}

/**
 * A one-time link for confirming an email or setting a password. The link is emailed (queued for
 * n8n) when the account belongs to an academy; admins' links are only returned.
 */
export async function issueLink(db: Db, userId: string, purpose: EmailedLink, now: Date = new Date()): Promise<string> {
  const [row] = await db
    .select({ user: users, academy: academies })
    .from(users)
    .leftJoin(academies, eq(academies.id, users.academyId))
    .where(eq(users.id, userId));
  if (!row) throw new NotFoundError();
  const { token, hash } = newToken();
  const [link] = await db
    .insert(loginTokens)
    .values({ userId, purpose, tokenHash: hash, expiresAt: new Date(now.getTime() + LINK_LIFETIME_MS[purpose]) })
    .returning({ id: loginTokens.id });
  const url = appUrl(`${LINK_PATH[purpose]}?token=${token}`);
  if (row.academy && row.user.email) {
    await enqueue(db, {
      key: `link:${link.id}`,
      kind: purpose,
      academyId: row.academy.id,
      sendAt: now.toISOString(),
      to: [{ name: row.user.name, role: "user", email: row.user.email, phone: null }],
      channels: ["email"],
      data: { url, accountName: row.user.name, academyName: row.academy.name },
    });
  }
  return url;
}

/** Use up a link of one of these purposes. Returns its user, or null if unknown, used or expired. */
async function useLink(db: Db, token: string, purposes: EmailedLink[], now: Date): Promise<string | null> {
  const [used] = await db
    .update(loginTokens)
    .set({ usedAt: now })
    .where(and(
      eq(loginTokens.tokenHash, hashToken(token)),
      inArray(loginTokens.purpose, purposes),
      isNull(loginTokens.usedAt),
      gt(loginTokens.expiresAt, now),
    ))
    .returning({ userId: loginTokens.userId });
  return used?.userId ?? null;
}

/** Confirm an email from its link. Works once, within 24 hours. */
export async function verifyEmail(db: Db, token: string, now: Date = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const userId = await useLink(tx, token, ["verify_email"], now);
    if (!userId) return false;
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user.emailVerifiedAt) await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, userId));
    return true;
  });
}

/** Send a fresh confirm-email link, unless the email is already confirmed. */
export async function resendVerification(db: Db, actor: Actor, now: Date = new Date()): Promise<{ devLinks: string[] }> {
  const [user] = await db.select().from(users).where(eq(users.id, actor.userId));
  if (!user || user.emailVerifiedAt) return { devLinks: [] };
  return { devLinks: devOnly([await issueLink(db, user.id, "verify_email", now)]) };
}

/** Email a password-reset link. Answers the same whether or not the email has an account. */
export async function requestPasswordReset(db: Db, email: string, now: Date = new Date()): Promise<{ devLinks: string[] }> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalEmail(email)));
  if (!user) return { devLinks: [] };
  return { devLinks: devOnly([await issueLink(db, user.id, "password_reset", now)]) };
}

/**
 * Set a password from a set-password (invite) or reset link. Confirms the email (the link reached
 * it), clears any lock, retires the account's other set-password and reset links, signs out every
 * other session and signs this one in. A weak password is refused before the link is used, so it
 * can be tried again.
 */
export async function setPasswordWithToken(
  db: Db, token: string, password: string, now: Date = new Date(),
): Promise<{ sessionToken: string; actor: Actor } | null> {
  checkNewPassword(password);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const userId = await useLink(tx, token, ["set_password", "password_reset"], now);
    if (!userId) return null;
    // Any other set-password or reset link for this account stops working too.
    await tx
      .update(loginTokens)
      .set({ usedAt: now })
      .where(and(eq(loginTokens.userId, userId), inArray(loginTokens.purpose, ["set_password", "password_reset"]), isNull(loginTokens.usedAt)));
    const [current] = await tx.select().from(users).where(eq(users.id, userId));
    const [user] = await tx
      .update(users)
      .set({ passwordHash, emailVerifiedAt: current.emailVerifiedAt ?? now, failedLogins: 0, lockedUntil: null })
      .where(eq(users.id, userId))
      .returning();
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    return { sessionToken: await startSession(tx, userId, now), actor: actorOf(user) };
  });
}

export async function getActor(db: Db, sessionToken: string, now: Date = new Date()): Promise<Actor | null> {
  const [row] = await db
    .select({ user: users, academyActive: academies.active })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(academies, eq(academies.id, users.academyId))
    .where(and(eq(sessions.tokenHash, hashToken(sessionToken)), gt(sessions.expiresAt, now)));
  if (!row) return null;
  if (row.user.academyId !== null && row.academyActive !== true) return null;
  return actorOf(row.user);
}

export async function endSession(db: Db, sessionToken: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(sessionToken)));
}
