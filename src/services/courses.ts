import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { courses, courseTeachers, users } from "@/db/schema";
import { generateInstalments, type PaymentPlan } from "@/domain/instalments";
import { can, type Actor } from "@/domain/permissions";
import { DEFAULT_REMINDERS, type ReminderSettings } from "@/domain/settings";
import { academyOf, loadAcademy, loadCourseFor } from "./access";
import { issueLink, normalEmail } from "./auth";
import { ForbiddenError, ValidationError } from "./errors";

export { DEFAULT_REMINDERS, type ReminderSettings };

export type NewCourse = {
  name: string;
  priceMinor: number;
  startDate: string;
  endDate: string;
  seatLimit?: number | null;
  paymentPlan: PaymentPlan;
  teacherIds: string[];
  reminderSettings?: ReminderSettings | null;
};

export type CoursePatch = Partial<NewCourse> & { active?: boolean };

/** Fields only an owner may change: they set what students pay and who teaches. */
const OWNER_FIELDS: (keyof CoursePatch)[] = ["priceMinor", "paymentPlan", "teacherIds", "seatLimit", "active", "startDate", "endDate"];

async function checkTeachers(db: Db, academyId: string, teacherIds: string[]) {
  if (teacherIds.length === 0) return;
  const found = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, teacherIds), eq(users.academyId, academyId), inArray(users.role, ["owner", "teacher"])));
  if (found.length !== new Set(teacherIds).size) throw new ValidationError("invalid_teacher", "Every teacher must belong to this academy");
}

function checkCourse(c: Pick<NewCourse, "paymentPlan" | "priceMinor" | "startDate" | "endDate" | "seatLimit">) {
  generateInstalments(c.paymentPlan, c.priceMinor, c.startDate); // throws InvalidPlanError
  if (c.endDate < c.startDate) throw new ValidationError("end_before_start", "The course ends before it starts");
  if (c.seatLimit != null && (!Number.isInteger(c.seatLimit) || c.seatLimit < 1)) throw new ValidationError("invalid_seat_limit");
}

/** Add a teacher and email them a link to set their password. */
export async function inviteTeacher(
  db: Db, actor: Actor, input: { name: string; email: string }, now: Date = new Date(),
): Promise<{ userId: string; setPasswordUrl: string }> {
  const academyId = academyOf(actor);
  if (!can(actor, "teacher.invite", { academyId })) throw new ForbiddenError();
  const email = normalEmail(input.email);
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (taken) throw new ValidationError("email_taken", "That email already has an account");
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ academyId, role: "teacher", name: input.name.trim(), email }).returning({ id: users.id });
    return { userId: u.id, setPasswordUrl: await issueLink(tx, u.id, "set_password", now) };
  });
}

export async function createCourse(db: Db, actor: Actor, input: NewCourse): Promise<{ courseId: string }> {
  const academyId = academyOf(actor);
  if (!can(actor, "payments.view", { academyId })) throw new ForbiddenError();
  checkCourse(input);
  await checkTeachers(db, academyId, input.teacherIds);
  return db.transaction(async (tx) => {
    const { teacherIds, ...course } = input;
    const [c] = await tx.insert(courses).values({ ...course, academyId }).returning({ id: courses.id });
    if (teacherIds.length) await tx.insert(courseTeachers).values([...new Set(teacherIds)].map((userId) => ({ courseId: c.id, userId })));
    return { courseId: c.id };
  });
}

export async function updateCourse(db: Db, actor: Actor, courseId: string, patch: CoursePatch): Promise<void> {
  const { course } = await loadCourseFor(db, actor, courseId, "course.write");
  const academyId = course.academyId;
  const touchesOwnerFields = OWNER_FIELDS.some((f) => patch[f] !== undefined);
  if (touchesOwnerFields && !can(actor, "payments.view", { academyId })) throw new ForbiddenError();
  const merged = { ...course, ...patch };
  checkCourse({ ...merged, seatLimit: merged.seatLimit ?? null });
  const { teacherIds, ...fields } = patch;
  if (teacherIds) await checkTeachers(db, academyId, teacherIds);
  await db.transaction(async (tx) => {
    if (Object.keys(fields).length) await tx.update(courses).set(fields).where(eq(courses.id, courseId));
    if (teacherIds) {
      await tx.delete(courseTeachers).where(eq(courseTeachers.courseId, courseId));
      if (teacherIds.length) await tx.insert(courseTeachers).values([...new Set(teacherIds)].map((userId) => ({ courseId, userId })));
    }
  });
}

export type CourseRow = typeof courses.$inferSelect & { teacherIds: string[]; teaches: boolean };

export async function listCourses(db: Db, actor: Actor): Promise<CourseRow[]> {
  const academyId = academyOf(actor);
  if (!can(actor, "course.read", { academyId })) throw new ForbiddenError();
  const rows = await db.select().from(courses).where(eq(courses.academyId, academyId)).orderBy(courses.startDate, courses.name);
  const links = rows.length
    ? await db.select().from(courseTeachers).where(inArray(courseTeachers.courseId, rows.map((r) => r.id)))
    : [];
  return rows.map((c) => {
    const teacherIds = links.filter((l) => l.courseId === c.id).map((l) => l.userId);
    return { ...c, teacherIds, teaches: teacherIds.includes(actor.userId) };
  });
}

export async function getCourse(db: Db, actor: Actor, courseId: string): Promise<CourseRow> {
  const { course, teacherIds } = await loadCourseFor(db, actor, courseId, "course.read");
  return { ...course, teacherIds, teaches: teacherIds.includes(actor.userId) };
}

export async function listStaff(db: Db, actor: Actor) {
  const academyId = academyOf(actor);
  if (!can(actor, "course.read", { academyId })) throw new ForbiddenError();
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.academyId, academyId), inArray(users.role, ["owner", "teacher"])))
    .orderBy(users.name);
}
