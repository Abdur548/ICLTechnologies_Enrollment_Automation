import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, autopays, consents, courses, enrollments, instalments, safepayPayments, students } from "@/db/schema";
import { isUuid } from "../enrollment";
import { NotFoundError } from "../errors";

export type EnrollmentPayments = Awaited<ReturnType<typeof loadPayments>>;

/** One enrollment with everything about its payments: the plan in order, and Safepay's part of it, oldest first. */
export async function loadPayments(db: Db, enrollmentId: string) {
  if (!isUuid(enrollmentId)) throw new NotFoundError();
  const [row] = await db
    .select({ enrollment: enrollments, academy: academies, course: courses, student: students })
    .from(enrollments)
    .innerJoin(academies, eq(academies.id, enrollments.academyId))
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .where(eq(enrollments.id, enrollmentId));
  if (!row) throw new NotFoundError();
  // One at a time: inside a transaction they share one connection.
  const plan = await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(asc(instalments.number));
  const approvals = await db.select().from(autopays).where(eq(autopays.enrollmentId, enrollmentId)).orderBy(asc(autopays.createdAt));
  const payments = await db.select().from(safepayPayments).where(eq(safepayPayments.enrollmentId, enrollmentId)).orderBy(asc(safepayPayments.createdAt));
  const agreements = await db.select({ id: consents.id }).from(consents).where(and(eq(consents.enrollmentId, enrollmentId), isNotNull(consents.autopayAgreedAt)));
  return { ...row, plan, autopays: approvals, payments, agreed: agreements.length > 0 };
}
