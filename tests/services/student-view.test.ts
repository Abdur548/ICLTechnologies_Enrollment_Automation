import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { signedUpStudent } from "../helpers/flows";
import { safepayAcademy, safepayEnrollment } from "../helpers/safepay";
import { getCourseForEnrollment, getStudentDashboard, updateMyDetails } from "@/services/student-view";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment, setPaused } from "@/services/payments";
import { startCheckout } from "@/services/safepay/checkout";
import { stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import { addAssignment, addSession, addSessionSeries } from "@/services/schedule";
import { ForbiddenError, NotFoundError } from "@/services/errors";
import { courses, students, users } from "@/db/schema";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z"); // Sunday
const details = { name: "Zara Ahmed", dateOfBirth: "2000-04-01", phone: "07912 345678" };
const manual = { ip: "127.0.0.1", autopayText: null };
const threeMonthly = [
  { number: 1, amountMinor: 10000, dueDate: "2027-01-10" },
  { number: 2, amountMinor: 10000, dueDate: "2027-02-10" },
  { number: 3, amountMinor: 10000, dueDate: "2027-03-10" },
];

/** The ValidationError code (or error name) a promise rejects with; null if it resolves. */
async function failure(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).name;
  }
}

/** Tuesday and Thursday 7pm London classes: Thu 7 Jan (past), Tue 12, Thu 14 and Tue 19 Jan. */
async function tuesThursClasses(db: Db, s: Seed) {
  for (const startsAt of ["2027-01-07T19:00:00Z", "2027-01-12T19:00:00Z", "2027-01-14T19:00:00Z", "2027-01-19T19:00:00Z"]) {
    await addSession(db, s.owner, s.course.id, { startsAt: new Date(startsAt), durationMinutes: 60, joinUrl: "https://meet/x" });
  }
}

/** Enrolled in s.course, with the first instalment marked as paid by the owner. */
async function enrolledStudent(db: Db, s: Seed) {
  const { actor } = await signedUpStudent(db, s, NOW);
  const { enrollmentId } = await enrollStudent(db, actor, s.course.id, details, manual, NOW);
  await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
  return { actor, enrollmentId };
}

