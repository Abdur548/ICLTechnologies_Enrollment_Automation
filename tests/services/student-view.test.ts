import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment } from "../helpers/flows";
import { getStudentHome } from "@/services/student-view";
import { recordInstalmentPayment, setPaused } from "@/services/payments";
import { addAssignment, addSession } from "@/services/schedule";
import { ForbiddenError } from "@/services/errors";
import { enrollments, users } from "@/db/schema";
import type { Db } from "@/db/client";
import type { Actor } from "@/domain/permissions";

const NOW = new Date("2027-01-10T10:00:00Z");

async function studentActor(db: Db, enrollmentId: string): Promise<Actor> {
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, enrollmentId));
  const [u] = await db.select().from(users).where(eq(users.studentId, e.studentId!));
  return { userId: u.id, role: "student", academyId: u.academyId, studentId: e.studentId };
}

describe("getStudentHome", () => {
  test("shows the next two weeks of classes and due dates", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    await addSession(db, s.owner, s.course.id, { startsAt: new Date("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/a" });
    await addSession(db, s.owner, s.course.id, { startsAt: new Date("2027-02-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/b" });
    await addAssignment(db, s.owner, s.course.id, { title: "Sheet 1", dueAt: new Date("2027-01-15T17:00:00Z") });
    const home = await getStudentHome(db, await studentActor(db, enrollmentId), NOW);
    expect(home.courses).toHaveLength(1);
    expect(home.courses[0]).toMatchObject({ courseName: "GCSE Maths", paused: false });
    expect(home.courses[0].sessions.map((x) => x.joinUrl)).toEqual(["https://meet/a"]);
    expect(home.courses[0].assignments.map((a) => a.title)).toEqual(["Sheet 1"]);
  });
  test("a paused student sees classes without join links", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    await addSession(db, s.owner, s.course.id, { startsAt: new Date("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/a" });
    await setPaused(db, s.owner, enrollmentId, true);
    const home = await getStudentHome(db, await studentActor(db, enrollmentId), NOW);
    expect(home.courses[0].paused).toBe(true);
    expect(home.courses[0].sessions.map((x) => x.joinUrl)).toEqual([null]);
  });
  test("a student sees only their own courses, never a sibling's", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const ali = await confirmedEnrollment(db, s, NOW, { studentName: "Ali Khan" });
    const zara = await confirmedEnrollment(db, s, NOW, { studentName: "Zara Khan" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: ali.enrollmentId, number: 1 }, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId: zara.enrollmentId, number: 1 }, NOW);
    const home = await getStudentHome(db, await studentActor(db, ali.enrollmentId), NOW);
    expect(home.studentName).toBe("Ali Khan");
    expect(home.courses).toHaveLength(1);
  });
  test("only students have a student home", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(getStudentHome(db, s.owner, NOW)).rejects.toThrow(ForbiddenError);
  });
});
