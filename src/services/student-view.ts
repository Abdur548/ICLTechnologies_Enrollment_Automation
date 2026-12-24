import { and, asc, count, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, assignments, classSessions, courses, enrollments, instalments, students, users } from "@/db/schema";
import { describeAutopay, summariseSchedule } from "@/domain/format";
import { autopayLine, nextPaymentStep, type PaymentStep } from "@/domain/autopay";
import { generateInstalments, instalmentView, type InstalmentState, type PlannedInstalment } from "@/domain/instalments";
import { firstPaymentMade, type EnrollmentState } from "@/domain/lifecycle";
import { todayIn } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { cleanDetails, isUuid } from "./enrollment";
import { ForbiddenError, NotFoundError } from "./errors";
import { isSafepayConnected } from "./safepay/accounts";
import { loadPayments } from "./safepay/load";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const DUE_DATES_MS = 30 * DAY_MS;
const LIVE: EnrollmentState[] = ["confirmed", "paid", "enrolled"];

type Academy = typeof academies.$inferSelect;
type ClassItem = { courseName: string; startsAt: Date; durationMinutes: number; joinUrl: string | null };

export type OpenCourse = {
  courseId: string;
  name: string;
  priceMinor: number;
  startDate: string;
  endDate: string;
  schedule: string;
  plan: PlannedInstalment[];
  full: boolean;
};

export type StudentDashboard = {
  student: { name: string; email: string; phone: string | null; dateOfBirth: string | null };
  emailVerified: boolean;
  academy: { name: string; timeZone: string; currency: "GBP" | "PKR" | "AED"; termsUrl: string | null };
  nextClass: ClassItem | null;
  week: ClassItem[]; // the next 7 days
  dueDates: { courseName: string; title: string; dueAt: Date; submitUrl: string | null }[]; // the next 30 days
  enrollments: {
    enrollmentId: string;
    courseName: string;
    state: EnrollmentState;
    paused: boolean;
    instalments: { number: number; amountMinor: number; dueDate: string; state: InstalmentState }[];
    /** What the student does next about paying by card, and how automatic payments stand. Null when the academy doesn't take cards here. */
    payment: {
      step: PaymentStep | null;
      autopay: { text: string; tone: string; next: { amountMinor: number; on: string } | null } | null;
    } | null;
  }[];
  openCourses: OpenCourse[]; // active courses not already enrolled in (or awaiting payment)
};

/** The signed-in student, their account and academy. Anyone else may not use the student pages. */
async function loadStudent(db: Db, actor: Actor) {
  if (actor.role !== "student" || !actor.studentId || !actor.academyId) throw new ForbiddenError();
  const [row] = await db
    .select({ student: students, user: users, academy: academies })
    .from(users)
    .innerJoin(students, eq(students.id, users.studentId))
    .innerJoin(academies, eq(academies.id, students.academyId))
    .where(and(eq(users.id, actor.userId), eq(students.id, actor.studentId), eq(students.academyId, actor.academyId)));
  if (!row) throw new ForbiddenError();
  return row;
}

const studentSummary = (student: typeof students.$inferSelect, user: typeof users.$inferSelect) => ({
  name: student.name, email: user.email ?? student.email ?? "", phone: student.phone, dateOfBirth: student.dateOfBirth,
});
const academySummary = (a: Academy) => ({ name: a.name, timeZone: a.timeZone, currency: a.currency, termsUrl: a.termsUrl });

/**
 * The academy's active courses this student can still join (optionally just one), each with its
 * weekly pattern, the instalments they would pay starting today, and whether every seat is taken.
 */
async function openCourses(db: Db, academy: Academy, studentId: string, today: string, now: Date, onlyCourseId?: string): Promise<OpenCourse[]> {
  const conditions = [eq(courses.academyId, academy.id), eq(courses.active, true)];
  if (onlyCourseId) conditions.push(eq(courses.id, onlyCourseId));
  const [active, mine] = await Promise.all([
    db.select().from(courses).where(and(...conditions)).orderBy(asc(courses.startDate), asc(courses.name)),
    db.select({ courseId: enrollments.courseId }).from(enrollments).where(and(eq(enrollments.studentId, studentId), inArray(enrollments.state, LIVE))),
  ]);
  const joined = new Set(mine.map((m) => m.courseId));
  const open = active.filter((c) => !joined.has(c.id));
  if (open.length === 0) return [];
  const ids = open.map((c) => c.id);
  const [upcoming, seats] = await Promise.all([
    db.select({ courseId: classSessions.courseId, startsAt: classSessions.startsAt, seriesId: classSessions.seriesId })
      .from(classSessions)
      .where(and(inArray(classSessions.courseId, ids), eq(classSessions.cancelled, false), gte(classSessions.startsAt, now))),
    db.select({ courseId: enrollments.courseId, taken: count() })
      .from(enrollments)
      .where(and(inArray(enrollments.courseId, ids), inArray(enrollments.state, ["paid", "enrolled"])))
      .groupBy(enrollments.courseId),
  ]);
  // One-off classes aren't part of a weekly pattern, unless the course has no repeating ones.
  const weeklyStarts = (courseId: string) => {
    const classes = upcoming.filter((x) => x.courseId === courseId);
    const repeating = classes.filter((x) => x.seriesId);
    return (repeating.length > 0 ? repeating : classes).map((x) => x.startsAt);
  };
  return open.map((c) => ({
    courseId: c.id,
    name: c.name,
    priceMinor: c.priceMinor,
    startDate: c.startDate,
    endDate: c.endDate,
    schedule: summariseSchedule(weeklyStarts(c.id), academy.timeZone),
    plan: generateInstalments(c.paymentPlan, c.priceMinor, today),
    full: c.seatLimit != null && (seats.find((x) => x.courseId === c.id)?.taken ?? 0) >= c.seatLimit,
  }));
}