describe("getStudentDashboard", () => {
  test("a new student sees the courses they can join, and that their email needs confirming", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await tuesThursClasses(db, s);
    const { actor } = await signedUpStudent(db, s, NOW, { verified: false, email: "zara@example.com" });
    const d = await getStudentDashboard(db, actor, NOW);
    expect(d.emailVerified).toBe(false);
    expect(d.student).toEqual({ name: "Zara Ahmed", email: "zara@example.com", phone: "+447912345678", dateOfBirth: null });
    expect(d.academy).toEqual({ name: "Bright Tutors", timeZone: "Europe/London", currency: "GBP", termsUrl: null });
    expect(d.enrollments).toEqual([]);
    expect(d.nextClass).toBeNull();
    expect(d.week).toEqual([]);
    expect(d.dueDates).toEqual([]);
    expect(d.openCourses).toEqual([{
      courseId: s.course.id, name: "GCSE Maths", priceMinor: 30000, startDate: "2027-01-05", endDate: "2027-04-01",
      schedule: "Tue & Thu, 7pm", plan: threeMonthly, full: false,
    }]);
  });

  test("a one-off class isn't shown as one of a course's weekly times", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await addSessionSeries(db, s.owner, s.course.id, {
      weekdays: [2, 4], localTime: "19:00", fromDate: "2027-01-12", toDate: "2027-01-28", durationMinutes: 60, joinUrl: "https://meet/x",
    });
    await addSession(db, s.owner, s.course.id, { startsAt: new Date("2027-01-14T12:30:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    const { actor } = await signedUpStudent(db, s, NOW);
    expect((await getStudentDashboard(db, actor, NOW)).openCourses[0].schedule).toBe("Tue & Thu, 7pm");
  });

  test("once enrolled, the student sees their classes, due dates and payments", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await tuesThursClasses(db, s);
    await addAssignment(db, s.teacher, s.course.id, { title: "Sheet 1", dueAt: new Date("2027-01-15T17:00:00Z") });
    await addAssignment(db, s.teacher, s.course.id, { title: "Mock exam", dueAt: new Date("2027-02-20T17:00:00Z") });
    const { actor, enrollmentId } = await enrolledStudent(db, s);
    const d = await getStudentDashboard(db, actor, NOW);
    expect(d.openCourses).toEqual([]);
    expect(d.nextClass).toEqual({ courseName: "GCSE Maths", startsAt: new Date("2027-01-12T19:00:00Z"), durationMinutes: 60, joinUrl: "https://meet/x" });
    expect(d.week.map((c) => c.startsAt.toISOString())).toEqual(["2027-01-12T19:00:00.000Z", "2027-01-14T19:00:00.000Z"]);
    expect(d.dueDates).toEqual([{ courseName: "GCSE Maths", title: "Sheet 1", dueAt: new Date("2027-01-15T17:00:00Z"), submitUrl: null }]);
    expect(d.enrollments).toHaveLength(1);
    expect(d.enrollments[0]).toMatchObject({ enrollmentId, courseName: "GCSE Maths", state: "enrolled", paused: false });
    expect(d.enrollments[0].instalments).toEqual([
      { ...threeMonthly[0], state: "paid" }, { ...threeMonthly[1], state: "due" }, { ...threeMonthly[2], state: "due" },
    ]);
    const midClass = await getStudentDashboard(db, actor, new Date("2027-01-12T19:30:00Z"));
    expect(midClass.nextClass).toMatchObject({ startsAt: new Date("2027-01-12T19:00:00Z"), joinUrl: "https://meet/x" });
  });

  test("paying by card: a deposit, then automatic payments, then stopping them", async () => {
    const db = await createTestDb();
    const { s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW, { paymentPlan: { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 } });
    const payment = async () => (await getStudentDashboard(db, actor, NOW)).enrollments[0].payment;
    const atSafepay = async () => new URL((await startCheckout(db, actor, enrollmentId, NOW)).url).searchParams;

    expect(await payment()).toEqual({ step: { kind: "pay", number: 1, amountMinor: 5001 }, autopay: null });
    fake.pay((await atSafepay()).get("tracker")!);
    await checkPayments(db, enrollmentId, NOW);
    expect(await payment()).toEqual({
      step: { kind: "approve", firstNumber: 2, count: 3, amountMinor: 8333, firstDueDate: "2027-02-10" }, autopay: null,
    });
    fake.approve((await atSafepay()).get("plan_id")!);
    await checkPayments(db, enrollmentId, NOW);
    expect(await payment()).toEqual({
      step: null, autopay: { text: "Automatic payments on", tone: "ok", next: { amountMinor: 8333, on: "2027-02-10" } },
    });
    await stopAutopay(db, s.owner, enrollmentId, NOW);
    expect(await payment()).toEqual({
      step: { kind: "pay", number: 2, amountMinor: 8333 }, autopay: { text: "Automatic payments stopped", tone: "warn", next: null },
    });
  });

  test("while the bank is still working on the first automatic payment, it says so and there is nothing to press", async () => {
    const db = await createTestDb();
    const { fake, actor, enrollmentId } = await safepayEnrollment(db, NOW);
    fake.approve(new URL((await startCheckout(db, actor, enrollmentId, NOW)).url).searchParams.get("plan_id")!, "QUEUED");
    await checkPayments(db, enrollmentId, NOW);
    expect((await getStudentDashboard(db, actor, NOW)).enrollments[0].payment).toEqual({
      step: null, autopay: { text: "Confirming payment…", tone: "", next: null },
    });
  });

  test("without card payments there is nothing to press: the academy confirms each payment", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor } = await enrolledStudent(db, s);
    expect((await getStudentDashboard(db, actor, NOW)).enrollments[0].payment).toBeNull();
  });

  test("a paused student sees their classes without join links", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await tuesThursClasses(db, s);
    const { actor, enrollmentId } = await enrolledStudent(db, s);
    await setPaused(db, s.owner, enrollmentId, true);
    const d = await getStudentDashboard(db, actor, NOW);
    expect(d.enrollments[0].paused).toBe(true);
    expect(d.nextClass?.joinUrl).toBeNull();
    expect(d.week.map((c) => c.joinUrl)).toEqual([null, null]);
  });

  test("an enrollment awaiting payment shows its instalments but no classes yet", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await tuesThursClasses(db, s);
    const { actor } = await signedUpStudent(db, s, NOW);
    await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    const d = await getStudentDashboard(db, actor, NOW);
    expect(d.enrollments.map((e) => [e.state, e.instalments.map((i) => i.state)])).toEqual([["confirmed", ["due", "due", "due"]]]);
    expect(d.nextClass).toBeNull();
    expect(d.week).toEqual([]);
    expect(d.openCourses).toEqual([]);
  });

  test("until the first payment, later instalments read as due from today and are never overdue", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor } = await signedUpStudent(db, s, NOW);
    await enrollStudent(db, actor, s.course.id, details, manual, NOW); // dated 10 Jan, 10 Feb, 10 Mar
    const d = await getStudentDashboard(db, actor, new Date("2027-02-15T10:00:00Z"));
    expect(d.enrollments[0].instalments.map((i) => [i.number, i.dueDate, i.state])).toEqual([
      [1, "2027-01-10", "overdue"], [2, "2027-03-15", "due"], [3, "2027-04-15", "due"],
    ]);
  });

  test("a course with no seats left is shown as full", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await db.update(courses).set({ seatLimit: 1 }).where(eq(courses.id, s.course.id));
    const ali = await signedUpStudent(db, s, NOW, { name: "Ali Khan" });
    const { enrollmentId } = await enrollStudent(db, ali.actor, s.course.id, { ...details, name: "Ali Khan" }, manual, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    const { actor } = await signedUpStudent(db, s, NOW);
    expect((await getStudentDashboard(db, actor, NOW)).openCourses.map((c) => [c.name, c.full])).toEqual([["GCSE Maths", true]]);
  });

  test("only students have a dashboard, and a student never sees a classmate's enrollment", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(getStudentDashboard(db, s.teacher, NOW)).rejects.toThrow(ForbiddenError);
    const ali = await signedUpStudent(db, s, NOW, { name: "Ali Khan" });
    await enrollStudent(db, ali.actor, s.course.id, { ...details, name: "Ali Khan" }, manual, NOW);
    const zara = await signedUpStudent(db, s, NOW);
    const { enrollmentId } = await enrollStudent(db, zara.actor, s.course.id, details, manual, NOW);
    const d = await getStudentDashboard(db, zara.actor, NOW);
    expect(d.student.name).toBe("Zara Ahmed");
    expect(d.enrollments.map((e) => e.enrollmentId)).toEqual([enrollmentId]);
  });
});

