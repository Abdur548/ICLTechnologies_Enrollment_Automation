import { describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment, signedUpStudent } from "../helpers/flows";
import { NO_FUNDS } from "../helpers/fake-safepay";
import { safepayEnrollment } from "../helpers/safepay";
import { courseRoster, listSignups, listStudents } from "@/services/students";
import { createCourse } from "@/services/courses";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment } from "@/services/payments";
import { startCheckout } from "@/services/safepay/checkout";
import { payByHand, stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import { ForbiddenError, NotFoundError } from "@/services/errors";

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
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

describe("card payments, as the owner sees them", () => {
  /** A student whose first instalment was charged; `twice` when they approved in two tabs. */
  async function paying(opts: { twice?: boolean } = {}) {
    const db = await createTestDb();
    const { s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW);
    const planId = new URL((await startCheckout(db, actor, enrollmentId, NOW)).url).searchParams.get("plan_id")!;
    const sub = fake.approve(planId);
    if (opts.twice) fake.approve(planId);
    await checkPayments(db, enrollmentId, NOW);
    const row = async (now = NOW) => (await listStudents(db, s.owner, {}, now))[0];
    return { db, s, fake, sub, enrollmentId, row };
  }
  const lines = (row: Awaited<ReturnType<typeof listStudents>>[number]) => row.instalments!.map((i) => [i.number, i.state, i.covered, i.paidBy]);

  test("what automatic payments cover, how each instalment was paid, and when the next one comes", async () => {
    const { db, s, enrollmentId, row } = await paying();
    expect(await row()).toMatchObject({
      autopay: { text: "Automatic payments on", tone: "ok", reason: null, next: { amountMinor: 10000, on: "2027-02-10" }, canStop: true },
      extraPayments: [], needsAttention: false,
    });
    expect(lines(await row())).toEqual([[1, "paid", false, "safepay"], [2, "due", true, null], [3, "due", true, null]]);
    await stopAutopay(db, s.owner, enrollmentId, NOW);
    await payByHand(db, s.owner, { enrollmentId, number: 2, how: "paid" }, NOW);
    await payByHand(db, s.owner, { enrollmentId, number: 3, how: "waived" }, NOW);
    expect(lines(await row())).toEqual([[1, "paid", false, "safepay"], [2, "paid", false, "hand"], [3, "waived", false, null]]);
    expect(await row()).toMatchObject({ autopay: { text: "Automatic payments stopped", canStop: false }, needsAttention: false });
  });

  test("a payment nothing was due for is listed until it is refunded, and needs attention", async () => {
    const { row } = await paying({ twice: true });
    expect(await row()).toMatchObject({
      extraPayments: [{ amountMinor: 10000, paidAt: NOW, ref: expect.stringMatching(/^txn_/) }], needsAttention: true,
    });
  });

  test("a failed charge needs attention at once, and says why, also after Safepay has given up", async () => {
    const { db, fake, sub, enrollmentId, row } = await paying();
    const txn = fake.charge(sub, "RETRY", FEB);
    await checkPayments(db, enrollmentId, FEB);
    expect(await row(FEB)).toMatchObject({ needsAttention: true, autopay: { text: "Automatic payment failed", reason: NO_FUNDS, next: null, canStop: true } });
    const later = new Date(FEB.getTime() + 3 * 86_400_000);
    fake.setCharge(txn, "FAILED");
    await checkPayments(db, enrollmentId, later);
    expect(await row(later)).toMatchObject({ needsAttention: true, autopay: { text: "Automatic payments failed", reason: NO_FUNDS, canStop: false } });
  });

  test("a stop that Safepay hasn't confirmed needs attention", async () => {
    const { db, s, fake, enrollmentId, row } = await paying();
    fake.fault = "unreachable";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await stopAutopay(db, s.owner, enrollmentId, NOW)).toEqual({ stopped: false });
    log.mockRestore();
    expect(await row()).toMatchObject({ needsAttention: true, autopay: { text: "Stopping automatic payments", canStop: false } });
  });

  test("a teacher sees none of it", async () => {
    const { db, s } = await paying({ twice: true });
    const [row] = await listStudents(db, s.teacher, {}, NOW);
    expect(row).toMatchObject({ studentName: "Ali Khan", needsAttention: false });
    for (const field of ["instalments", "autopay", "extraPayments"]) expect(row).not.toHaveProperty(field);
  });

  test("an academy without card payments sees plain payments", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    const [row] = await listStudents(db, s.owner, {}, NOW);
    expect(lines(row)).toEqual([[1, "paid", false, null], [2, "due", false, null], [3, "due", false, null]]);
    expect(row).toMatchObject({ autopay: null, extraPayments: [] });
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
