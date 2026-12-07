import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { createCourse, inviteTeacher, listCourses, updateCourse } from "@/services/courses";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/errors";
import { InvalidPlanError } from "@/domain/instalments";
import { readOutbox } from "@/services/outbox";

const base = { name: "IELTS Prep", priceMinor: 45000, startDate: "2027-02-01", endDate: "2027-05-01", paymentPlan: { kind: "equal" as const, count: 3 } };

describe("courses", () => {
  test("the owner creates a course with a teacher", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { courseId } = await createCourse(db, s.owner, { ...base, teacherIds: [s.otherTeacher.userId] });
    const list = await listCourses(db, s.owner);
    expect(list.find((c) => c.id === courseId)).toMatchObject({ name: "IELTS Prep", teacherIds: [s.otherTeacher.userId] });
  });
  test("an invalid payment plan is rejected", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(
      createCourse(db, s.owner, { ...base, paymentPlan: { kind: "deposit_monthly", depositMinor: 45000, monthlyCount: 2 }, teacherIds: [] }),
    ).rejects.toThrow(InvalidPlanError);
  });
  test("a teacher from another academy cannot be assigned", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(createCourse(db, s.owner, { ...base, teacherIds: [s.otherOwner.userId] })).rejects.toThrow(ValidationError);
  });
  test("a teacher cannot create a course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(createCourse(db, s.teacher, { ...base, teacherIds: [] })).rejects.toThrow(ForbiddenError);
  });
  test("an assigned teacher may rename a course but not change its price", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await updateCourse(db, s.teacher, s.course.id, { name: "GCSE Maths (Higher)" });
    await updateCourse(db, s.teacher, s.course.id, { reminderSettings: { classMinutesBefore: [120], assignmentMinutesBefore: [], assignmentMorningOf: false } });
    expect((await listCourses(db, s.owner))[0].reminderSettings).toEqual({ classMinutesBefore: [120], assignmentMinutesBefore: [], assignmentMorningOf: false });
    await expect(updateCourse(db, s.teacher, s.course.id, { priceMinor: 1 })).rejects.toThrow(ForbiddenError);
  });
  test("the other academy's owner cannot see this course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(updateCourse(db, s.otherOwner, s.course.id, { name: "x" })).rejects.toThrow(NotFoundError);
    expect((await listCourses(db, s.otherOwner)).map((c) => c.id)).not.toContain(s.course.id);
  });
  test("inviting a teacher creates them and emails a set-password link", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { userId, setPasswordUrl } = await inviteTeacher(db, s.owner, { name: "Hana", email: "Hana@bright.test" });
    expect(userId).toBeTruthy();
    expect((await readOutbox(db, 0, 10, { settleMs: 0 })).map((r) => [r.job.kind, r.job.to[0].email, r.job.data.url]))
      .toEqual([["set_password", "hana@bright.test", setPasswordUrl]]);
    expect(await inviteTeacher(db, s.owner, { name: "Owner again", email: "OWNER@bright.test" }).catch((e) => e.code)).toBe("email_taken");
    await expect(inviteTeacher(db, s.teacher, { name: "X", email: "x@bright.test" })).rejects.toThrow(ForbiddenError);
  });
});
