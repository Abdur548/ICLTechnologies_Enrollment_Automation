import { and, count, eq, gte, inArray, lte } from "drizzle-orm";
import { DateTime } from "luxon";
import type { Db } from "@/db/client";
import {
  academies, assignments, classSessions, courses, enrollments, guardians, instalments, messageLog, students, users,
} from "@/db/schema";
import { channelsFor, recipientsFor, type MessageJob, type MessageKind, type Recipient } from "@/domain/messages";
import { todayIn } from "@/domain/people";
import {
  assignmentReminderTimes, classReminderTimes, instalmentReminderTimes, leadNudgeTimes, weeklySummaryAt,
} from "@/domain/reminders";
import { DEFAULT_REMINDERS } from "@/domain/settings";
import { formToken, formUrl } from "./tokens";

/** How far ahead to look for classes and deadlines; reminder offsets longer than this are not sent. */
const HORIZON_MS = 31 * 86_400_000;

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
  const owners = (await db.select().from(users).where(and(eq(users.academyId, academy.id), eq(users.role, "owner"))))
    .map((o): Recipient => ({ name: o.name, role: "owner", email: o.email, phone: null }));

  // Students with instalments or enrollments, and their guardians.
  const active = await db
    .select({ enrollment: enrollments, student: students })
    .from(enrollments)
    .innerJoin(students, eq(students.id, enrollments.studentId))
    .where(and(eq(enrollments.academyId, academy.id), inArray(enrollments.state, ["confirmed", "paid", "enrolled"])));
  const studentIds = [...new Set(active.map((a) => a.student.id))];
  const family = studentIds.length ? await db.select().from(guardians).where(inArray(guardians.studentId, studentIds)) : [];
  const recipients = (kind: MessageKind, student: Student) =>
    recipientsFor(kind, {
      student,
      guardians: family.filter((g) => g.studentId === student.id).map((g) => ({ name: g.name, role: "guardian" as const, email: g.email, phone: g.phone })),
      classRemindersTo: academy.classRemindersTo,
      today,
    });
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

  // Instalments still due, paused or not.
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
    const course = courseById.get(enrollment.courseId!)!;
    const data = {
      studentName: student.name, courseName: course.name, number: inst.number, amountMinor: inst.amountMinor,
      currency: academy.currency, dueDate: inst.dueDate, paymentUrl: null,
    };
    for (const t of instalmentReminderTimes(inst.dueDate, student.timeZone ?? academy.timeZone)) {
      if (!inWindow(t.sendAt)) continue;
      if (t.code === "owner7d") jobs.push(job(`owner_overdue:${inst.id}`, "owner_overdue", t.sendAt, owners, data));
      else {
        const kind = t.code === "pre3d" ? "instalment_reminder" : "instalment_overdue";
        jobs.push(job(`inst:${inst.id}:${t.code}`, kind, t.sendAt, recipients(kind, student), data));
      }
    }
  }

  // Leads who haven't sent their details yet.
  const leads = await db
    .select()
    .from(enrollments)
    .where(and(eq(enrollments.academyId, academy.id), eq(enrollments.state, "lead"), gte(enrollments.createdAt, new Date(from.getTime() - 6 * 86_400_000))));
  for (const lead of leads) {
    if (!lead.formTokenExpiresAt || lead.formTokenExpiresAt <= now) continue;
    for (const t of leadNudgeTimes(lead.createdAt, academy.timeZone)) {
      if (!inWindow(t.sendAt)) continue;
      jobs.push(job(`lead:${lead.id}:${t.code}`, "details_link", t.sendAt,
        [{ name: lead.leadName, role: "lead", email: lead.leadEmail, phone: lead.leadPhone }],
        { formUrl: formUrl(formToken(lead.id, lead.formTokenVersion).token), academyName: academy.name, leadName: lead.leadName }));
    }
  }

  // The owner's Monday summary of the week just gone.
  const weekly = weeklySummaryAt(now, academy.timeZone);
  if (inWindow(weekly.sendAt) && owners.length) {
    const weekAgo = new Date(weekly.sendAt.getTime() - 7 * 86_400_000);
    const nextWeek = new Date(weekly.sendAt.getTime() + 7 * 86_400_000);
    const [[newLeads], [newlyEnrolled], [sessionsNext7Days]] = await Promise.all([
      db.select({ n: count() }).from(enrollments).where(and(eq(enrollments.academyId, academy.id), gte(enrollments.createdAt, weekAgo), lte(enrollments.createdAt, weekly.sendAt))),
      db.select({ n: count() }).from(enrollments).where(and(eq(enrollments.academyId, academy.id), gte(enrollments.enrolledAt, weekAgo), lte(enrollments.enrolledAt, weekly.sendAt))),
      db.select({ n: count() }).from(classSessions).where(and(eq(classSessions.academyId, academy.id), eq(classSessions.cancelled, false), gte(classSessions.startsAt, weekly.sendAt), lte(classSessions.startsAt, nextWeek))),
    ]);
    const [overdue] = await db
      .select({ n: count() })
      .from(instalments)
      .innerJoin(enrollments, eq(enrollments.id, instalments.enrollmentId))
      .where(and(eq(instalments.academyId, academy.id), eq(instalments.status, "due"), lte(instalments.dueDate, DateTime.fromISO(today).minus({ days: 1 }).toISODate()!)));
    jobs.push(job(`weekly:${academy.id}:${weekly.isoWeek}`, "owner_weekly", weekly.sendAt, owners, {
      academyName: academy.name, newLeads: newLeads.n, newlyEnrolled: newlyEnrolled.n, overdueInstalments: overdue.n, sessionsNext7Days: sessionsNext7Days.n,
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
