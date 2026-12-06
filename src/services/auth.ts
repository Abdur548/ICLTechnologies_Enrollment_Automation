import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, guardians, loginTokens, sessions, students, users } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { enqueue } from "./outbox";
import { appUrl, hashToken, newToken } from "./tokens";
import { getAcademyBySlug } from "./academies";

const LOGIN_LINK_MINUTES = 15;
const SESSION_DAYS = 30;

const lower = (s: string) => s.trim().toLowerCase();

async function matchingUsers(db: Db, academySlug: string | null, email: string) {
  const e = lower(email);
  if (academySlug === null) {
    return db.select().from(users).where(and(isNull(users.academyId), eq(users.role, "admin"), eq(sql`lower(${users.email})`, e)));
  }
  const academy = await getAcademyBySlug(db, academySlug);
  if (!academy || !academy.active) return [];
  const staff = await db
    .select()
    .from(users)
    .where(and(eq(users.academyId, academy.id), inArray(users.role, ["owner", "teacher"]), eq(sql`lower(${users.email})`, e)));
  const byGuardian = db.select({ id: guardians.studentId }).from(guardians).where(and(eq(guardians.academyId, academy.id), eq(sql`lower(${guardians.email})`, e)));
  const byStudent = db.select({ id: students.id }).from(students).where(and(eq(students.academyId, academy.id), eq(sql`lower(${students.email})`, e)));
  const learners = await db
    .select()
    .from(users)
    .where(and(eq(users.academyId, academy.id), eq(users.role, "student"), or(inArray(users.studentId, byGuardian), inArray(users.studentId, byStudent))));
  return [...staff, ...learners];
}

/**
 * Passwordless sign-in. Queues one link per matching account; behaves the same whether
 * or not anything matched. Links are returned only outside production, for development.
 */
export async function requestLoginLink(db: Db, academySlug: string | null, email: string, now: Date = new Date()): Promise<{ devLinks: string[] }> {
  const matches = await matchingUsers(db, academySlug, email);
  const links: string[] = [];
  for (const user of matches) {
    const { token, hash } = newToken();
    const [row] = await db
      .insert(loginTokens)
      .values({ userId: user.id, tokenHash: hash, expiresAt: new Date(now.getTime() + LOGIN_LINK_MINUTES * 60_000) })
      .returning({ id: loginTokens.id });
    const url = appUrl(`/login/verify?token=${token}`);
    links.push(url);
    if (user.academyId) {
      await enqueue(db, {
        key: `login:${row.id}`,
        kind: "login_link",
        academyId: user.academyId,
        sendAt: now.toISOString(),
        to: [{ name: user.name, role: "user", email: lower(email), phone: null }],
        channels: ["email"],
        data: { url, accountName: user.name },
      });
    }
  }
  return { devLinks: process.env.NODE_ENV === "production" ? [] : links };
}

export async function consumeLoginLink(db: Db, token: string, now: Date = new Date()): Promise<{ sessionToken: string } | null> {
  return db.transaction(async (tx) => {
    const [used] = await tx
      .update(loginTokens)
      .set({ usedAt: now })
      .where(and(eq(loginTokens.tokenHash, hashToken(token)), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, now)))
      .returning({ userId: loginTokens.userId });
    if (!used) return null;
    const session = newToken();
    await tx.insert(sessions).values({
      userId: used.userId,
      tokenHash: session.hash,
      expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000),
    });
    return { sessionToken: session.token };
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
  return { userId: row.user.id, role: row.user.role, academyId: row.user.academyId, studentId: row.user.studentId };
}

export async function endSession(db: Db, sessionToken: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(sessionToken)));
}
