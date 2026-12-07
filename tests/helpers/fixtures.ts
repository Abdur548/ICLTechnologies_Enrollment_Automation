import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, courses, courseTeachers, users } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { hashPassword } from "@/services/passwords";

type AcademyRow = typeof academies.$inferSelect;
type CourseRow = typeof courses.$inferSelect;

async function user(db: Db, academyId: string | null, role: Actor["role"], name: string, email: string): Promise<Actor> {
  const [u] = await db.insert(users).values({ academyId, role, name, email }).returning();
  return { userId: u.id, role, academyId, studentId: null };
}

export type Seed = {
  academy: AcademyRow;
  admin: Actor;
  owner: Actor;
  teacher: Actor;
  otherTeacher: Actor;
  course: CourseRow;
  otherAcademy: AcademyRow;
  otherOwner: Actor;
};

export async function seedAcademy(db: Db, overrides: Partial<typeof academies.$inferInsert> = {}): Promise<Seed> {
  const [academy] = await db
    .insert(academies)
    .values({ name: "Bright Tutors", slug: "bright", timeZone: "Europe/London", currency: "GBP", country: "GB", ...overrides })
    .returning();
  const [otherAcademy] = await db
    .insert(academies)
    .values({ name: "Other Academy", slug: "other", timeZone: "Asia/Karachi", currency: "PKR", country: "PK" })
    .returning();

  const admin = await user(db, null, "admin", "ICL Admin", "admin@icl.test");
  const owner = await user(db, academy.id, "owner", "Olivia Owner", "owner@bright.test");
  const teacher = await user(db, academy.id, "teacher", "Tom Teacher", "tom@bright.test");
  const otherTeacher = await user(db, academy.id, "teacher", "Tina Teacher", "tina@bright.test");
  const otherOwner = await user(db, otherAcademy.id, "owner", "Omar Owner", "omar@other.test");

  const [course] = await db
    .insert(courses)
    .values({
      academyId: academy.id,
      name: "GCSE Maths",
      priceMinor: 30000,
      startDate: "2027-01-05",
      endDate: "2027-04-01",
      paymentPlan: { kind: "equal", count: 3 },
    })
    .returning();
  await db.insert(courseTeachers).values({ courseId: course.id, userId: teacher.userId });

  return { academy, admin, owner, teacher, otherTeacher, course, otherAcademy, otherOwner };
}

/** Give a seeded account a password (seeded accounts start without one). */
export async function setPassword(db: Db, actor: Actor, password: string): Promise<void> {
  await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, actor.userId));
}
