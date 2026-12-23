import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { users } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { getActor, signUpStudent } from "@/services/auth";
import { enrollStudent } from "@/services/enrollment";
import { getCourseForEnrollment } from "@/services/student-view";
import type { Seed } from "./fixtures";

export const tokenOf = (formUrl: string) => formUrl.split("/f/")[1];

/** "Ali Khan" → "ali.khan@example.com", so students with different names never share an email. */
const emailFor = (name: string) => `${name.trim().toLowerCase().split(/\s+/).join(".")}@example.com`;

/** A student who signed up on s.academy's page. Their email is confirmed unless `verified` is false. */
export async function signedUpStudent(
  db: Db, s: Seed, now: Date, opts: { email?: string; name?: string; verified?: boolean } = {},
): Promise<{ actor: Actor; userId: string; studentId: string }> {
  const name = opts.name ?? "Zara Ahmed";
  const { sessionToken } = await signUpStudent(
    db, s.academy.slug, { name, email: opts.email ?? emailFor(name), phone: "+44 7912 345678", password: "password123" }, now,
  );
  const actor = (await getActor(db, sessionToken, now))!;
  if (opts.verified !== false) await db.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, actor.userId));
  return { actor, userId: actor.userId, studentId: actor.studentId! };
}

/** An adult student who signed up and enrolled in s.course (or opts.courseId), agreeing to what the page asks: confirmed, nothing paid. */
export async function confirmedEnrollment(
  db: Db, s: Seed, now: Date, opts: { courseId?: string; studentName?: string; studentEmail?: string } = {},
): Promise<{ enrollmentId: string; actor: Actor }> {
  const name = opts.studentName ?? "Ali Khan";
  const { actor } = await signedUpStudent(db, s, now, { name, email: opts.studentEmail });
  const courseId = opts.courseId ?? s.course.id;
  const { autopayText } = await getCourseForEnrollment(db, actor, courseId, now);
  const { enrollmentId } = await enrollStudent(
    db, actor, courseId, { name, dateOfBirth: "2000-04-01", phone: "+44 7912 345678" }, { ip: "127.0.0.1", autopayText }, now,
  );
  return { enrollmentId, actor };
}
