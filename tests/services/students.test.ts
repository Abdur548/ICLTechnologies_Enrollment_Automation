import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment } from "../helpers/flows";
import { listStudents, newFormLink } from "@/services/students";
import { createCourse } from "@/services/courses";
import { createLead, getForm, submitDetails } from "@/services/leads";
import { ForbiddenError, NotFoundError } from "@/services/errors";
import { enrollments } from "@/db/schema";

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
  test("a lead with no details after 7 days needs attention", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await createLead(db, s.owner, s.academy.id, { name: "L", email: "l@x.com" }, "manual", NOW);
    await db.update(enrollments).set({ createdAt: NOW });
    expect((await listStudents(db, s.owner, {}, days(6)))[0].needsAttention).toBe(false);
    expect((await listStudents(db, s.owner, {}, days(7)))[0]).toMatchObject({ state: "lead", needsAttention: true, studentName: "L" });
  });
  test("filtering by course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW);
    await createLead(db, s.owner, s.academy.id, { name: "L", email: "l@x.com" }, "manual", NOW);
    expect(await listStudents(db, s.owner, { courseId: s.course.id }, NOW)).toHaveLength(1);
  });
  test("a student cannot list students", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(listStudents(db, { userId: "x", role: "student", academyId: s.academy.id, studentId: "y" }, {}, NOW)).rejects.toThrow(ForbiddenError);
  });
});

describe("newFormLink", () => {
  test("not for students past the details stage, nor for courses a teacher doesn't teach", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await expect(newFormLink(db, s.owner, enrollmentId, NOW)).rejects.toThrow(NotFoundError);
    const { formUrl, enrollmentId: other } = await createLead(db, s.owner, s.academy.id, { name: "L", email: "l@x.com" }, "manual", NOW);
    await submitDetails(db, formUrl.split("/f/")[1], {
      courseId: s.course.id, filledBy: "guardian", student: { name: "Kid", dateOfBirth: "2015-01-01" },
      guardians: [{ name: "L", email: "l@x.com", relationship: "mother" }],
    }, NOW);
    await expect(newFormLink(db, s.otherTeacher, other, NOW)).rejects.toThrow(NotFoundError);
    expect(await newFormLink(db, s.teacher, other, NOW)).toContain("/f/");
  });
  test("issues a working link and retires the old one", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId, formUrl } = await createLead(db, s.owner, s.academy.id, { name: "L", phone: "07911 123456" }, "manual", NOW);
    const fresh = await newFormLink(db, s.teacher, enrollmentId, NOW);
    expect(await getForm(db, fresh.split("/f/")[1], NOW)).not.toBeNull();
    expect(await getForm(db, formUrl.split("/f/")[1], NOW)).toBeNull();
    await expect(newFormLink(db, s.otherOwner, enrollmentId, NOW)).rejects.toThrow(NotFoundError);
  });
});
