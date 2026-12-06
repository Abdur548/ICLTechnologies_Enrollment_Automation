import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Db } from "@/db/client";
import { assignments, classSessions, courses, enrollments, students } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { ForbiddenError } from "./errors";

const WINDOW_MS = 14 * 86_400_000;

export type StudentHome = {
  studentName: string;
  courses: {
    courseName: string;
    paused: boolean;
    sessions: { startsAt: Date; durationMinutes: number; joinUrl: string | null }[];
    assignments: { title: string; dueAt: Date; submitUrl: string | null }[];
  }[];
};

/** A student's enrolled courses with the next 14 days of classes and due dates. Paused courses hide join links. */
export async function getStudentHome(db: Db, actor: Actor, now: Date = new Date()): Promise<StudentHome> {
  if (actor.role !== "student" || !actor.studentId || !actor.academyId) throw new ForbiddenError();
  const [student] = await db.select().from(students).where(and(eq(students.id, actor.studentId), eq(students.academyId, actor.academyId)));
  if (!student) throw new ForbiddenError();
  const rows = await db
    .select({ enrollment: enrollments, course: courses })
    .from(enrollments)
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .where(and(eq(enrollments.studentId, student.id), eq(enrollments.state, "enrolled")));
  const courseIds = rows.map((r) => r.course.id);
  const until = new Date(now.getTime() + WINDOW_MS);
  const [sessions, work] = courseIds.length
    ? await Promise.all([
        db.select().from(classSessions)
          .where(and(inArray(classSessions.courseId, courseIds), eq(classSessions.cancelled, false), gte(classSessions.startsAt, now), lte(classSessions.startsAt, until)))
          .orderBy(asc(classSessions.startsAt)),
        db.select().from(assignments)
          .where(and(inArray(assignments.courseId, courseIds), gte(assignments.dueAt, now), lte(assignments.dueAt, until)))
          .orderBy(asc(assignments.dueAt)),
      ])
    : [[], []];
  return {
    studentName: student.name,
    courses: rows.map(({ enrollment, course }) => ({
      courseName: course.name,
      paused: enrollment.paused,
      sessions: sessions
        .filter((x) => x.courseId === course.id)
        .map((x) => ({ startsAt: x.startsAt, durationMinutes: x.durationMinutes, joinUrl: enrollment.paused ? null : x.joinUrl })),
      assignments: work.filter((a) => a.courseId === course.id).map((a) => ({ title: a.title, dueAt: a.dueAt, submitUrl: a.submitUrl })),
    })),
  };
}
