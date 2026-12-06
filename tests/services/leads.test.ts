import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { confirmEnrollment, createLead, getForm, importLeads, submitDetails, type DetailsInput } from "@/services/leads";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/errors";
import { InvalidTransitionError } from "@/domain/lifecycle";
import { readOutbox } from "@/services/outbox";
import { consents, courses, enrollments, guardians, instalments, students } from "@/db/schema";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z");
const tokenOf = (url: string) => url.split("/f/")[1];

function details(s: Seed, over: Partial<DetailsInput> = {}): DetailsInput {
  return {
    courseId: s.course.id,
    filledBy: "guardian",
    student: { name: "Ali Khan", dateOfBirth: "2015-04-01" },
    guardians: [{ name: "Sara Khan", email: "sara@example.com", phone: "07911 123456", relationship: "mother" }],
    ...over,
  };
}

async function lead(db: Db, s: Seed) {
  const { enrollmentId, formUrl } = await createLead(db, s.owner, s.academy.id, { name: "Sara Khan", email: "sara@example.com" }, "manual", NOW);
  return { enrollmentId, token: tokenOf(formUrl) };
}

async function state(db: Db, id: string) {
  return (await db.select().from(enrollments).where(eq(enrollments.id, id)))[0].state;
}

describe("leads", () => {
  test("a lead gets a details-form link addressed to them", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await lead(db, s);
    expect(await state(db, enrollmentId)).toBe("lead");
    const [row] = await readOutbox(db, 0, 10, { settleMs: 0 });
    expect(row.job).toMatchObject({ key: `lead:${enrollmentId}:details_link`, kind: "details_link", to: [{ role: "lead", email: "sara@example.com" }] });
    expect(String(row.job.data.formUrl)).toContain("/f/");
  });
  test("a teacher may add leads but another academy's owner may not", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await createLead(db, s.teacher, s.academy.id, { name: "A", phone: "07911 123456" }, "manual", NOW);
    await expect(createLead(db, s.otherOwner, s.academy.id, { name: "B", email: "b@x.com" }, "manual", NOW)).rejects.toThrow(ForbiddenError);
  });
  test("import creates good rows and reports bad ones", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const result = await importLeads(db, s.owner, "name,email,phone\nA,a@x.com,\nB,,\nC,,07911 123456\n", NOW);
    expect(result).toEqual({ created: 2, errors: [{ line: 3, message: "Needs an email or a valid phone number" }] });
  });
  test("the form shows the academy's active courses", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { token } = await lead(db, s);
    const form = await getForm(db, token, NOW);
    expect(form?.academy.name).toBe("Bright Tutors");
    expect(form?.courses.map((c) => c.name)).toEqual(["GCSE Maths"]);
    expect(form?.state).toBe("lead");
    expect(await getForm(db, "nope", NOW)).toBeNull();
  });
});

describe("details and confirmation", () => {
  test("a 12-year-old needs a guardian", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { token } = await lead(db, s);
    await expect(submitDetails(db, token, details(s, { guardians: [] }), NOW)).rejects.toMatchObject({ code: "guardian_required" });
  });
  test("details with a guardian are saved and can be resubmitted", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId, token } = await lead(db, s);
    await submitDetails(db, token, details(s), NOW);
    await submitDetails(db, token, details(s, { student: { name: "Ali Khan", dateOfBirth: "2015-04-02" } }), NOW);
    expect(await state(db, enrollmentId)).toBe("details_submitted");
    const all = await db.select().from(students);
    expect(all).toHaveLength(1);
    expect(all[0].dateOfBirth).toBe("2015-04-02");
    const g = await db.select().from(guardians);
    expect(g).toHaveLength(1);
    expect(g[0].phone).toBe("+447911123456");
  });
  test("a course from another academy is rejected", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const [foreign] = await db.insert(courses).values({
      academyId: s.otherAcademy.id, name: "X", priceMinor: 100, startDate: "2027-01-01", endDate: "2027-02-01", paymentPlan: { kind: "equal", count: 1 },
    }).returning();
    const { token } = await lead(db, s);
    await expect(submitDetails(db, token, details(s, { courseId: foreign.id }), NOW)).rejects.toMatchObject({ code: "invalid_course" });
  });
  test("an invalid guardian phone is rejected", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { token } = await lead(db, s);
    await expect(
      submitDetails(db, token, details(s, { guardians: [{ name: "S", email: "s@x.com", phone: "12", relationship: "mother" }] }), NOW),
    ).rejects.toMatchObject({ code: "invalid_phone" });
  });
  test("confirming creates the instalments, records consent and asks the guardian to pay", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId, token } = await lead(db, s);
    await submitDetails(db, token, details(s), NOW);
    await confirmEnrollment(db, token, { agreedByName: "Sara Khan", agreedByRole: "guardian", ip: "1.2.3.4" }, NOW);
    expect(await state(db, enrollmentId)).toBe("confirmed");
    const inst = await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(instalments.number);
    expect(inst.map((i) => [i.amountMinor, i.dueDate])).toEqual([[10000, "2027-01-10"], [10000, "2027-02-10"], [10000, "2027-03-10"]]);
    expect(await db.select().from(consents)).toHaveLength(1);
    const pay = (await readOutbox(db, 0, 10, { settleMs: 0 })).find((r) => r.job.kind === "payment_request")!;
    expect(pay.job.key).toBe(`enr:${enrollmentId}:payment_request`);
    expect(pay.job.to.map((r) => r.role)).toEqual(["guardian"]);
    expect(pay.job.data).toMatchObject({ amountMinor: 10000, currency: "GBP", dueDate: "2027-01-10", paymentUrl: null });
  });
  test("an expired form link is not found", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { token } = await lead(db, s);
    const later = new Date(NOW.getTime() + 31 * 86_400_000);
    expect(await getForm(db, token, later)).toBeNull();
    await expect(confirmEnrollment(db, token, { agreedByName: "S", agreedByRole: "guardian", ip: "x" }, later)).rejects.toThrow(NotFoundError);
  });
  test("confirming twice fails and adds no instalments", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId, token } = await lead(db, s);
    await submitDetails(db, token, details(s), NOW);
    const c = { agreedByName: "Sara", agreedByRole: "guardian" as const, ip: "x" };
    await confirmEnrollment(db, token, c, NOW);
    await expect(confirmEnrollment(db, token, c, NOW)).rejects.toThrow(InvalidTransitionError);
    expect(await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId))).toHaveLength(3);
  });
  test("a full course turns new students away", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await db.update(courses).set({ seatLimit: 1 }).where(eq(courses.id, s.course.id));
    await db.insert(enrollments).values({ academyId: s.academy.id, courseId: s.course.id, state: "enrolled", source: "manual", leadName: "First" });
    const { token } = await lead(db, s);
    await expect(submitDetails(db, token, details(s), NOW)).rejects.toMatchObject({ code: "course_full" });
  });
  test("a returning student is reused for a second course", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const first = await lead(db, s);
    await submitDetails(db, first.token, details(s), NOW);
    const second = await lead(db, s);
    await submitDetails(db, second.token, details(s), NOW);
    expect(await db.select().from(students)).toHaveLength(1);
  });
});

