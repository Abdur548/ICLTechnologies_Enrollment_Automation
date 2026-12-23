import { and, count, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { DateTime } from "luxon";
import type { Db } from "@/db/client";
import {
  academies, assignments, classSessions, courses, enrollments, instalments, messageLog, students, users,
} from "@/db/schema";
import { coveredNumbers, nextPaymentStep } from "@/domain/autopay";
import { firstPaymentMade } from "@/domain/lifecycle";
import { channelsFor, recipientsFor, type MessageJob, type MessageKind, type Recipient } from "@/domain/messages";
import { todayIn } from "@/domain/people";
import {
  assignmentReminderTimes, classReminderTimes, finishPaymentTimes, instalmentReminderTimes, signupNudgeTimes, weeklySummaryAt,
} from "@/domain/reminders";
import { DEFAULT_REMINDERS } from "@/domain/settings";
import { ownerRecipients } from "./recipients";
import { isSafepayConnected } from "./safepay/accounts";
import { loadPayments } from "./safepay/load";
import { appUrl } from "./tokens";

/** How far ahead to look for classes and deadlines; reminder offsets longer than this are not sent. */
const HORIZON_MS = 31 * 86_400_000;
const HOUR_MS = 3_600_000;

type Academy = typeof academies.$inferSelect;
type Student = typeof students.$inferSelect;

/**
 * Every message due between now − lookback and now that hasn't been recorded as sent.
 * Safe to call repeatedly: keys are stable, so n8n never gets two different jobs for one reminder.
 */
export async function dueReminderJobs(db: Db, now: Date, lookbackHours = 6): Promise<MessageJob[]> {
  const from = new Date(now.getTime() - lookbackHours * 3_600_000);
  const inWindow = (d: Date) => d >= from && d <= now;
  const active = await db.select().from(academies).where(eq(academies.active, true));
  const jobs: MessageJob[] = [];
  for (const academy of active) jobs.push(...(await academyJobs(db, academy, now, from, inWindow)));
  if (jobs.length === 0) return [];
  const sent = await db
    .select({ key: messageLog.key })
    .from(messageLog)
    .where(and(inArray(messageLog.key, jobs.map((j) => j.key)), eq(messageLog.status, "sent")));
  const done = new Set(sent.map((s) => s.key));
  return jobs.filter((j) => !done.has(j.key));
}

async function academyJobs(db: Db, academy: Academy, now: Date, from: Date, inWindow: (d: Date) => boolean): Promise<MessageJob[]> {
  const jobs: MessageJob[] = [];
  const today = todayIn(academy.timeZone, now);
  const job = (key: string, kind: MessageKind, sendAt: Date, to: Recipient[], data: MessageJob["data"]): MessageJob => ({
    key, kind, academyId: academy.id, sendAt: sendAt.toISOString(), to, channels: channelsFor(kind, academy), data,
  });

  const courseRows = await db.select().from(courses).where(eq(courses.academyId, academy.id));
  const courseById = new Map(courseRows.map((c) => [c.id, c]));
  const owners = await ownerRecipients(db, academy.id);

  // Students with live enrollments.
  const active = await db
    .select({ enrollment: enrollments, student: students })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .where(and(eq(enrollments.academyId, academy.id), inArray(enrollments.state, ["confirmed", "paid", "enrolled"])));
  const recipients = (kind: MessageKind, student: Student) => recipientsFor(kind, student);
  const enrolled = active.filter((a) => a.enrollment.state === "enrolled");
  const horizon = new Date(now.getTime() + HORIZON_MS);

  // Class reminders: enrolled and not paused.
  const sessions = await db
    .select()
    .from(classSessions)
    .where(and(eq(classSessions.academyId, academy.id), eq(classSessions.cancelled, false), gte(classSessions.startsAt, from), lte(classSessions.startsAt, horizon)));
  for (const session of sessions) {
    if (session.startsAt <= now) continue; // never remind about a class that has started
    const course = courseById.get(session.courseId)!;
    const settings = course.reminderSettings ?? DEFAULT_REMINDERS;
    for (const { enrollment, student } of enrolled) {
      if (enrollment.courseId !== course.id || enrollment.paused) continue;
      for (const t of classReminderTimes(session.startsAt, settings.classMinutesBefore)) {
        if (!inWindow(t.sendAt)) continue;
        jobs.push(job(`class:${session.id}:${session.startsAt.toISOString()}:${enrollment.id}:${t.code}`, "class_reminder", t.sendAt,
          recipients("class_reminder", student),
          { studentName: student.name, courseName: course.name, startsAt: session.startsAt.toISOString(), durationMinutes: session.durationMinutes, joinUrl: session.joinUrl }));
      }
    }
  }

  // Assignment reminders: enrolled students, in each student's own time zone.
  const work = await db
    .select()
    .from(assignments)
    .where(and(eq(assignments.academyId, academy.id), gte(assignments.dueAt, from), lte(assignments.dueAt, horizon)));
  for (const a of work) {
    if (a.dueAt <= now) continue; // never remind about work already due
    const course = courseById.get(a.courseId)!;
    const settings = course.reminderSettings ?? DEFAULT_REMINDERS;
    for (const { enrollment, student } of enrolled) {
      if (enrollment.courseId !== course.id) continue;
      const tz = student.timeZone ?? academy.timeZone;
      for (const t of assignmentReminderTimes(a.dueAt, settings.assignmentMinutesBefore, settings.assignmentMorningOf, tz)) {
        if (!inWindow(t.sendAt)) continue;
        jobs.push(job(`assign:${a.id}:${a.dueAt.toISOString()}:${enrollment.id}:${t.code}`, "assignment_reminder", t.sendAt,
          recipients("assignment_reminder", student),
          { studentName: student.name, courseName: course.name, title: a.title, dueAt: a.dueAt.toISOString(), submitUrl: a.submitUrl }));
      }
    }
  }

  const byCard = await isSafepayConnected(db, academy.id);
  const payPage = (enrollmentId: string) => (byCard ? appUrl(`/me/pay/${enrollmentId}`) : null);

  // Instalments still due, paused or not. Until the first payment, only instalment 1 is chased:
  // the later ones have no real date until it is paid.
  const dueSoon = await db
    .select()
    .from(instalments)
    .where(and(
      eq(instalments.academyId, academy.id),
      eq(instalments.status, "due"),
      gte(instalments.dueDate, DateTime.fromISO(today).minus({ days: 9 }).toISODate()!),
      lte(instalments.dueDate, DateTime.fromISO(today).plus({ days: 4 }).toISODate()!),
    ));
  for (const inst of dueSoon) {
    const row = active.find((a) => a.enrollment.id === inst.enrollmentId);
    if (!row) continue;
    const { student, enrollment } = row;
    if (inst.number > 1 && !firstPaymentMade(enrollment.state)) continue;
    const times = instalmentReminderTimes(inst.dueDate, student.timeZone ?? academy.timeZone).filter((t) => inWindow(t.sendAt));
    if (times.length === 0) continue;
    const course = courseById.get(enrollment.courseId!)!;
    const line = { studentName: student.name, courseName: course.name, number: inst.number, amountMinor: inst.amountMinor, currency: academy.currency };
    const payments = byCard ? await loadPayments(db, enrollment.id) : null;
    const automatic = payments !== null && coveredNumbers(payments.plan, payments.autopays).includes(inst.number);
    for (const t of times) {
      if (t.code === "owner7d") {
        jobs.push(job(`owner_overdue:${inst.id}`, "owner_overdue", t.sendAt, owners, { ...line, dueDate: inst.dueDate, paymentUrl: null }));
      } else if (automatic) {
        // Nobody is charged without having heard the amount and the date. If the charge fails, they hear that when it happens.
        if (t.code !== "pre3d") continue;
        jobs.push(job(`inst:${inst.id}:charge:${inst.dueDate}`, "autopay_notice", t.sendAt, recipients("autopay_notice", student),
          { ...line, chargeDate: inst.dueDate }));
      } else if (!byCard || inst.number > 1) { // paying the first by card has its own messages, below
        const kind = t.code === "pre3d" ? "instalment_reminder" : "instalment_overdue";
        jobs.push(job(`inst:${inst.id}:${t.code}`, kind, t.sendAt, recipients(kind, student),
          { ...line, dueDate: inst.dueDate, paymentUrl: payPage(enrollment.id) }));
      }
    }
  }

  // Where students pay by card, most do it while they enroll. The rest are asked an hour later, and
  // nudged on the next morning and the third: to make the first payment, or, once that is in, to
  // approve automatic payments.
  for (const { enrollment, student } of byCard ? active : []) {
    const paid = firstPaymentMade(enrollment.state);
    const since = paid ? enrollment.enrolledAt : enrollment.confirmedAt;
    if (!since) continue;
    const request = !paid && inWindow(new Date(since.getTime() + HOUR_MS));
    const nudges = finishPaymentTimes(since, student.timeZone ?? academy.timeZone).filter((t) => inWindow(t.sendAt));
    if (!request && nudges.length === 0) continue;
    const { plan, agreed, autopays } = await loadPayments(db, enrollment.id);
    const step = nextPaymentStep(plan, agreed, autopays);
    if (!step || (paid && step.kind === "pay")) continue; // paying a later instalment has the reminders above
    const data = {
      studentName: student.name, courseName: courseById.get(enrollment.courseId!)!.name, amountMinor: step.amountMinor, currency: academy.currency,
      paymentUrl: payPage(enrollment.id),
    };
    if (request) {
      jobs.push(job(`enr:${enrollment.id}:payment_request`, "payment_request", new Date(since.getTime() + HOUR_MS), recipients("payment_request", student),
        { ...data, dueDate: plan[0].dueDate, instalmentCount: plan.length }));
    }
    for (const t of nudges) {
      jobs.push(job(`finish:${enrollment.id}:${enrollment.state}:${t.code}`, "finish_payment", t.sendAt, recipients("finish_payment", student),
        { ...data, step: step.kind }));
    }
  }

  // Students who signed up in the last week but have no enrollment at all.
  const signups = await db
    .select({ user: users, student: students })
    .from(users)
    .innerJoin(students, eq(students.id, users.studentId))
    .leftJoin(enrollments, eq(enrollments.studentId, users.studentId))
    .where(and(
      eq(users.academyId, academy.id), eq(users.role, "student"), isNull(enrollments.id),
      gte(users.createdAt, new Date(from.getTime() - 6 * 86_400_000)),
    ));
  for (const { user, student } of signups) {
    for (const t of signupNudgeTimes(user.createdAt, academy.timeZone)) {
      if (!inWindow(t.sendAt)) continue;
      jobs.push(job(`signup:${user.id}:${t.code}`, "enroll_nudge", t.sendAt, recipients("enroll_nudge", student),
        { studentName: student.name, academyName: academy.name, dashboardUrl: appUrl("/me") }));
    }
  }

  // The owner's Monday summary of the week just gone.
  const weekly = weeklySummaryAt(now, academy.timeZone);
  if (inWindow(weekly.sendAt) && owners.length) {
    const weekAgo = new Date(weekly.sendAt.getTime() - 7 * 86_400_000);
    const nextWeek = new Date(weekly.sendAt.getTime() + 7 * 86_400_000);
    const [[newSignups], [newlyEnrolled], [sessionsNext7Days]] = await Promise.all([
      db.select({ n: count() }).from(users).where(and(eq(users.academyId, academy.id), eq(users.role, "student"), gte(users.createdAt, weekAgo), lte(users.createdAt, weekly.sendAt))),
      db.select({ n: count() }).from(enrollments).where(and(eq(enrollments.academyId, academy.id), gte(enrollments.enrolledAt, weekAgo), lte(enrollments.enrolledAt, weekly.sendAt))),
      db.select({ n: count() }).from(classSessions).where(and(eq(classSessions.academyId, academy.id), eq(classSessions.cancelled, false), gte(classSessions.startsAt, weekly.sendAt), lte(classSessions.startsAt, nextWeek))),
    ]);
    const [overdue] = await db
      .select({ n: count() })
      .from(instalments)
      .innerJoin(enrollments, eq(enrollments.id, instalments.enrollmentId))
      .where(and(
        eq(instalments.academyId, academy.id), eq(instalments.status, "due"), lte(instalments.dueDate, DateTime.fromISO(today).minus({ days: 1 }).toISODate()!),
        or(eq(instalments.number, 1), inArray(enrollments.state, ["paid", "enrolled"])), // later ones count once the first is paid
      ));
    jobs.push(job(`weekly:${academy.id}:${weekly.isoWeek}`, "owner_weekly", weekly.sendAt, owners, {
      academyName: academy.name, newSignups: newSignups.n, newlyEnrolled: newlyEnrolled.n, overdueInstalments: overdue.n, sessionsNext7Days: sessionsNext7Days.n,
    }));
  }

  return jobs;
}

export async function recordSent(
  db: Db, input: { key: string; channel: "email" | "whatsapp"; status: "sent" | "failed" }, now: Date = new Date(),
): Promise<void> {
  await db
    .insert(messageLog)
    .values({ key: input.key, channel: input.channel, status: input.status, at: now })
    .onConflictDoUpdate({ target: [messageLog.key, messageLog.channel], set: { status: input.status, at: now } });
}
