import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { confirmedEnrollment, signedUpStudent } from "../helpers/flows";
import { safepayEnrollment } from "../helpers/safepay";
import { consents, instalments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { MessageKind } from "@/domain/messages";
import type { Actor } from "@/domain/permissions";
import { dueReminderJobs, recordSent } from "@/services/reminders";
import { recordInstalmentPayment, setPaused } from "@/services/payments";
import { addAssignment, addSession, cancelSession, moveSession } from "@/services/schedule";
import { setAcademyActive } from "@/services/academies";
import { enrollStudent } from "@/services/enrollment";
import { startCheckout } from "@/services/safepay/checkout";
import { stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import type { Db } from "@/db/client";
import type { FakeSafepay } from "../helpers/fake-safepay";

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
    await enrollStudent(db, actor, s.course.id, { name: "Zara Ahmed", dateOfBirth: "2000-04-01", phone: "07912 345678" }, { ip: "127.0.0.1", autopayText: null }, NOW);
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

describe("paying by card", () => {
  const DEPOSIT: PaymentPlan = { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 };
  let db: Db;
  let s: Seed;
  let fake: FakeSafepay;
  let actor: Actor;
  let enrollmentId: string;
  let payPage: string;

  async function enrolledWith(paymentPlan?: PaymentPlan) {
    ({ s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW, { paymentPlan }));
    payPage = `https://app.test/me/pay/${enrollmentId}`;
  }
  beforeEach(async () => {
    vi.stubEnv("APP_URL", "https://app.test");
    db = await createTestDb();
  });

  const atSafepay = async (now = NOW) => new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams;
  async function approve(now = NOW) {
    fake.approve((await atSafepay(now)).get("plan_id")!);
    await checkPayments(db, enrollmentId, now);
  }
  const instalment = async (number: number) =>
    (await db.select().from(instalments).where(and(eq(instalments.enrollmentId, enrollmentId), eq(instalments.number, number))))[0].id;
  /** What a reminder run at this moment sends about payments. */
  const sent = async (now: string) => {
    const other: MessageKind[] = ["owner_weekly", "enroll_nudge"];
    return (await dueReminderJobs(db, at(now))).filter((j) => j.academyId === s.academy.id && !other.includes(j.kind));
  };
  const keysAt = async (now: string) => (await sent(now)).map((j) => j.key);

  test("an hour after enrolling, a student who hasn't paid gets the payment request, with the link", async () => {
    await enrolledWith();
    expect(await keysAt("2027-01-10T10:59:00Z")).toEqual([]);
    expect(await sent("2027-01-10T11:00:00Z")).toMatchObject([{
      key: `enr:${enrollmentId}:payment_request`, kind: "payment_request", sendAt: "2027-01-10T11:00:00.000Z",
      to: [{ role: "student", email: "ali.khan@example.com" }],
      data: { studentName: "Ali Khan", courseName: "GCSE Maths", amountMinor: 10000, currency: "PKR", dueDate: "2027-01-10", instalmentCount: 3, paymentUrl: payPage },
    }]);
  });

  test("then a nudge after 1 and 3 days instead of 'overdue', and the owner hears after 7 days as always", async () => {
    await enrolledWith();
    expect(await sent("2027-01-11T04:05:00Z")).toMatchObject([{
      key: `finish:${enrollmentId}:confirmed:nudge1d`, kind: "finish_payment", sendAt: "2027-01-11T04:00:00.000Z",
      data: { studentName: "Ali Khan", courseName: "GCSE Maths", step: "approve", amountMinor: 10000, currency: "PKR", paymentUrl: payPage },
    }]);
    expect(await keysAt("2027-01-13T04:05:00Z")).toEqual([`finish:${enrollmentId}:confirmed:nudge3d`]);
    expect(await keysAt("2027-01-17T04:05:00Z")).toEqual([`owner_overdue:${await instalment(1)}`]);
  });

  test("nobody is asked to pay while their bank is still working on it, only once it has said no", async () => {
    await enrolledWith();
    const charge = fake.charge(fake.approve((await atSafepay()).get("plan_id")!, null), "QUEUED");
    await checkPayments(db, enrollmentId, NOW);
    expect(await keysAt("2027-01-10T11:05:00Z")).toEqual([]);
    expect(await keysAt("2027-01-11T04:05:00Z")).toEqual([]);
    fake.setCharge(charge, "RETRY");
    await checkPayments(db, enrollmentId, at("2027-01-10T11:00:00Z"));
    expect(await keysAt("2027-01-10T11:05:00Z")).toEqual([`enr:${enrollmentId}:payment_request`]);
  });

  test("nor reminded of a late instalment they have just approved", async () => {
    await enrolledWith(DEPOSIT);
    fake.pay((await atSafepay()).get("tracker")!);
    await checkPayments(db, enrollmentId, NOW);
    const day = at("2027-02-11T03:00:00Z"); // instalment 2 was due yesterday
    fake.now = () => day;
    fake.approve((await atSafepay(day)).get("plan_id")!, "QUEUED");
    await checkPayments(db, enrollmentId, day);
    expect(await keysAt("2027-02-11T04:05:00Z")).toEqual([]);
  });

  test("nobody who has paid is asked again", async () => {
    await enrolledWith();
    await approve();
    for (const now of ["2027-01-10T11:05:00Z", "2027-01-11T04:05:00Z", "2027-01-13T04:05:00Z"]) expect(await keysAt(now)).toEqual([]);
  });

  test("3 days before an automatic charge the student hears its amount and date, and isn't chased while Safepay is trying", async () => {
    await enrolledWith();
    await approve();
    const second = await instalment(2);
    expect(await keysAt("2027-02-07T03:55:00Z")).toEqual([]);
    expect(await sent("2027-02-07T04:00:00Z")).toMatchObject([{
      key: `inst:${second}:charge:2027-02-10`, kind: "autopay_notice", sendAt: "2027-02-07T04:00:00.000Z", to: [{ role: "student" }],
      data: { studentName: "Ali Khan", courseName: "GCSE Maths", number: 2, amountMinor: 10000, currency: "PKR", chargeDate: "2027-02-10" },
    }]);
    expect(await keysAt("2027-02-11T04:05:00Z")).toEqual([]);
    expect(await keysAt("2027-02-13T04:05:00Z")).toEqual([]);
    expect(await keysAt("2027-02-17T04:05:00Z")).toEqual([`owner_overdue:${second}`]);
  });

  test("when Safepay moves the date, the student hears the new one too", async () => {
    await enrolledWith();
    await approve();
    const second = await instalment(2);
    await recordSent(db, { key: `inst:${second}:charge:2027-02-10`, channel: "email", status: "sent" }, at("2027-02-07T04:05:00Z"));
    expect(await keysAt("2027-02-07T04:10:00Z")).toEqual([]);
    await db.update(instalments).set({ dueDate: "2027-02-11" }).where(eq(instalments.id, second));
    expect(await keysAt("2027-02-08T04:05:00Z")).toEqual([`inst:${second}:charge:2027-02-11`]);
  });

  test("once automatic payments are stopped, the ordinary reminders come back, with the link", async () => {
    await enrolledWith();
    await approve();
    await stopAutopay(db, s.owner, enrollmentId, NOW);
    const second = await instalment(2);
    const line = { number: 2, amountMinor: 10000, currency: "PKR", dueDate: "2027-02-10", paymentUrl: payPage };
    expect(await sent("2027-02-07T04:05:00Z")).toMatchObject([{ key: `inst:${second}:pre3d`, kind: "instalment_reminder", data: line }]);
    expect(await sent("2027-02-11T04:05:00Z")).toMatchObject([{ key: `inst:${second}:post1d`, kind: "instalment_overdue", data: line }]);
    expect(await sent("2027-02-13T04:05:00Z")).toMatchObject([{ key: `inst:${second}:post3d`, kind: "instalment_overdue", data: line }]);
  });

  test("a student who paid the deposit is nudged to approve the rest, counting from that payment", async () => {
    await enrolledWith(DEPOSIT);
    expect((await sent("2027-01-11T04:05:00Z")).map((j) => j.data)).toMatchObject([{ step: "pay", amountMinor: 5001, paymentUrl: payPage }]);
    const paidAt = at("2027-01-12T10:00:00Z");
    fake.pay((await atSafepay(paidAt)).get("tracker")!);
    await checkPayments(db, enrollmentId, paidAt);
    expect(await sent("2027-01-13T04:05:00Z")).toMatchObject([{
      key: `finish:${enrollmentId}:enrolled:nudge1d`, kind: "finish_payment", data: { step: "approve", amountMinor: 8333, paymentUrl: payPage },
    }]);
    expect(await keysAt("2027-01-15T04:05:00Z")).toEqual([`finish:${enrollmentId}:enrolled:nudge3d`]);
    await approve(at("2027-01-14T10:00:00Z"));
    expect(await keysAt("2027-01-15T04:05:00Z")).toEqual([]);
  });

  test("a student who never agreed to automatic payments pays one at a time: nothing to finish after the first", async () => {
    await enrolledWith();
    await db.update(consents).set({ autopayAgreedAt: null });
    await recordInstalmentPayment(db, "safepay", { enrollmentId, number: 1 }, NOW);
    expect(await keysAt("2027-01-11T04:05:00Z")).toEqual([]);
    expect(await keysAt("2027-02-07T04:05:00Z")).toEqual([`inst:${await instalment(2)}:pre3d`]);
  });

  test("an academy without card payments keeps the reminders it has, without a link", async () => {
    s = await seedAcademy(db);
    ({ enrollmentId } = await confirmedEnrollment(db, s, NOW));
    expect(await keysAt("2027-01-10T11:05:00Z")).toEqual([]);
    const first = await instalment(1);
    expect(await sent("2027-01-11T09:05:00Z")).toMatchObject([{ key: `inst:${first}:post1d`, kind: "instalment_overdue", data: { number: 1, paymentUrl: null } }]);
    expect(await keysAt("2027-01-13T09:05:00Z")).toEqual([`inst:${first}:post3d`]);
    await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW);
    expect(await keysAt("2027-01-11T09:05:00Z")).toEqual([]);
    expect(await sent("2027-02-07T09:05:00Z")).toMatchObject([{ key: `inst:${await instalment(2)}:pre3d`, kind: "instalment_reminder", data: { paymentUrl: null } }]);
  });
});