describe("getCourseForEnrollment", () => {
  test("gives one course the student can join, and not-found for anything else", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor } = await signedUpStudent(db, s, NOW);
    const found = await getCourseForEnrollment(db, actor, s.course.id, NOW);
    expect(found.course).toMatchObject({ courseId: s.course.id, name: "GCSE Maths", plan: threeMonthly, full: false });
    expect(found.academy).toMatchObject({ name: "Bright Tutors", currency: "GBP" });
    expect(found).toMatchObject({ emailVerified: true, student: { name: "Zara Ahmed", phone: "+447912345678" } });
    expect(found).toMatchObject({ payOnline: false, autopayText: null });

    const [elsewhere] = await db
      .insert(courses)
      .values({ academyId: s.otherAcademy.id, name: "Urdu", priceMinor: 5000, startDate: "2027-01-05", endDate: "2027-03-01", paymentPlan: { kind: "equal", count: 1 } })
      .returning();
    await expect(getCourseForEnrollment(db, actor, elsewhere.id, NOW)).rejects.toThrow(NotFoundError);
    await expect(getCourseForEnrollment(db, actor, "not-a-course", NOW)).rejects.toThrow(NotFoundError);
    await expect(getCourseForEnrollment(db, s.owner, s.course.id, NOW)).rejects.toThrow(ForbiddenError);
    await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    await expect(getCourseForEnrollment(db, actor, s.course.id, NOW)).rejects.toThrow(NotFoundError);
  });

  test("where Safepay is connected, says what the student agrees to, or nothing for a course paid in one go", async () => {
    const db = await createTestDb();
    const { s } = await safepayAcademy(db, NOW);
    const { actor } = await signedUpStudent(db, s, NOW);
    const rs100 = "Rs\u00a0100.00";
    expect(await getCourseForEnrollment(db, actor, s.course.id, NOW)).toMatchObject({
      payOnline: true, autopayText: `${rs100} now, then ${rs100} charged automatically on the same date each month, 2 times, through Safepay.`,
    });
    await db.update(courses).set({ paymentPlan: { kind: "equal", count: 1 } }).where(eq(courses.id, s.course.id));
    expect(await getCourseForEnrollment(db, actor, s.course.id, NOW)).toMatchObject({ payOnline: true, autopayText: null });
  });
});

describe("updateMyDetails", () => {
  test("a student corrects their own details; a bad phone or a future birthday is refused", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, userId, studentId } = await signedUpStudent(db, s, NOW);
    expect(await failure(updateMyDetails(db, actor, { name: "Zara", phone: "123", dateOfBirth: null }))).toBe("invalid_phone");
    expect(await failure(updateMyDetails(db, actor, { name: "Zara", phone: "07911 123456", dateOfBirth: "2999-01-01" }))).toBe("invalid_date_of_birth");
    expect(await failure(updateMyDetails(db, actor, { name: " ", phone: "07911 123456", dateOfBirth: null }))).toBe("name_required");
    await updateMyDetails(db, actor, { name: "Zara A. Ahmed", phone: "07911 123456", dateOfBirth: "2001-02-03" });
    const [row] = await db.select().from(students).where(eq(students.id, studentId));
    expect(row).toMatchObject({ name: "Zara A. Ahmed", phone: "+447911123456", dateOfBirth: "2001-02-03" });
    expect((await db.select().from(users).where(eq(users.id, userId)))[0].name).toBe("Zara A. Ahmed");
    await expect(updateMyDetails(db, s.owner, { name: "Olivia", phone: "07911 123456", dateOfBirth: null })).rejects.toThrow(ForbiddenError);
  });
});
