import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { addAssignment, addSession, addSessionSeries, cancelSession, listSchedule, moveSession } from "@/services/schedule";
import { NotFoundError } from "@/services/errors";
import { createCourse } from "@/services/courses";

const series = { weekdays: [2, 4], localTime: "19:00", fromDate: "2027-03-23", toDate: "2027-04-01", durationMinutes: 60, joinUrl: "https://meet.example.com/abc" };

describe("schedule", () => {
  test("a repeating series stores each session in the academy's time zone", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { seriesId, count } = await addSessionSeries(db, s.teacher, s.course.id, series);
    expect(count).toBe(4);
    const { sessions } = await listSchedule(db, s.teacher, s.course.id);
    expect(sessions.map((x) => x.startsAt.toISOString())).toEqual([
      "2027-03-23T19:00:00.000Z", "2027-03-25T19:00:00.000Z", "2027-03-30T18:00:00.000Z", "2027-04-01T18:00:00.000Z",
    ]);
    expect(new Set(sessions.map((x) => x.seriesId))).toEqual(new Set([seriesId]));
  });
  test("cancelling one session leaves the rest of the series", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await addSessionSeries(db, s.owner, s.course.id, series);
    const { sessions } = await listSchedule(db, s.owner, s.course.id);
    await cancelSession(db, s.owner, sessions[1].id);
    const after = (await listSchedule(db, s.owner, s.course.id)).sessions;
    expect(after.map((x) => x.cancelled)).toEqual([false, true, false, false]);
  });
  test("moving a session changes only that one", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { sessionId } = await addSession(db, s.teacher, s.course.id, { startsAt: new Date("2027-02-02T19:00:00Z"), durationMinutes: 60, joinUrl: "https://x" });
    await moveSession(db, s.teacher, sessionId, new Date("2027-02-03T19:00:00Z"));
    expect((await listSchedule(db, s.teacher, s.course.id)).sessions[0].startsAt.toISOString()).toBe("2027-02-03T19:00:00.000Z");
  });
  test("a teacher cannot add to a course they don't teach", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { courseId } = await createCourse(db, s.owner, {
      name: "Art", priceMinor: 100, startDate: "2027-01-01", endDate: "2027-02-01", paymentPlan: { kind: "equal", count: 1 }, teacherIds: [s.otherTeacher.userId],
    });
    await expect(addSessionSeries(db, s.teacher, courseId, series)).rejects.toThrow(NotFoundError);
    await expect(addAssignment(db, s.teacher, courseId, { title: "Essay", dueAt: new Date("2027-01-20T12:00:00Z") })).rejects.toThrow(NotFoundError);
  });
  test("another academy's owner gets not-found for this course and its sessions", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { sessionId } = await addSession(db, s.owner, s.course.id, { startsAt: new Date("2027-02-02T19:00:00Z"), durationMinutes: 60, joinUrl: "https://x" });
    await expect(listSchedule(db, s.otherOwner, s.course.id)).rejects.toThrow(NotFoundError);
    await expect(cancelSession(db, s.otherOwner, sessionId)).rejects.toThrow(NotFoundError);
  });
  test("assignments are listed by due date", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await addAssignment(db, s.teacher, s.course.id, { title: "B", dueAt: new Date("2027-02-10T12:00:00Z") });
    await addAssignment(db, s.teacher, s.course.id, { title: "A", dueAt: new Date("2027-02-01T12:00:00Z"), submitUrl: "https://classroom.example.com" });
    expect((await listSchedule(db, s.teacher, s.course.id)).assignments.map((a) => a.title)).toEqual(["A", "B"]);
  });
});
