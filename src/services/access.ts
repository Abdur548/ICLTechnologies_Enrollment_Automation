import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, courses, courseTeachers } from "@/db/schema";
import { can, type Action, type Actor } from "@/domain/permissions";
import { ForbiddenError, NotFoundError } from "./errors";

/** The academy a non-admin actor works in. Course and student services act only there. */
export function academyOf(actor: Actor): string {
  if (!actor.academyId) throw new ForbiddenError("This action belongs to an academy account");
  return actor.academyId;
}

export async function loadAcademy(db: Db, academyId: string) {
  const [a] = await db.select().from(academies).where(eq(academies.id, academyId));
  if (!a) throw new NotFoundError();
  return a;
}

export async function teacherIdsOf(db: Db, courseId: string): Promise<string[]> {
  const rows = await db.select({ userId: courseTeachers.userId }).from(courseTeachers).where(eq(courseTeachers.courseId, courseId));
  return rows.map((r) => r.userId);
}

/**
 * Load a course the actor may act on. A course in another academy, or one the actor
 * may not use for this action, is reported as not found so its existence doesn't leak.
 */
export async function loadCourseFor(db: Db, actor: Actor, courseId: string, action: Action) {
  const academyId = academyOf(actor);
  const [course] = await db.select().from(courses).where(and(eq(courses.id, courseId), eq(courses.academyId, academyId)));
  if (!course) throw new NotFoundError();
  const teacherIds = await teacherIdsOf(db, courseId);
  if (!can(actor, action, { academyId, courseTeacherIds: teacherIds })) throw new NotFoundError();
  return { course, teacherIds };
}
