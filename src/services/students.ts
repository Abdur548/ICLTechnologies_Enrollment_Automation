import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { courses, courseTeachers, enrollments, instalments, students } from "@/db/schema";
import { teacherIdsOf } from "./access";
import { instalmentStatus, type InstalmentState } from "@/domain/instalments";
import type { EnrollmentState } from "@/domain/lifecycle";
import { todayIn } from "@/domain/people";
import { can, type Actor } from "@/domain/permissions";
import { academyOf, loadAcademy } from "./access";
import { ForbiddenError, NotFoundError } from "./errors";
import { formToken, formUrl } from "./tokens";

const ATTENTION_DAYS = 7;
const FORM_DAYS = 30;

export type StudentRow = {
  enrollmentId: string;
  studentName: string;
  courseId: string | null;
  courseName: string | null;
  state: EnrollmentState;
  paused: boolean;
  contact: { email: string | null; phone: string | null };
  needsAttention: boolean;
  instalments?: { number: number; amountMinor: number; dueDate: string; state: InstalmentState; daysOverdue: number }[];
};

export async function listStudents(db: Db, actor: Actor, filter: { courseId?: string }, now: Date = new Date()): Promise<StudentRow[]> {
  const academyId = academyOf(actor);
  const owner = can(actor, "payments.view", { academyId });
  let courseScope: string[] | null = null;
  if (!owner) {
    if (actor.role !== "teacher" || actor.academyId !== academyId) throw new ForbiddenError();
    const taught = await db.select({ id: courseTeachers.courseId }).from(courseTeachers).where(eq(courseTeachers.userId, actor.userId));
    courseScope = taught.map((t) => t.id);
    if (courseScope.length === 0) return [];
  }

  const conditions = [eq(enrollments.academyId, academyId)];
  if (filter.courseId) conditions.push(eq(enrollments.courseId, filter.courseId));
  if (courseScope) conditions.push(inArray(enrollments.courseId, courseScope));
  const rows = await db
    .select({ enrollment: enrollments, studentName: students.name, courseName: courses.name })
    .from(enrollments)
    .leftJoin(students, eq(students.id, enrollments.studentId))
    .leftJoin(courses, eq(courses.id, enrollments.courseId))
    .where(and(...conditions))
    .orderBy(asc(enrollments.createdAt));

  const academy = await loadAcademy(db, academyId);
  const today = todayIn(academy.timeZone, now);
  const ids = rows.map((r) => r.enrollment.id);
  const all = ids.length ? await db.select().from(instalments).where(inArray(instalments.enrollmentId, ids)).orderBy(asc(instalments.number)) : [];
  const staleBefore = now.getTime() - ATTENTION_DAYS * 86_400_000;

  return rows.map(({ enrollment: e, studentName, courseName }) => {
    const plan = all
      .filter((i) => i.enrollmentId === e.id)
      .map((i) => ({ number: i.number, amountMinor: i.amountMinor, dueDate: i.dueDate, ...instalmentStatus(i, today) }));
    const needsAttention =
      (e.state === "lead" && e.createdAt.getTime() <= staleBefore) ||
      (e.state === "confirmed" && (e.confirmedAt?.getTime() ?? Infinity) <= staleBefore) ||
      plan.some((i) => i.daysOverdue >= ATTENTION_DAYS);
    const row: StudentRow = {
      enrollmentId: e.id,
      studentName: studentName ?? e.leadName,
      courseId: e.courseId,
      courseName,
      state: e.state,
      paused: e.paused,
      contact: { email: e.leadEmail, phone: e.leadPhone },
      needsAttention,
    };
    if (owner) row.instalments = plan;
    return row;
  });
}

/**
 * Issue a fresh details-form link for staff to send themselves; the previous link stops working.
 * Only before confirmation (after that the form page shows payments), and a teacher only for
 * leads or for courses they teach.
 */
export async function newFormLink(db: Db, actor: Actor, enrollmentId: string, now: Date = new Date()): Promise<string> {
  const academyId = academyOf(actor);
  if (!can(actor, "lead.create", { academyId })) throw new ForbiddenError();
  const [current] = await db
    .select({ version: enrollments.formTokenVersion, state: enrollments.state, courseId: enrollments.courseId })
    .from(enrollments)
    .where(and(eq(enrollments.id, enrollmentId), eq(enrollments.academyId, academyId)));
  if (!current || (current.state !== "lead" && current.state !== "details_submitted")) throw new NotFoundError();
  if (current.courseId && !can(actor, "student.read", { academyId, courseTeacherIds: await teacherIdsOf(db, current.courseId) })) {
    throw new NotFoundError();
  }
  const version = current.version + 1;
  const { token, hash } = formToken(enrollmentId, version);
  await db
    .update(enrollments)
    .set({ formTokenHash: hash, formTokenVersion: version, formTokenExpiresAt: new Date(now.getTime() + FORM_DAYS * 86_400_000) })
    .where(eq(enrollments.id, enrollmentId));
  return formUrl(token);
}
