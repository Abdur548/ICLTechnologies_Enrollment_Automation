import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { confirmedEnrollment, signedUpStudent } from "../helpers/flows";
import { dueReminderJobs, recordSent } from "@/services/reminders";
import { recordInstalmentPayment, setPaused } from "@/services/payments";
import { addAssignment, addSession, cancelSession, moveSession } from "@/services/schedule";
import { setAcademyActive } from "@/services/academies";
import { enrollStudent } from "@/services/enrollment";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z");
const at = (s: string) => new Date(s);

async function enrolled(db: Db, s: Seed) {
  const { enrollmentId } = await confirmedEnrollment(db, s, NOW, { studentEmail: "ali@example.com" });
  await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
  return enrollmentId;
}
const keys = async (db: Db, now: Date, academyId?: string) =>
  (await dueReminderJobs(db, now)).filter((j) => !academyId || j.academyId === academyId).map((j) => j.key).sort();

describe("dueReminderJobs", () => {
  test("asking twice gives the same reminders until they are recorded as sent", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const e = await enrolled(db, s);
    const { sessionId } = await addSession(db, s.owner, s.course.id, { startsAt: at("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    const key = `class:${sessionId}:2027-01-12T19:00:00.000Z:${e}:m1440`;
    expect(await keys(db, at("2027-01-11T19:05:00Z"), s.academy.id)).toEqual([key]);
    expect(await keys(db, at("2027-01-11T19:10:00Z"), s.academy.id)).toEqual([key]);
    const [job] = (await dueReminderJobs(db, at("2027-01-11T19:10:00Z"))).filter((j) => j.key === key);
    expect(job).toMatchObject({ kind: "class_reminder", channels: ["email"], data: { courseName: "GCSE Maths", joinUrl: "https://meet/x" } });
    expect(job.to).toEqual([{ name: "Ali Khan", role: "student", email: "ali@example.com", phone: "+447912345678" }]);
    await recordSent(db, { key, channel: "email", status: "sent" }, NOW);
    expect(await keys(db, at("2027-01-11T19:15:00Z"), s.academy.id)).toEqual([]);
  });
  test("a moved class gets a fresh reminder for its new time", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const e = await enrolled(db, s);
    const { sessionId } = await addSession(db, s.owner, s.course.id, { startsAt: at("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    await recordSent(db, { key: `class:${sessionId}:2027-01-12T19:00:00.000Z:${e}:m1440`, channel: "email", status: "sent" }, NOW);
    await moveSession(db, s.owner, sessionId, at("2027-01-12T20:00:00Z"));
    expect(await keys(db, at("2027-01-11T20:05:00Z"), s.academy.id)).toEqual([`class:${sessionId}:2027-01-12T20:00:00.000Z:${e}:m1440`]);
  });
  test("a paused student gets no class reminder but is still chased for payment", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const e = await enrolled(db, s);
    await addSession(db, s.owner, s.course.id, { startsAt: at("2027-02-12T09:30:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    await setPaused(db, s.owner, e, true);
    const jobs = (await dueReminderJobs(db, at("2027-02-11T09:35:00Z"))).filter((j) => j.academyId === s.academy.id);
    expect(jobs.map((j) => j.kind)).toEqual(["instalment_overdue"]);
    expect(jobs[0].to.map((r) => [r.role, r.email])).toEqual([["student", "ali@example.com"]]);
  });
  test("no reminders for a class that has already started or work already due", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enrolled(db, s);
    await addSession(db, s.owner, s.course.id, { startsAt: at("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    expect(await keys(db, at("2027-01-12T19:30:00Z"), s.academy.id)).toEqual([]);
    await addAssignment(db, s.teacher, s.course.id, { title: "Late", dueAt: at("2027-01-14T08:30:00Z") });
    expect(await keys(db, at("2027-01-14T08:45:00Z"), s.academy.id)).toEqual([]);
  });
  test("a switched-off academy gets nothing", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enrolled(db, s);
    await addSession(db, s.owner, s.course.id, { startsAt: at("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    await setAcademyActive(db, s.admin, s.academy.id, false);
    expect(await keys(db, at("2027-01-11T19:05:00Z"), s.academy.id)).toEqual([]);
  });
  test("paid instalments and cancelled classes get no reminders", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enrolled(db, s);
    const { sessionId } = await addSession(db, s.owner, s.course.id, { startsAt: at("2027-01-14T09:03:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    await cancelSession(db, s.owner, sessionId);
    // 13 Jan 09:05 is when instalment 1's 3-day nudge and the class's 24h reminder would both be due
    expect(await keys(db, at("2027-01-13T09:05:00Z"), s.academy.id)).toEqual([]);
  });
  test("assignment reminders go to enrolled students", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const e = await enrolled(db, s);
    const { assignmentId } = await addAssignment(db, s.teacher, s.course.id, { title: "Algebra sheet", dueAt: at("2027-01-14T17:00:00Z") });
    expect(await keys(db, at("2027-01-12T17:05:00Z"), s.academy.id)).toEqual([`assign:${assignmentId}:2027-01-14T17:00:00.000Z:${e}:m2880`]);
    expect(await keys(db, at("2027-01-14T08:05:00Z"), s.academy.id)).toEqual([`assign:${assignmentId}:2027-01-14T17:00:00.000Z:${e}:morning`]);
  });
  test("the owner is told at 7 days overdue", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW);
    const jobs = (await dueReminderJobs(db, at("2027-01-17T09:05:00Z"))).filter((j) => j.academyId === s.academy.id);
    expect(jobs.map((j) => [j.kind, j.to.map((r) => r.role)])).toEqual([["owner_overdue", ["owner"]]]);
  });
  test("a student who signed up but never enrolled is nudged at 2 and 5 days, until they enroll", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, userId } = await signedUpStudent(db, s, NOW, { email: "zara@example.com" });
    const nudges = async (now: Date) => (await dueReminderJobs(db, now)).filter((j) => j.academyId === s.academy.id);
    const first = await nudges(at("2027-01-12T09:05:00Z"));
    expect(first.map((j) => [j.key, j.kind, j.sendAt, j.to.map((r) => r.email)])).toEqual([
      [`signup:${userId}:nudge2d`, "enroll_nudge", "2027-01-12T09:00:00.000Z", ["zara@example.com"]],
    ]);
    expect(first[0].data).toMatchObject({ studentName: "Zara Ahmed", academyName: "Bright Tutors" });
    expect(String(first[0].data.dashboardUrl)).toMatch(/\/me$/);
    expect((await nudges(at("2027-01-15T09:05:00Z"))).map((j) => j.key)).toEqual([`signup:${userId}:nudge5d`]);
    await enrollStudent(db, actor, s.course.id, { name: "Zara Ahmed", dateOfBirth: "2000-04-01", phone: "07912 345678" }, { ip: "127.0.0.1", paymentMode: "manual" }, NOW);
    expect(await keys(db, at("2027-01-15T09:05:00Z"), s.academy.id)).toEqual([]);
  });
  test("the owner's weekly summary goes out on Monday morning", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enrolled(db, s);
    const jobs = (await dueReminderJobs(db, at("2027-01-11T09:05:00Z"))).filter((j) => j.academyId === s.academy.id && j.kind === "owner_weekly");
    expect(jobs.map((j) => j.key)).toEqual([`weekly:${s.academy.id}:2027-W02`]);
    expect(jobs[0].data).toMatchObject({ newSignups: 1, newlyEnrolled: 1 });
  });
  test("until the first payment only instalment 1 is chased or counted as overdue", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await confirmedEnrollment(db, s, NOW); // instalments dated 10 Jan, 10 Feb, 10 Mar; nothing paid
    // When instalment 2's 3-day nudge and its 7-day owner alert would fall if its date counted:
    expect(await keys(db, at("2027-02-07T09:05:00Z"), s.academy.id)).toEqual([]);
    expect(await keys(db, at("2027-02-17T09:05:00Z"), s.academy.id)).toEqual([]);
    const weekly = (await dueReminderJobs(db, at("2027-02-15T09:05:00Z"))).filter((j) => j.academyId === s.academy.id && j.kind === "owner_weekly");
    expect(weekly.map((j) => j.data.overdueInstalments)).toEqual([1]);
  });
});