describe("returning students and strangers", () => {
  const dad = { name: "Omar Khan", email: "omar@example.com", phone: null, relationship: "father" };
  const sara = { name: "Sara Khan", email: "sara@example.com", phone: "07911 123456", relationship: "mother" };
  const guardiansOf = async (db: Db, studentId: string) =>
    (await db.select().from(guardians).where(eq(guardians.studentId, studentId))).map((g) => g.email).sort();

  test("a stranger's form cannot attach to an existing child or change their record", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const first = await lead(db, s);
    await submitDetails(db, first.token, details(s, { student: { name: "Ali Khan", dateOfBirth: "2015-04-01", phone: "07911 000111" } }), NOW);
    const [original] = await db.select().from(students);
    const second = await lead(db, s);
    await submitDetails(db, second.token, details(s, {
      student: { name: "Ali Khan", dateOfBirth: "2015-04-01", phone: "07912 345678" },
      guardians: [sara, { name: "Mallory", email: "mallory@evil.test", relationship: "uncle" }],
    }), NOW);
    expect(await guardiansOf(db, original.id)).toEqual(["sara@example.com"]);
    expect((await db.select().from(students).where(eq(students.id, original.id)))[0].phone).toBe("+447911000111");
    expect(await db.select().from(students)).toHaveLength(2);
  });
  test("re-enrolling with one of two parents keeps both parents", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const first = await lead(db, s);
    await submitDetails(db, first.token, details(s, { guardians: [sara, dad] }), NOW);
    const second = await lead(db, s);
    await submitDetails(db, second.token, details(s, { guardians: [sara] }), NOW);
    const all = await db.select().from(students);
    expect(all).toHaveLength(1);
    expect(await guardiansOf(db, all[0].id)).toEqual(["omar@example.com", "sara@example.com"]);
  });
  test("resubmitting a form that reused a shared record does not change it", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const first = await lead(db, s);
    await submitDetails(db, first.token, details(s, { guardians: [sara, dad] }), NOW);
    const second = await lead(db, s);
    await submitDetails(db, second.token, details(s, { guardians: [sara] }), NOW);
    await submitDetails(db, second.token, details(s, { guardians: [{ ...sara, email: "new@evil.test" }] }), NOW);
    const [shared] = await db.select().from(students).orderBy(students.createdAt);
    expect(await guardiansOf(db, shared.id)).toEqual(["omar@example.com", "sara@example.com"]);
  });
  test("an adult with no guardian must give an email or phone", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { token } = await lead(db, s);
    await expect(
      submitDetails(db, token, details(s, { filledBy: "student", student: { name: "Adult", dateOfBirth: "1990-01-01" }, guardians: [] }), NOW),
    ).rejects.toMatchObject({ code: "contact_required" });
  });
});

test("ValidationError is what the form errors use", () => {
  expect(new ValidationError("x").code).toBe("x");
});
