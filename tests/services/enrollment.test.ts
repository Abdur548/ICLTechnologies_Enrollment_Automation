import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { signedUpStudent } from "../helpers/flows";
import { safepayAcademy } from "../helpers/safepay";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment } from "@/services/payments";
import { setAcademyActive } from "@/services/academies";
import { updateCourse } from "@/services/courses";
import { readOutbox } from "@/services/outbox";
import { ForbiddenError, NotFoundError } from "@/services/errors";
import { consents, courses, enrollments, instalments, students, users } from "@/db/schema";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z");
const details = { name: "Zara Ahmed", dateOfBirth: "2009-05-14", phone: "+44 7911 123456" };
const manual = { ip: "127.0.0.1", autopayText: null };

/** The ValidationError code (or error name) a promise rejects with; null if it resolves. */
async function failure(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).name;
  }
}

const jobs = async (db: Db) => (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job);
const enrollmentsOf = (db: Db, studentId: string) => db.select().from(enrollments).where(eq(enrollments.studentId, studentId));
const zaraAsRecipient = { name: "Zara Ahmed", role: "student", email: "zara@example.com", phone: "+447911123456" };

describe("enrollStudent", () => {
  test("a student must confirm their email before enrolling", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW, { verified: false });
    expect(await failure(enrollStudent(db, actor, s.course.id, details, manual, NOW))).toBe("email_unverified");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(0);
  });

  test("only a student account can enroll", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(enrollStudent(db, s.owner, s.course.id, details, manual, NOW)).rejects.toThrow(ForbiddenError);
  });

  test("without a card, the enrollment waits for the owner and the student is asked to pay", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, userId, studentId } = await signedUpStudent(db, s, NOW, { name: "Zara", email: "zara@example.com" });
    const result = await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    expect(result).toMatchObject({ payOnline: false, courseName: s.course.name, academyName: s.academy.name });

    const [e] = await enrollmentsOf(db, studentId);
    expect(e).toMatchObject({ id: result.enrollmentId, state: "confirmed", courseId: s.course.id, academyId: s.academy.id, confirmedAt: NOW });
    const plan = await db.select().from(instalments).where(eq(instalments.enrollmentId, e.id)).orderBy(instalments.number);
    expect(plan.map((i) => [i.number, i.amountMinor, i.dueDate, i.status])).toEqual([
      [1, 10000, "2027-01-10", "due"],
      [2, 10000, "2027-02-10", "due"],
      [3, 10000, "2027-03-10", "due"],
    ]);
    const agreed = await db.select().from(consents).where(eq(consents.enrollmentId, e.id));
    expect(agreed).toMatchObject([{ agreedByName: "Zara Ahmed", agreedByRole: "student", ip: "127.0.0.1", autopayAgreedAt: null, autopayText: null }]);

    const requests = (await jobs(db)).filter((j) => j.kind === "payment_request");
    expect(requests.map((j) => j.to)).toEqual([[zaraAsRecipient]]);
    expect(requests[0].data).toMatchObject({ amountMinor: 10000, currency: "GBP", dueDate: "2027-01-10", instalmentCount: 3, paymentUrl: null });

    const [student] = await db.select().from(students).where(eq(students.id, studentId));
    expect(student).toMatchObject({ name: "Zara Ahmed", dateOfBirth: "2009-05-14", phone: "+447911123456" });
    const [account] = await db.select().from(users).where(eq(users.id, userId));
    expect(account.name).toBe("Zara Ahmed");
  });


  test("enrolling twice in one course is refused", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    expect(await failure(enrollStudent(db, actor, s.course.id, details, manual, NOW))).toBe("already_enrolled");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(1);
  });

  test("a double-clicked Enroll leaves one enrollment and one plan", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    const results = await Promise.allSettled([
      enrollStudent(db, actor, s.course.id, details, manual, NOW),
      enrollStudent(db, actor, s.course.id, details, manual, NOW),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect((refused.reason as { code?: string }).code).toBe("already_enrolled");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(1);
    expect(await db.select().from(instalments)).toHaveLength(3);
  });

  test("the database itself refuses a second active enrollment of a student in one course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { studentId } = await signedUpStudent(db, s, NOW);
    const row = { academyId: s.academy.id, courseId: s.course.id, studentId, state: "confirmed" as const };
    await db.insert(enrollments).values(row);
    await expect(db.insert(enrollments).values(row)).rejects.toThrow();
  });

  test("only this academy's open courses can be enrolled in", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor } = await signedUpStudent(db, s, NOW);
    const [elsewhere] = await db
      .insert(courses)
      .values({ academyId: s.otherAcademy.id, name: "Urdu", priceMinor: 5000, startDate: "2027-01-05", endDate: "2027-03-01", paymentPlan: { kind: "equal", count: 1 } })
      .returning();
    await expect(enrollStudent(db, actor, elsewhere.id, details, manual, NOW)).rejects.toThrow(NotFoundError);
    await expect(enrollStudent(db, actor, "not-a-course", details, manual, NOW)).rejects.toThrow(NotFoundError);
    await db.update(courses).set({ active: false }).where(eq(courses.id, s.course.id));
    await expect(enrollStudent(db, actor, s.course.id, details, manual, NOW)).rejects.toThrow(NotFoundError);
    await db.update(courses).set({ active: true }).where(eq(courses.id, s.course.id));
    await setAcademyActive(db, s.admin, s.academy.id, false);
    await expect(enrollStudent(db, actor, s.course.id, details, manual, NOW)).rejects.toThrow(NotFoundError);
  });

  test("a full course turns the student away", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await db.update(courses).set({ seatLimit: 1 }).where(eq(courses.id, s.course.id));
    const ali = await signedUpStudent(db, s, NOW, { name: "Ali Khan" });
    const { enrollmentId } = await enrollStudent(db, ali.actor, s.course.id, { ...details, name: "Ali Khan" }, manual, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    expect(await failure(enrollStudent(db, actor, s.course.id, details, manual, NOW))).toBe("course_full");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(0);
  });

  test("the student's details are checked", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    const tryWith = (change: Partial<typeof details>) => failure(enrollStudent(db, actor, s.course.id, { ...details, ...change }, manual, NOW));
    expect(await tryWith({ dateOfBirth: "2027-01-11" })).toBe("invalid_date_of_birth");
    expect(await tryWith({ dateOfBirth: "14/05/2009" })).toBe("invalid_date_of_birth");
    expect(await tryWith({ name: "  " })).toBe("name_required");
    expect(await tryWith({ phone: "123" })).toBe("invalid_phone");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(0);
  });

  test("the owner's Mark as paid enrolls a card-less enrollment without making a second login", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW, { email: "zara@example.com" });
    const { enrollmentId } = await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    expect(await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW)).toEqual({ alreadyPaid: false, enrolledNow: true });
    expect((await enrollmentsOf(db, studentId)).map((e) => e.state)).toEqual(["enrolled"]);
    expect(await db.select().from(users).where(eq(users.studentId, studentId))).toHaveLength(1);
    const queued = await jobs(db);
    expect(queued.map((j) => j.kind).sort()).toEqual(["owner_new_paid", "payment_request", "verify_email", "welcome"]);
    expect(queued.find((j) => j.kind === "welcome")!.to).toEqual([zaraAsRecipient]);
  });
});

