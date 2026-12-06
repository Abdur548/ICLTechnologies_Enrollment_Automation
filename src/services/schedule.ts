import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { assignments, classSessions } from "@/db/schema";
import { expandRecurrence, type RecurrenceRule } from "@/domain/recurrence";
import type { Actor } from "@/domain/permissions";
import { academyOf, loadAcademy, loadCourseFor } from "./access";
import { NotFoundError } from "./errors";

export type SeriesInput = Omit<RecurrenceRule, "timeZone"> & { durationMinutes: number; joinUrl: string };

export async function addSessionSeries(db: Db, actor: Actor, courseId: string, rule: SeriesInput): Promise<{ seriesId: string; count: number }> {
  const { course } = await loadCourseFor(db, actor, courseId, "course.write");
  const academy = await loadAcademy(db, course.academyId);
  const starts = expandRecurrence({ ...rule, timeZone: academy.timeZone });
  const seriesId = randomUUID();
  if (starts.length) {
    await db.insert(classSessions).values(
      starts.map((startsAt) => ({
        academyId: course.academyId, courseId, startsAt, durationMinutes: rule.durationMinutes, joinUrl: rule.joinUrl, seriesId,
      })),
    );
  }
  return { seriesId, count: starts.length };
}

export async function addSession(
  db: Db, actor: Actor, courseId: string, input: { startsAt: Date; durationMinutes: number; joinUrl: string },
): Promise<{ sessionId: string }> {
  const { course } = await loadCourseFor(db, actor, courseId, "course.write");
  const [row] = await db.insert(classSessions).values({ ...input, academyId: course.academyId, courseId }).returning({ id: classSessions.id });
  return { sessionId: row.id };
}

async function loadSessionFor(db: Db, actor: Actor, sessionId: string) {
  const academyId = academyOf(actor);
  const [session] = await db.select().from(classSessions).where(and(eq(classSessions.id, sessionId), eq(classSessions.academyId, academyId)));
  if (!session) throw new NotFoundError();
  await loadCourseFor(db, actor, session.courseId, "course.write");
  return session;
}

export async function moveSession(db: Db, actor: Actor, sessionId: string, startsAt: Date): Promise<void> {
  await loadSessionFor(db, actor, sessionId);
  await db.update(classSessions).set({ startsAt }).where(eq(classSessions.id, sessionId));
}

export async function cancelSession(db: Db, actor: Actor, sessionId: string): Promise<void> {
  await loadSessionFor(db, actor, sessionId);
  await db.update(classSessions).set({ cancelled: true }).where(eq(classSessions.id, sessionId));
}

export async function addAssignment(
  db: Db, actor: Actor, courseId: string, input: { title: string; dueAt: Date; submitUrl?: string | null },
): Promise<{ assignmentId: string }> {
  const { course } = await loadCourseFor(db, actor, courseId, "course.write");
  const [row] = await db
    .insert(assignments)
    .values({ academyId: course.academyId, courseId, title: input.title.trim(), dueAt: input.dueAt, submitUrl: input.submitUrl || null })
    .returning({ id: assignments.id });
  return { assignmentId: row.id };
}

export async function listSchedule(db: Db, actor: Actor, courseId: string) {
  await loadCourseFor(db, actor, courseId, "course.read");
  const [sessions, work] = await Promise.all([
    db.select().from(classSessions).where(eq(classSessions.courseId, courseId)).orderBy(asc(classSessions.startsAt)),
    db.select().from(assignments).where(eq(assignments.courseId, courseId)).orderBy(asc(assignments.dueAt)),
  ]);
  return { sessions, assignments: work };
}
