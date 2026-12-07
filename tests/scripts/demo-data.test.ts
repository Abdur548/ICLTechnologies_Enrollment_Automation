import { afterEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedDemo } from "../../scripts/demo-data";
import { assignments, classSessions, courses, courseTeachers, users } from "@/db/schema";
import { signIn } from "@/services/auth";
import { enrollStudent } from "@/services/enrollment";
import { readOutbox } from "@/services/outbox";
import { getCourseForEnrollment, getStudentDashboard } from "@/services/student-view";

const NOW = new Date("2027-01-11T10:00:00Z"); // a Monday

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seedDemo", () => {
  test("the four demo accounts sign in with pass123, each with its role", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const roles: string[] = [];
    for (const email of ["tabish@gmail.com", "nizami@gmail.com", "hadi@gmail.com", "sma@gmail.com"]) {
      roles.push((await signIn(db, email, "pass123", NOW)).actor.role);
    }
    expect(roles).toEqual(["admin", "owner", "teacher", "student"]);
  });

  test("the demo student has confirmed their email, is not enrolled, and can join O Level Chemistry", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const { actor } = await signIn(db, "sma@gmail.com", "pass123", NOW);
    const home = await getStudentDashboard(db, actor, NOW);
    expect(home.emailVerified).toBe(true);
    expect(home.enrollments).toEqual([]);
    expect(home.openCourses.map((c) => [c.name, c.schedule, c.priceMinor, c.startDate, c.endDate, c.plan.length])).toEqual([
      ["O Level Chemistry", "Tue & Thu, 7pm", 30000, "2027-01-11", "2027-04-05", 3],
    ]);
  });

  test("the demo student can enroll straight away with the details already on their account", async () => {
    vi.stubEnv("DEMO_PAYMENTS", "1");
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const { actor } = await signIn(db, "sma@gmail.com", "pass123", NOW);
    const [chemistry] = await db.select().from(courses);
    const { student } = await getCourseForEnrollment(db, actor, chemistry.id, NOW);
    const details = { name: student.name, phone: student.phone ?? "", dateOfBirth: "2009-05-14" };
    const result = await enrollStudent(db, actor, chemistry.id, details, { ip: "127.0.0.1", paymentMode: "demo" }, NOW);
    expect(result.enrolled).toBe(true);
  });

  test("Hadi teaches the course: 8 weeks of Tue & Thu classes with the Meet link, and a worksheet due in 5 days at 17:00", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const [course] = await db.select().from(courses);
    const [hadi] = await db.select().from(users).where(eq(users.email, "hadi@gmail.com"));
    expect(await db.select().from(courseTeachers).where(eq(courseTeachers.courseId, course.id))).toEqual([{ courseId: course.id, userId: hadi.id }]);
    const classes = await db.select().from(classSessions).where(eq(classSessions.courseId, course.id)).orderBy(classSessions.startsAt);
    expect(classes).toHaveLength(16);
    expect(classes[0].startsAt).toEqual(new Date("2027-01-12T19:00:00Z"));
    expect(new Set(classes.map((c) => c.joinUrl))).toEqual(new Set(["https://meet.google.com/demo-chem"]));
    const [worksheet] = await db.select().from(assignments).where(eq(assignments.courseId, course.id));
    expect(worksheet).toMatchObject({ title: "Mole concept worksheet", dueAt: new Date("2027-01-16T17:00:00Z") });
  });

  test("seeding queues no messages to the demo addresses", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    expect(await readOutbox(db, 0, 100, { settleMs: 0 })).toEqual([]);
  });
});
