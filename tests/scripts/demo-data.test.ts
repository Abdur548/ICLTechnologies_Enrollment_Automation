import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedDemo } from "../../scripts/demo-data";
import { academies, assignments, classSessions, courses, courseTeachers, users } from "@/db/schema";
import { signIn } from "@/services/auth";
import { enrollStudent } from "@/services/enrollment";
import { readOutbox } from "@/services/outbox";
import { getCourseForEnrollment, getStudentDashboard } from "@/services/student-view";

const NOW = new Date("2027-01-11T10:00:00Z"); // a Monday

describe("seedDemo", () => {
  test("the academy is in Pakistan and charges in rupees, so its owner can connect Safepay", async () => {
    const db = await createTestDb();
    const owner = await seedDemo(db, NOW);
    const [academy] = await db.select().from(academies);
    expect(academy).toMatchObject({ slug: "demo", country: "PK", currency: "PKR", timeZone: "Asia/Karachi" });
    const [nizami] = await db.select().from(users).where(eq(users.email, "nizami@gmail.com"));
    expect(owner).toEqual({ userId: nizami.id, role: "owner", academyId: academy.id, studentId: null });
  });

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
      ["O Level Chemistry", "Tue & Thu, 7pm", 3_000_000, "2027-01-11", "2027-04-05", 3], // Rs 30,000
    ]);
    expect(home.openCourses[0].plan.map((p) => p.amountMinor)).toEqual([1_000_000, 1_000_000, 1_000_000]);
  });

  test("the demo student can enroll straight away with the details already on their account", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const { actor } = await signIn(db, "sma@gmail.com", "pass123", NOW);
    const [chemistry] = await db.select().from(courses);
    const { student, autopayText } = await getCourseForEnrollment(db, actor, chemistry.id, NOW);
    const details = { name: student.name, phone: student.phone ?? "", dateOfBirth: "2009-05-14" };
    const result = await enrollStudent(db, actor, chemistry.id, details, { ip: "127.0.0.1", autopayText }, NOW);
    expect(result).toMatchObject({ courseName: "O Level Chemistry", payOnline: false });
  });

  test("Hadi teaches the course: 8 weeks of Tue & Thu classes with the Meet link, and a worksheet due in 5 days at 17:00", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const [course] = await db.select().from(courses);
    const [hadi] = await db.select().from(users).where(eq(users.email, "hadi@gmail.com"));
    expect(await db.select().from(courseTeachers).where(eq(courseTeachers.courseId, course.id))).toEqual([{ courseId: course.id, userId: hadi.id }]);
    const classes = await db.select().from(classSessions).where(eq(classSessions.courseId, course.id)).orderBy(classSessions.startsAt);
    expect(classes).toHaveLength(16);
    expect(classes[0].startsAt).toEqual(new Date("2027-01-12T14:00:00Z")); // 7pm in Karachi
    expect(new Set(classes.map((c) => c.joinUrl))).toEqual(new Set(["https://meet.google.com/demo-chem"]));
    const [worksheet] = await db.select().from(assignments).where(eq(assignments.courseId, course.id));
    expect(worksheet).toMatchObject({ title: "Mole concept worksheet", dueAt: new Date("2027-01-16T12:00:00Z") });
  });

  test("seeding queues no messages to the demo addresses", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW);
    expect(await readOutbox(db, 0, 100, { settleMs: 0 })).toEqual([]);
  });
});
