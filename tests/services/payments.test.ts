import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { confirmedEnrollment } from "../helpers/flows";
import { recordInstalmentPayment, setPaused, waiveInstalment } from "@/services/payments";
import { ForbiddenError, NotFoundError } from "@/services/errors";
import { readOutbox } from "@/services/outbox";
import { appUrl } from "@/services/tokens";
import { enrollments, instalments, users } from "@/db/schema";
import type { Db } from "@/db/client";

const NOW = new Date("2027-01-10T10:00:00Z");
const enrollment = async (db: Db, id: string) => (await db.select().from(enrollments).where(eq(enrollments.id, id)))[0];

describe("recordInstalmentPayment", () => {
  test("the first instalment enrolls the student once, however often it is reported", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    expect(await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW)).toEqual({ alreadyPaid: false, enrolledNow: true });
    expect(await recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 1, externalRef: "pi_1" }, NOW)).toEqual({ alreadyPaid: true, enrolledNow: false });
    expect((await enrollment(db, enrollmentId)).state).toBe("enrolled");
    const jobs = (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job);
    expect(jobs.filter((j) => j.kind === "welcome")).toHaveLength(1);
    expect(jobs.filter((j) => j.kind === "owner_new_paid").map((j) => j.to)).toEqual([[{ name: "Olivia Owner", role: "owner", email: "owner@bright.test", phone: null }]]);
    expect(await db.select().from(users).where(eq(users.role, "student"))).toHaveLength(1);
  });
  test("the welcome message links to the student's dashboard", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    const jobs = (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job);
    expect(jobs.find((j) => j.kind === "welcome")!.data).toMatchObject({ portalUrl: appUrl("/me") });
  });
  test("the same payment reference twice is a no-op", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 1, externalRef: "pi_1" }, NOW);
    expect(await recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 1, externalRef: "pi_1" }, NOW)).toEqual({ alreadyPaid: true, enrolledNow: false });
    expect(await recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 2, externalRef: "pi_1" }, NOW)).toEqual({ alreadyPaid: true, enrolledNow: false });
    const second = (await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId))).find((i) => i.number === 2)!;
    expect(second.status).toBe("due");
  });
  test("paying instalment 2 first does not enroll", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    expect(await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 2 }, NOW)).toEqual({ alreadyPaid: false, enrolledNow: false });
    expect((await enrollment(db, enrollmentId)).state).toBe("confirmed");
  });
  test("a teacher cannot mark payments", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await expect(recordInstalmentPayment(db, s.teacher, { enrollmentId, number: 1 }, NOW)).rejects.toThrow(ForbiddenError);
  });
  test("another academy's owner gets not-found", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await expect(recordInstalmentPayment(db, s.otherOwner, { enrollmentId, number: 1 }, NOW)).rejects.toThrow(NotFoundError);
    await expect(setPaused(db, s.otherOwner, enrollmentId, true)).rejects.toThrow(NotFoundError);
  });
  test("an unknown enrollment or instalment is not found", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await expect(recordInstalmentPayment(db, "payment_service", { enrollmentId: "00000000-0000-0000-0000-000000000000", number: 1 }, NOW)).rejects.toThrow(NotFoundError);
    await expect(recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 9 }, NOW)).rejects.toThrow(NotFoundError);
  });
  test("waiving the first instalment also enrolls", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await waiveInstalment(db, s.owner, enrollmentId, 1, NOW);
    expect((await enrollment(db, enrollmentId)).state).toBe("enrolled");
    await expect(waiveInstalment(db, s.teacher, enrollmentId, 2, NOW)).rejects.toThrow(ForbiddenError);
  });
  test("a first payment marked by hand or waived later starts the later instalments from that day", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const plan = async (id: string) =>
      (await db.select().from(instalments).where(eq(instalments.enrollmentId, id)).orderBy(instalments.number)).map((i) => [i.number, i.dueDate, i.status]);
    const paid = await confirmedEnrollment(db, s, NOW, { studentName: "Ali Khan" }); // dated 10 Jan, 10 Feb, 10 Mar
    const waived = await confirmedEnrollment(db, s, NOW, { studentName: "Sara Malik" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: paid.enrollmentId, number: 1 }, new Date("2027-02-15T12:00:00Z"));
    await waiveInstalment(db, s.owner, waived.enrollmentId, 1, new Date("2027-01-31T12:00:00Z"));
    expect(await plan(paid.enrollmentId)).toEqual([[1, "2027-01-10", "paid"], [2, "2027-03-15", "due"], [3, "2027-04-15", "due"]]);
    expect(await plan(waived.enrollmentId)).toEqual([[1, "2027-01-10", "waived"], [2, "2027-02-28", "due"], [3, "2027-03-31", "due"]]);
  });

  test("only the owner pauses", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { enrollmentId } = await confirmedEnrollment(db, s, NOW);
    await setPaused(db, s.owner, enrollmentId, true);
    expect((await enrollment(db, enrollmentId)).paused).toBe(true);
    await expect(setPaused(db, s.teacher, enrollmentId, false)).rejects.toThrow(ForbiddenError);
  });
});
