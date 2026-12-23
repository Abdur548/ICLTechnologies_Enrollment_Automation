import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { autopays, courses, courseTeachers, enrollments, instalments, safepayPayments, students, users } from "@/db/schema";
import { autopayLine, coveredNumbers } from "@/domain/autopay";
import { instalmentView, type InstalmentState } from "@/domain/instalments";
import { firstPaymentMade, type EnrollmentState } from "@/domain/lifecycle";
import { ageOn, todayIn } from "@/domain/people";
import { can, type Actor } from "@/domain/permissions";
import { academyOf, loadAcademy, loadCourseFor } from "./access";
import { ForbiddenError } from "./errors";
import { isSafepayConnected } from "./safepay/accounts";

const ATTENTION_DAYS = 7;

export type StudentRow = {
  enrollmentId: string;
  studentName: string;
  courseId: string | null;
  courseName: string | null;
  state: EnrollmentState;
  paused: boolean;
  contact: { email: string | null; phone: string | null };
  needsAttention: boolean;
  /** Payments: only for the owner. */
  instalments?: {
    number: number; amountMinor: number; dueDate: string; state: InstalmentState; daysOverdue: number;
    /** Automatic payments will take it, so it can't be marked by hand. */
    covered: boolean;
    /** Null while unpaid, and where the academy has only one way to be paid. */
    paidBy: "safepay" | "hand" | null;
  }[];
  autopay?: ReturnType<typeof autopayLine>;
  /** Money Safepay took that nothing was due for. */
  extraPayments?: { amountMinor: number; paidAt: Date; ref: string }[];
};

/** Safepay's part in an academy's payments, oldest first. */
async function loadCardPayments(db: Db, academyId: string) {
  const [connected, approvals, payments] = await Promise.all([
    isSafepayConnected(db, academyId),
    db.select().from(autopays).where(eq(autopays.academyId, academyId)).orderBy(asc(autopays.createdAt)),
    db.select().from(safepayPayments)
      .where(and(eq(safepayPayments.academyId, academyId), inArray(safepayPayments.status, ["applied", "extra"])))
      .orderBy(asc(safepayPayments.paidAt)),
  ]);
  return { connected, approvals, payments };
}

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
    .select({ enrollment: enrollments, student: students, courseName: courses.name })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .leftJoin(courses, eq(courses.id, enrollments.courseId))
    .where(and(...conditions))
    .orderBy(asc(enrollments.createdAt));

  const academy = await loadAcademy(db, academyId);
  const today = todayIn(academy.timeZone, now);
  const ids = rows.map((r) => r.enrollment.id);
  const all = ids.length ? await db.select().from(instalments).where(inArray(instalments.enrollmentId, ids)).orderBy(asc(instalments.number)) : [];
  const cards = owner ? await loadCardPayments(db, academyId) : null;
  const staleBefore = now.getTime() - ATTENTION_DAYS * 86_400_000;

  return rows.map(({ enrollment: e, student, courseName }) => {
    const lines = all.filter((i) => i.enrollmentId === e.id);
    const plan = lines.map((i) => ({ number: i.number, amountMinor: i.amountMinor, ...instalmentView(i, firstPaymentMade(e.state), today) }));
    const needsAttention =
      (e.state === "confirmed" && (e.confirmedAt?.getTime() ?? Infinity) <= staleBefore) ||
      plan.some((i) => i.daysOverdue >= ATTENTION_DAYS);
    const row: StudentRow = {
      enrollmentId: e.id,
      studentName: student.name,
      courseId: e.courseId,
      courseName,
      state: e.state,
      paused: e.paused,
      contact: { email: student.email, phone: student.phone },
      needsAttention,
    };
    if (cards) {
      const approvals = cards.approvals.filter((a) => a.enrollmentId === e.id);
      const payments = cards.payments.filter((p) => p.enrollmentId === e.id);
      const covered = coveredNumbers(lines, approvals);
      const paidBy = (line: (typeof lines)[number]) => {
        if (line.status !== "paid") return null;
        if (payments.some((p) => p.status === "applied" && p.number === line.number)) return "safepay";
        return cards.connected && line.externalRef === null ? "hand" : null;
      };
      row.instalments = plan.map((i, n) => ({ ...i, covered: covered.includes(i.number), paidBy: paidBy(lines[n]) }));
      row.autopay = autopayLine(approvals);
      row.extraPayments = payments.filter((p) => p.status === "extra").map((p) => ({ amountMinor: p.amountMinor, paidAt: p.paidAt!, ref: p.ref }));
      row.needsAttention ||= row.extraPayments.length > 0
        || approvals.some((a) => a.status === "failing" || a.status === "stopping")
        || (row.autopay?.tone === "bad" && plan.some((i) => i.state === "overdue")); // Safepay has given up on what is overdue
    }
    return row;
  });
}

export type RosterRow = { studentName: string; age: number | null; email: string | null; phone: string | null; enrolledAt: Date; paused: boolean };

/**
 * The students enrolled in a course, for its teachers and the owner: who they are and how to reach
 * them, never what they pay. Anyone else gets not-found.
 */
export async function courseRoster(db: Db, actor: Actor, courseId: string, now: Date = new Date()): Promise<RosterRow[]> {
  const { course } = await loadCourseFor(db, actor, courseId, "student.read");
  const academy = await loadAcademy(db, course.academyId);
  const today = todayIn(academy.timeZone, now);
  const rows = await db
    .select({ enrollment: enrollments, student: students })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .where(and(eq(enrollments.courseId, course.id), eq(enrollments.state, "enrolled")))
    .orderBy(asc(students.name));
  return rows.map(({ enrollment, student }) => ({
    studentName: student.name,
    age: student.dateOfBirth ? ageOn(student.dateOfBirth, today) : null,
    email: student.email,
    phone: student.phone,
    enrolledAt: enrollment.enrolledAt!,
    paused: enrollment.paused,
  }));
}

export type SignupRow = {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  emailVerified: boolean;
  signedUpAt: Date;
  status: "not_started" | "awaiting_payment";
};

/** Students who signed up but have not paid for a course yet, newest first. For the owner. */
export async function listSignups(db: Db, actor: Actor): Promise<SignupRow[]> {
  const academyId = academyOf(actor);
  if (!can(actor, "payments.view", { academyId })) throw new ForbiddenError();
  const rows = await db
    .select({ user: users, student: students })
    .from(users)
    .innerJoin(students, eq(students.id, users.studentId))
    .where(and(eq(users.academyId, academyId), eq(users.role, "student")))
    .orderBy(desc(users.createdAt), asc(students.name));
  if (rows.length === 0) return [];
  const states = await db
    .select({ studentId: enrollments.studentId, state: enrollments.state })
    .from(enrollments)
    .where(inArray(enrollments.studentId, rows.map((r) => r.student.id)));
  const has = (studentId: string, ...wanted: EnrollmentState[]) => states.some((e) => e.studentId === studentId && wanted.includes(e.state));
  return rows
    .filter(({ student }) => !has(student.id, "paid", "enrolled"))
    .map(({ user, student }) => ({
      userId: user.id,
      name: student.name,
      email: user.email ?? student.email ?? "",
      phone: student.phone,
      emailVerified: user.emailVerifiedAt !== null,
      signedUpAt: user.createdAt,
      status: has(student.id, "confirmed") ? "awaiting_payment" : "not_started",
    }));
}
