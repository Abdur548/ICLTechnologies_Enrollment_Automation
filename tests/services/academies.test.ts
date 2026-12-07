import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment, signedUpStudent } from "../helpers/flows";
import { createAcademy, listAcademies, setAcademyActive, updateAcademySettings } from "@/services/academies";
import { createCourse, updateCourse } from "@/services/courses";
import { enrollStudent } from "@/services/enrollment";
import { recordInstalmentPayment } from "@/services/payments";
import { ForbiddenError } from "@/services/errors";
import { academies, users } from "@/db/schema";
import { readOutbox } from "@/services/outbox";

const NOW = new Date("2027-01-10T10:00:00Z");

const input = { name: "New Academy", slug: "new", timeZone: "Asia/Dubai", currency: "AED" as const, country: "AE" as const, ownerName: "Nadia", ownerEmail: "nadia@new.test" };

describe("academies", () => {
  test("an admin creates an academy with its owner", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { academyId, ownerUserId, setPasswordUrl } = await createAcademy(db, s.admin, input);
    const [owner] = await db.select().from(users).where(eq(users.id, ownerUserId));
    expect(owner).toMatchObject({ academyId, role: "owner", email: "nadia@new.test" });
    const [job] = (await readOutbox(db, 0, 10, { settleMs: 0 })).map((r) => r.job);
    expect(job).toMatchObject({ kind: "set_password", academyId, to: [{ email: "nadia@new.test" }], data: { url: setPasswordUrl, academyName: "New Academy" } });
    expect(await createAcademy(db, s.admin, { ...input, slug: "new2", ownerEmail: "tom@bright.test" }).catch((e) => e.code)).toBe("email_taken");
  });
  test("a teacher cannot create an academy", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(createAcademy(db, s.teacher, input)).rejects.toThrow(ForbiddenError);
  });
  test("only an admin switches WhatsApp on, since ICL sets up the number", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(updateAcademySettings(db, s.owner, s.academy.id, { whatsappEnabled: true })).rejects.toThrow(ForbiddenError);
    await updateAcademySettings(db, s.admin, s.academy.id, { whatsappEnabled: true });
    expect((await db.select().from(academies).where(eq(academies.id, s.academy.id)))[0].whatsappEnabled).toBe(true);
  });
  test("an owner cannot switch their academy off", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await expect(setAcademyActive(db, s.owner, s.academy.id, false)).rejects.toThrow(ForbiddenError);
  });
  test("an owner updates their own settings but not another academy's", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await updateAcademySettings(db, s.owner, s.academy.id, { termsUrl: "https://bright.test/terms" });
    const [a] = await db.select().from(academies).where(eq(academies.id, s.academy.id));
    expect(a).toMatchObject({ whatsappEnabled: false, termsUrl: "https://bright.test/terms" });
    await expect(updateAcademySettings(db, s.owner, s.otherAcademy.id, { whatsappEnabled: true })).rejects.toThrow(ForbiddenError);
    await expect(updateAcademySettings(db, s.teacher, s.academy.id, { whatsappEnabled: false })).rejects.toThrow(ForbiddenError);
  });
});

describe("listAcademies", () => {
  test("the admin sees each academy's sign-ups, enrolled students and active courses", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await signedUpStudent(db, s, NOW, { name: "Nadia Noor" });
    await confirmedEnrollment(db, s, NOW, { studentName: "Ali Khan" });
    const bilal = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt", studentEmail: "bilal@example.com" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: bilal.enrollmentId, number: 1 }, NOW);
    // Bilal also takes a second course, which then closes: still one enrolled student, one active course.
    const { courseId } = await createCourse(db, s.owner, {
      name: "Art", priceMinor: 100, startDate: "2027-01-01", endDate: "2027-02-01", paymentPlan: { kind: "equal", count: 1 }, teacherIds: [],
    });
    const art = await enrollStudent(db, bilal.actor, courseId, { name: "Bilal Butt", dateOfBirth: "2000-04-01", phone: "07912 345678" }, { ip: "127.0.0.1", paymentMode: "manual" }, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId: art.enrollmentId, number: 1 }, NOW);
    await updateCourse(db, s.owner, courseId, { active: false });

    const rows = await listAcademies(db, s.admin);
    expect(rows.map((a) => [a.slug, a.signups, a.enrolled, a.activeCourses])).toEqual([["bright", 3, 1, 1], ["other", 0, 0, 0]]);
    await expect(listAcademies(db, s.owner)).rejects.toThrow(ForbiddenError);
  });
});