async function cardPaymentsOf(db: Db, enrollmentId: string): Promise<NonNullable<StudentDashboard["enrollments"][number]["payment"]>> {
  const { plan, agreed, autopays } = await loadPayments(db, enrollmentId);
  const line = autopayLine(autopays);
  return { step: nextPaymentStep(plan, agreed, autopays), autopay: line && { text: line.text, tone: line.tone, next: line.next } };
}

/**
 * Everything on the student's dashboard. Classes and due dates come only from enrolled courses;
 * a class still in progress counts as coming up, and a paused course hides its join links.
 */
export async function getStudentDashboard(db: Db, actor: Actor, now: Date = new Date()): Promise<StudentDashboard> {
  const { student, user, academy } = await loadStudent(db, actor);
  const today = todayIn(academy.timeZone, now);
  const mine = await db
    .select({ enrollment: enrollments, course: courses })
    .from(enrollments)
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .where(and(eq(enrollments.studentId, student.id), inArray(enrollments.state, LIVE)))
    .orderBy(asc(enrollments.createdAt));
  const ids = mine.map((m) => m.enrollment.id);
  const enrolled = mine.filter((m) => m.enrollment.state === "enrolled");
  const courseIds = enrolled.map((m) => m.course.id);
  const [plans, sessions, work, open] = await Promise.all([
    ids.length ? db.select().from(instalments).where(inArray(instalments.enrollmentId, ids)).orderBy(asc(instalments.number)) : [],
    courseIds.length
      ? db.select().from(classSessions)
        .where(and(inArray(classSessions.courseId, courseIds), eq(classSessions.cancelled, false), gte(classSessions.startsAt, new Date(now.getTime() - DAY_MS))))
        .orderBy(asc(classSessions.startsAt))
      : [],
    courseIds.length
      ? db.select().from(assignments)
        .where(and(inArray(assignments.courseId, courseIds), gte(assignments.dueAt, now), lte(assignments.dueAt, new Date(now.getTime() + DUE_DATES_MS))))
        .orderBy(asc(assignments.dueAt))
      : [],
    openCourses(db, academy, student.id, today, now),
  ]);

  const byCard = ids.length > 0 && (await isSafepayConnected(db, academy.id));
  const cardPayments = new Map(byCard ? await Promise.all(ids.map(async (id) => [id, await cardPaymentsOf(db, id)] as const)) : []);

  const byCourse = new Map(enrolled.map((m) => [m.course.id, m]));
  const classes: ClassItem[] = sessions
    .filter((x) => x.startsAt.getTime() + x.durationMinutes * 60_000 > now.getTime()) // not over yet
    .map((x) => {
      const { enrollment, course } = byCourse.get(x.courseId)!;
      return { courseName: course.name, startsAt: x.startsAt, durationMinutes: x.durationMinutes, joinUrl: enrollment.paused ? null : x.joinUrl };
    });

  return {
    student: studentSummary(student, user),
    emailVerified: user.emailVerifiedAt !== null,
    academy: academySummary(academy),
    nextClass: classes[0] ?? null,
    week: classes.filter((c) => c.startsAt.getTime() < now.getTime() + WEEK_MS),
    dueDates: work.map((a) => ({ courseName: byCourse.get(a.courseId)!.course.name, title: a.title, dueAt: a.dueAt, submitUrl: a.submitUrl })),
    enrollments: mine.map(({ enrollment, course }) => ({
      enrollmentId: enrollment.id,
      courseName: course.name,
      state: enrollment.state,
      paused: enrollment.paused,
      instalments: plans
        .filter((i) => i.enrollmentId === enrollment.id)
        .map((i) => {
          const { dueDate, state } = instalmentView(i, firstPaymentMade(enrollment.state), today);
          return { number: i.number, amountMinor: i.amountMinor, dueDate, state };
        }),
      payment: cardPayments.get(enrollment.id) ?? null,
    })),
    openCourses: open,
  };
}

/**
 * One course the student can join, for the enrollment page, with what the page needs to prefill.
 * `payOnline`: they pay by card on Safepay's page. `autopayText`: the automatic payments they must agree to first, if any.
 */
export async function getCourseForEnrollment(db: Db, actor: Actor, courseId: string, now: Date = new Date()) {
  const { student, user, academy } = await loadStudent(db, actor);
  if (!isUuid(courseId)) throw new NotFoundError();
  const [course] = await openCourses(db, academy, student.id, todayIn(academy.timeZone, now), now, courseId);
  if (!course) throw new NotFoundError();
  const payOnline = await isSafepayConnected(db, academy.id);
  return {
    academy: academySummary(academy), course, student: studentSummary(student, user), emailVerified: user.emailVerifiedAt !== null,
    payOnline, autopayText: payOnline ? describeAutopay(course.plan, academy.currency) : null,
  };
}

/** A student corrects their own name, WhatsApp number and date of birth. */
export async function updateMyDetails(
  db: Db, actor: Actor, input: { name: string; phone: string; dateOfBirth: string | null }, now: Date = new Date(),
): Promise<void> {
  const { student, academy } = await loadStudent(db, actor);
  const details = cleanDetails(input, academy, todayIn(academy.timeZone, now));
  await db.transaction(async (tx) => {
    await tx.update(students).set(details).where(eq(students.id, student.id));
    await tx.update(users).set({ name: details.name }).where(eq(users.id, actor.userId));
  });
}
