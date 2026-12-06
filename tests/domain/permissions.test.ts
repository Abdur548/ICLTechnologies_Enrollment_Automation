import { describe, expect, test } from "vitest";
import { can, type Action, type Actor } from "@/domain/permissions";

const A = "academy-a";
const B = "academy-b";
const admin: Actor = { userId: "u-admin", role: "admin", academyId: null, studentId: null };
const owner: Actor = { userId: "u-owner", role: "owner", academyId: A, studentId: null };
const teacher: Actor = { userId: "u-teacher", role: "teacher", academyId: A, studentId: null };
const student: Actor = { userId: "u-student", role: "student", academyId: A, studentId: "s1" };
const otherOwner: Actor = { userId: "u-other", role: "owner", academyId: B, studentId: null };

const actions: Action[] = [
  "academy.manage", "course.write", "course.read", "teacher.invite", "lead.create",
  "student.read", "payments.view", "payments.mark", "student.pause", "academy.settings",
];

const assigned = { academyId: A, courseTeacherIds: ["u-teacher"] };
const notAssigned = { academyId: A, courseTeacherIds: ["someone-else"] };

describe("can", () => {
  test.each(actions)("admin may %s", (action) => {
    expect(can(admin, action, assigned)).toBe(true);
  });
  test.each(actions)("owner may %s except managing academies", (action) => {
    expect(can(owner, action, notAssigned)).toBe(action !== "academy.manage");
  });
  test.each(actions)("owner of another academy may never %s here", (action) => {
    expect(can(otherOwner, action, assigned)).toBe(false);
  });
  test.each(actions)("student may never %s", (action) => {
    expect(can(student, action, assigned)).toBe(false);
  });
  const teacherAssigned: Record<Action, boolean> = {
    "academy.manage": false, "course.write": true, "course.read": true, "teacher.invite": false, "lead.create": true,
    "student.read": true, "payments.view": false, "payments.mark": false, "student.pause": false, "academy.settings": false,
  };
  test.each(actions)("teacher on their own course: %s", (action) => {
    expect(can(teacher, action, assigned)).toBe(teacherAssigned[action]);
  });
  test.each(actions)("teacher on a course they don't teach: %s", (action) => {
    expect(can(teacher, action, notAssigned)).toBe(action === "course.read" || action === "lead.create");
  });
  test("teacher with no course context cannot write or read students", () => {
    expect(can(teacher, "course.write", { academyId: A })).toBe(false);
    expect(can(teacher, "student.read", { academyId: A })).toBe(false);
  });
});
