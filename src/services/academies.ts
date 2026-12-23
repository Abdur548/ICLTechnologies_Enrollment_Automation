import { count, countDistinct, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, courses, enrollments, users } from "@/db/schema";
import { can, type Actor } from "@/domain/permissions";
import { issueLink, normalEmail } from "./auth";
import { ForbiddenError, ValidationError } from "./errors";
import { assertNoPaymentsRunning, stopTakingPayments } from "./safepay/connection";

export type NewAcademy = {
  name: string;
  slug: string;
  timeZone: string;
  currency: "GBP" | "PKR" | "AED";
  country: "GB" | "PK" | "AE";
  ownerName: string;
  ownerEmail: string;
};

function requireAdmin(actor: Actor) {
  if (actor.role !== "admin") throw new ForbiddenError();
}

/** Create an academy and its owner, and email the owner a link to set their password. */
export async function createAcademy(
  db: Db, actor: Actor, input: NewAcademy, now: Date = new Date(),
): Promise<{ academyId: string; ownerUserId: string; setPasswordUrl: string }> {
  requireAdmin(actor);
  const { ownerName, ownerEmail, ...academy } = input;
  const email = normalEmail(ownerEmail);
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (taken) throw new ValidationError("email_taken", "That email already has an account");
  return db.transaction(async (tx) => {
    const [a] = await tx.insert(academies).values({ ...academy, slug: academy.slug.toLowerCase() }).returning({ id: academies.id });
    const [u] = await tx.insert(users).values({ academyId: a.id, role: "owner", name: ownerName.trim(), email }).returning({ id: users.id });
    return { academyId: a.id, ownerUserId: u.id, setPasswordUrl: await issueLink(tx, u.id, "set_password", now) };
  });
}

/** Switching an academy off signs everybody out, so it is refused while its students are being charged automatically. */
export async function setAcademyActive(db: Db, actor: Actor, academyId: string, active: boolean, now: Date = new Date()): Promise<void> {
  requireAdmin(actor);
  if (!active) await stopTakingPayments(db, academyId, now);
  await db.transaction(async (tx) => {
    await tx.update(academies).set({ active }).where(eq(academies.id, academyId));
    // This change keeps students from being sent to Safepay, so now nobody new can turn up any more.
    if (!active) await assertNoPaymentsRunning(tx, academyId, now);
  });
}

export type AcademySettingsPatch = {
  whatsappEnabled?: boolean;
  termsUrl?: string | null;
};

export async function updateAcademySettings(db: Db, actor: Actor, academyId: string, patch: AcademySettingsPatch): Promise<void> {
  if (!can(actor, "academy.settings", { academyId })) throw new ForbiddenError();
  // WhatsApp is a paid add-on that ICL sets up (the academy's Business number and templates in n8n).
  if (patch.whatsappEnabled !== undefined && actor.role !== "admin") throw new ForbiddenError("ICL switches WhatsApp on for you");
  await db.update(academies).set(patch).where(eq(academies.id, academyId));
}

/**
 * Every academy for the admin, with its numbers: student sign-ups, students enrolled in at least one
 * course, and active courses. Individual students' details stay with the academy.
 */
export async function listAcademies(db: Db, actor: Actor) {
  requireAdmin(actor);
  const [rows, signups, enrolled, activeCourses] = await Promise.all([
    db.select().from(academies).orderBy(academies.name),
    db.select({ academyId: users.academyId, n: count() }).from(users).where(eq(users.role, "student")).groupBy(users.academyId),
    db.select({ academyId: enrollments.academyId, n: countDistinct(enrollments.studentId) })
      .from(enrollments).where(eq(enrollments.state, "enrolled")).groupBy(enrollments.academyId),
    db.select({ academyId: courses.academyId, n: count() }).from(courses).where(eq(courses.active, true)).groupBy(courses.academyId),
  ]);
  const of = (counts: { academyId: string | null; n: number }[], academyId: string) => counts.find((c) => c.academyId === academyId)?.n ?? 0;
  return rows.map((a) => ({ ...a, signups: of(signups, a.id), enrolled: of(enrolled, a.id), activeCourses: of(activeCourses, a.id) }));
}

export async function getAcademyBySlug(db: Db, slug: string) {
  const [a] = await db.select().from(academies).where(eq(academies.slug, slug.toLowerCase()));
  return a ?? null;
}