describe("enrolling where the academy takes cards through Safepay", () => {
  const RUPEES_100 = "Rs\u00a0100.00";
  const SENTENCE = `${RUPEES_100} now, then ${RUPEES_100} charged automatically on the same date each month, 2 times, through Safepay.`;
  const online = { ip: "127.0.0.1", autopayText: SENTENCE };

  test("their agreement to automatic payments is kept word for word, and no message asks them to pay yet", async () => {
    const db = await createTestDb();
    const { s } = await safepayAcademy(db, NOW);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    const result = await enrollStudent(db, actor, s.course.id, details, online, NOW);
    expect(result).toMatchObject({ payOnline: true, courseName: s.course.name, academyName: s.academy.name });
    expect(await enrollmentsOf(db, studentId)).toMatchObject([{ id: result.enrollmentId, state: "confirmed" }]);
    expect(await db.select().from(consents)).toMatchObject([{ enrollmentId: result.enrollmentId, autopayAgreedAt: NOW, autopayText: SENTENCE }]);
    expect((await jobs(db)).map((j) => j.kind)).toEqual(["verify_email"]); // from signing up
  });

  test("they can't enroll without agreeing, or by agreeing to a price that has changed", async () => {
    const db = await createTestDb();
    const { s } = await safepayAcademy(db, NOW);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    expect(await failure(enrollStudent(db, actor, s.course.id, details, manual, NOW))).toBe("autopay_consent");
    await updateCourse(db, s.owner, s.course.id, { priceMinor: 45000 });
    expect(await failure(enrollStudent(db, actor, s.course.id, details, online, NOW))).toBe("price_changed");
    await updateCourse(db, s.owner, s.course.id, { paymentPlan: { kind: "equal", count: 1 } });
    expect(await failure(enrollStudent(db, actor, s.course.id, details, online, NOW))).toBe("price_changed");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(0);
  });

  test("a course paid in one go needs no agreement", async () => {
    const db = await createTestDb();
    const { s } = await safepayAcademy(db, NOW, { paymentPlan: { kind: "equal", count: 1 } });
    const { actor } = await signedUpStudent(db, s, NOW);
    expect(await enrollStudent(db, actor, s.course.id, details, manual, NOW)).toMatchObject({ payOnline: true });
    expect(await db.select().from(consents)).toMatchObject([{ autopayAgreedAt: null, autopayText: null }]);
  });
});
