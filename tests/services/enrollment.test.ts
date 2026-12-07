import { afterEach, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { signedUpStudent } from "../helpers/flows";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment } from "@/services/payments";
import { setAcademyActive } from "@/services/academies";
import { readOutbox } from "@/services/outbox";
import { ForbiddenError, NotFoundError } from "@/services/errors";
import { consents, courses, enrollments, instalments, students, users } from "@/db/schema";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z");
const details = { name: "Zara Ahmed", dateOfBirth: "2009-05-14", phone: "07911 123456" };
const manual = { ip: "127.0.0.1", paymentMode: "manual" as const };
const demo = { ip: "127.0.0.1", paymentMode: "demo" as const };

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

afterEach(() => {
  vi.unstubAllEnvs();
});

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
    expect(result).toMatchObject({ enrolled: false, courseName: s.course.name, academyName: s.academy.name });

    const [e] = await enrollmentsOf(db, studentId);
    expect(e).toMatchObject({ id: result.enrollmentId, state: "confirmed", courseId: s.course.id, academyId: s.academy.id, confirmedAt: NOW });
    const plan = await db.select().from(instalments).where(eq(instalments.enrollmentId, e.id)).orderBy(instalments.number);
    expect(plan.map((i) => [i.number, i.amountMinor, i.dueDate, i.status])).toEqual([
      [1, 10000, "2027-01-10", "due"],
      [2, 10000, "2027-02-10", "due"],
      [3, 10000, "2027-03-10", "due"],
    ]);
    const agreed = await db.select().from(consents).where(eq(consents.enrollmentId, e.id));
    expect(agreed.map((c) => [c.agreedByName, c.agreedByRole, c.ip])).toEqual([["Zara Ahmed", "student", "127.0.0.1"]]);

    const requests = (await jobs(db)).filter((j) => j.kind === "payment_request");
    expect(requests.map((j) => j.to)).toEqual([[zaraAsRecipient]]);
    expect(requests[0].data).toMatchObject({ amountMinor: 10000, currency: "GBP", dueDate: "2027-01-10", instalmentCount: 3, paymentUrl: null });

    const [student] = await db.select().from(students).where(eq(students.id, studentId));
    expect(student).toMatchObject({ name: "Zara Ahmed", dateOfBirth: "2009-05-14", phone: "+447911123456" });
    const [account] = await db.select().from(users).where(eq(users.id, userId));
    expect(account.name).toBe("Zara Ahmed");
  });

  test("the demo payment enrolls at once, as a real payment would", async () => {
    vi.stubEnv("DEMO_PAYMENTS", "1");
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW, { email: "zara@example.com" });
    const { enrollmentId, enrolled } = await enrollStudent(db, actor, s.course.id, details, demo, NOW);
    expect(enrolled).toBe(true);
    expect((await enrollmentsOf(db, studentId)).map((e) => e.state)).toEqual(["enrolled"]);
    const [first] = await db.select().from(instalments).where(and(eq(instalments.enrollmentId, enrollmentId), eq(instalments.number, 1)));
    expect(first).toMatchObject({ status: "paid", externalRef: `demo:${enrollmentId}:1` });

    const queued = await jobs(db);
    expect(queued.map((j) => j.kind).sort()).toEqual(["owner_new_paid", "verify_email", "welcome"]);
    expect(queued.find((j) => j.kind === "welcome")!.to).toEqual([zaraAsRecipient]);
  });

  test("the demo payment is refused unless switched on, and never in production", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    vi.stubEnv("DEMO_PAYMENTS", undefined);
    await expect(enrollStudent(db, actor, s.course.id, details, demo, NOW)).rejects.toThrow(ForbiddenError);
    vi.stubEnv("DEMO_PAYMENTS", "1");
    vi.stubEnv("NODE_ENV", "production");
    await expect(enrollStudent(db, actor, s.course.id, details, demo, NOW)).rejects.toThrow(ForbiddenError);
    expect(await enrollmentsOf(db, studentId)).toHaveLength(0);
  });

  test("enrolling twice in one course is refused", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    expect(await failure(enrollStudent(db, actor, s.course.id, details, manual, NOW))).toBe("already_enrolled");
    expect(await enrollmentsOf(db, studentId)).toHaveLength(1);
  });

  test("a double-clicked Enroll leaves one enrollment and one payment", async () => {
    vi.stubEnv("DEMO_PAYMENTS", "1");
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    const results = await Promise.allSettled([
      enrollStudent(db, actor, s.course.id, details, demo, NOW),
      enrollStudent(db, actor, s.course.id, details, demo, NOW),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect((refused.reason as { code?: string }).code).toBe("already_enrolled");
    const rows = await enrollmentsOf(db, studentId);
    expect(rows).toHaveLength(1);
    const paid = await db.select().from(instalments).where(and(eq(instalments.enrollmentId, rows[0].id), eq(instalments.status, "paid")));
    expect(paid).toHaveLength(1);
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
    const { actor, studentId } = await signedUpStudent(db, s, NOW);
    const { enrollmentId } = await enrollStudent(db, actor, s.course.id, details, manual, NOW);
    expect(await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW)).toEqual({ alreadyPaid: false, enrolledNow: true });
    expect((await enrollmentsOf(db, studentId)).map((e) => e.state)).toEqual(["enrolled"]);
    expect(await db.select().from(users).where(eq(users.studentId, studentId))).toHaveLength(1);
  });
});
