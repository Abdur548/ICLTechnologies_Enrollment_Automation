import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment, signedUpStudent } from "../helpers/flows";
import { courseRoster, listSignups, listStudents } from "@/services/students";
import { createCourse } from "@/services/courses";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment } from "@/services/payments";
import { ForbiddenError, NotFoundError } from "@/services/errors";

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
  test("until the first payment, the owner sees later instalments dated from today, not overdue", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW); // dated 10 Jan, 10 Feb, 10 Mar
    const [row] = await listStudents(db, s.owner, {}, days(36)); // 15 Feb
    expect(row.instalments!.map((i) => [i.number, i.dueDate, i.state, i.daysOverdue])).toEqual([
      [1, "2027-01-10", "overdue", 36], [2, "2027-03-15", "due", 0], [3, "2027-04-15", "due", 0],
    ]);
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

describe("courseRoster", () => {
  test("the course's teacher and the owner see enrolled students with age and contact, never payments", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor } = await signedUpStudent(db, s, NOW, { email: "zara@example.com" });
    const { enrollmentId } = await enrollStudent(
      db, actor, s.course.id, { name: "Zara Ahmed", dateOfBirth: "2009-05-14", phone: "07911 123456" }, { ip: "127.0.0.1", autopayText: null }, NOW,
    );
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    await confirmedEnrollment(db, s, NOW); // Ali, still awaiting payment: not on the roster yet
    const roster = [{ studentName: "Zara Ahmed", age: 17, email: "zara@example.com", phone: "+447911123456", enrolledAt: NOW, paused: false }];
    expect(await courseRoster(db, s.teacher, s.course.id, NOW)).toEqual(roster);
    expect(await courseRoster(db, s.owner, s.course.id, NOW)).toEqual(roster);
    await expect(courseRoster(db, s.otherTeacher, s.course.id, NOW)).rejects.toThrow(NotFoundError);
    await expect(courseRoster(db, s.otherOwner, s.course.id, NOW)).rejects.toThrow(NotFoundError);
  });
});

describe("listSignups", () => {
  test("the owner sees students who have not enrolled yet, and who is waiting to pay", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const nadia = await signedUpStudent(db, s, NOW, { name: "Nadia Noor", verified: false });
    await confirmedEnrollment(db, s, NOW, { studentName: "Ali Khan" });
    const bilal = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: bilal.enrollmentId, number: 1 }, NOW);

    const rows = await listSignups(db, s.owner);
    expect(rows.map((r) => [r.name, r.emailVerified, r.status])).toEqual([
      ["Ali Khan", true, "awaiting_payment"],
      ["Nadia Noor", false, "not_started"],
    ]);
    expect(rows[1]).toEqual({
      userId: nadia.userId, name: "Nadia Noor", email: "nadia.noor@example.com", phone: "+447912345678",
      emailVerified: false, signedUpAt: NOW, status: "not_started",
    });
    expect(await listSignups(db, s.otherOwner)).toEqual([]);
    await expect(listSignups(db, s.teacher)).rejects.toThrow(ForbiddenError);
  });
});
