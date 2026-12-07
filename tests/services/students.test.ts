import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment } from "../helpers/flows";
import { listStudents } from "@/services/students";
import { createCourse } from "@/services/courses";
import { ForbiddenError } from "@/services/errors";

const NOW = new Date("2027-01-10T10:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe("listStudents", () => {
  test("the owner sees instalments; a teacher sees status only, for their own courses", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW);
    const { courseId } = await createCourse(db, s.owner, {
      name: "Art", priceMinor: 100, startDate: "2027-01-01", endDate: "2027-02-01", paymentPlan: { kind: "equal", count: 1 }, teacherIds: [s.otherTeacher.userId],
    });
    await confirmedEnrollment(db, s, NOW, { courseId, studentName: "Zara" });

    const ownerRows = await listStudents(db, s.owner, {}, NOW);
    expect(ownerRows).toHaveLength(2);
    expect(ownerRows[0].instalments?.length).toBeGreaterThan(0);
    expect(ownerRows[0]).toMatchObject({ studentName: "Ali Khan", contact: { email: "ali.khan@example.com", phone: "+447912345678" } });

    const teacherRows = await listStudents(db, s.teacher, {}, NOW);
    expect(teacherRows.map((r) => r.courseName)).toEqual(["GCSE Maths"]);
    expect("instalments" in teacherRows[0]).toBe(false);
  });
  test("needs attention at 7 days overdue, not at 6", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW);
    expect((await listStudents(db, s.owner, {}, days(6)))[0].needsAttention).toBe(false);
    expect((await listStudents(db, s.owner, {}, days(7)))[0].needsAttention).toBe(true);
  });
  test("filtering by course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW);
    const { courseId } = await createCourse(db, s.owner, {
      name: "Art", priceMinor: 100, startDate: "2027-01-01", endDate: "2027-02-01", paymentPlan: { kind: "equal", count: 1 }, teacherIds: [],
    });
    await confirmedEnrollment(db, s, NOW, { courseId, studentName: "Zara" });
    expect((await listStudents(db, s.owner, { courseId: s.course.id }, NOW)).map((r) => r.studentName)).toEqual(["Ali Khan"]);
  });
  test("a student cannot list students", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(listStudents(db, { userId: "x", role: "student", academyId: s.academy.id, studentId: "y" }, {}, NOW)).rejects.toThrow(ForbiddenError);
  });
});
