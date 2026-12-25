import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { autopays, courses, enrollments, instalments, outbox, safepayAccounts, safepayPayments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { MessageKind } from "@/domain/messages";
import type { Actor } from "@/domain/permissions";
import { ValidationError } from "@/services/errors";
import { readOutbox } from "@/services/outbox";
import { recordInstalmentPayment } from "@/services/payments";
import { getPaymentView, startCheckout } from "@/services/safepay/checkout";
import { SafepayError } from "@/services/safepay/client";
import { checkDuePayments, checkPayments } from "@/services/safepay/sync";
import type { ChargeStatus, FakeSafepay } from "../../helpers/fake-safepay";
import { seedAcademy, type Seed } from "../../helpers/fixtures";
import { confirmedEnrollment } from "../../helpers/flows";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
const MAR = new Date("2027-03-10T10:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const HOUR = 3_600_000;
/** Rs 300 with Rs 50 down: Rs 50.01, then 3 × Rs 83.33. Without it: 3 × Rs 100. */
const DEPOSIT: PaymentPlan = { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 };

let db: Db;
let s: Seed;
let fake: FakeSafepay;
let actor: Actor;
let enrollmentId: string;

async function enrolledWith(paymentPlan?: PaymentPlan) {
  ({ s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW, { paymentPlan }));
}

beforeEach(async () => {
  vi.stubEnv("APP_URL", "https://app.test");
  db = await createTestDb();
});

const check = (now = NOW, include?: string) => checkPayments(db, enrollmentId, now, { include });
const press = (now = NOW) => startCheckout(db, actor, enrollmentId, now).then(({ url }) => new URL(url));
/** The student presses Pay and lands on Safepay's payment page. */
const openPayment = async (now = NOW) => (await press(now)).searchParams.get("tracker")!;
/** The student presses Pay and approves automatic payments on Safepay's page. */
const approve = async (firstCharge: ChargeStatus | null = "COMPLETE", now = NOW) => fake.approve((await press(now)).searchParams.get("plan_id")!, firstCharge);

const failure = (work: Promise<unknown>) =>
  work.then(() => "no error", (e: unknown) => (e instanceof ValidationError ? e.code : (e as Error).name));
const enrollment = async () => (await db.select().from(enrollments).where(eq(enrollments.id, enrollmentId)))[0];
const plan = () => db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(asc(instalments.number));
const myAutopays = () => db.select().from(autopays).orderBy(autopays.createdAt);
const myPayments = () => db.select().from(safepayPayments).orderBy(safepayPayments.paidAt, safepayPayments.createdAt);
const messages = async (kind: MessageKind) => (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job).filter((j) => j.kind === kind);

describe("automatic payments", () => {
  test("approved and charged: the student is enrolled", async () => {
    await enrolledWith();
    const sub = await approve();
    expect(await check()).toEqual({ pending: false, declined: false, processing: false, unstarted: [] });
    expect((await enrollment()).state).toBe("enrolled");
    const [autopay] = await myAutopays();
    expect(autopay).toMatchObject({ status: "active", subscriptionId: sub, safepayStatus: "ACTIVE", nextChargeOn: "2027-02-10", endReason: null, endedAt: null });
    const lines = await plan();
    expect(lines.map((l) => [l.status, l.dueDate])).toEqual([["paid", "2027-01-10"], ["due", "2027-02-10"], ["due", "2027-03-10"]]);
    expect(lines[0]).toMatchObject({ paidAt: NOW, markedByUserId: null, externalRef: expect.stringMatching(/^txn_/) });
    expect(await myPayments()).toMatchObject([
      { ref: lines[0].externalRef, academyId: s.academy.id, autopayId: autopay.id, number: 1, amountMinor: 10000, status: "applied", paidAt: NOW },
    ]);
    expect(fake.plans.get(autopay.planId)!.archived).toBe(true); // an old tab can't approve it again
    expect(await messages("payment_received")).toMatchObject([{
      key: `pay:${lines[0].externalRef}`, to: [{ email: "ali.khan@example.com" }], channels: ["email"],
      data: { studentName: "Ali Khan", courseName: "GCSE Maths", number: 1, instalmentCount: 3, amountMinor: 10000, currency: "PKR", paidOn: "2027-01-10" },
    }]);
    expect(await messages("welcome")).toHaveLength(1);
  });

  test("not approved yet: nothing is paid, and we keep waiting", async () => {
    await enrolledWith();
    await press();
    expect(await check()).toMatchObject({ pending: true, declined: false, processing: false });
    expect((await enrollment()).state).toBe("confirmed");
    expect((await plan())[0].status).toBe("due");
  });

  test("checking twice, or twice at once, records each payment once", async () => {
    await enrolledWith();
    await approve();
    await Promise.all([check(), check()]);
    await check();
    expect(await myPayments()).toHaveLength(1);
    expect(await messages("payment_received")).toHaveLength(1);
    expect(await messages("welcome")).toHaveLength(1);
  });

  test("each later charge pays the next instalment, and the last one ends it", async () => {
    await enrolledWith();
    const sub = await approve();
    await check();
    fake.charge(sub, "COMPLETE", FEB);
    await check(FEB);
    expect((await plan()).map((l) => [l.status, l.paidAt])).toEqual([["paid", NOW], ["paid", FEB], ["due", null]]);
    expect(await myAutopays()).toMatchObject([{ status: "active", nextChargeOn: "2027-03-10" }]);
    fake.charge(sub, "COMPLETE", MAR);
    await check(MAR);
    expect((await plan()).every((l) => l.status === "paid")).toBe(true);
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "completed", safepayStatus: "ENDED", endedAt: MAR, nextChargeOn: null }]);
    expect((await messages("payment_received")).map((m) => [m.data.number, m.data.paidOn])).toEqual([[1, "2027-01-10"], [2, "2027-02-10"], [3, "2027-03-10"]]);
  });

  test("charges found late keep the day Safepay made them", async () => {
    await enrolledWith();
    const sub = await approve();
    fake.charge(sub, "COMPLETE", FEB);
    fake.charge(sub, "COMPLETE", MAR);
    await check(new Date("2027-03-20T10:00:00Z"));
    expect((await plan()).map((l) => [l.status, l.paidAt])).toEqual([["paid", NOW], ["paid", FEB], ["paid", MAR]]);
  });

  test("the rest after a deposit: on once approved, with instalment 2 next", async () => {
    await enrolledWith(DEPOSIT);
    fake.pay(await openPayment());
    await check();
    await approve();
    expect(await check()).toMatchObject({ pending: false, declined: false });
    expect(await myAutopays()).toMatchObject([{ status: "active", safepayStatus: "TRIALING", nextChargeOn: "2027-02-10" }]);
    expect((await plan()).map((l) => l.status)).toEqual(["paid", "due", "due", "due"]);
    expect(await getPaymentView(db, actor, enrollmentId, NOW)).toMatchObject({ step: null, autopayOn: true });
  });

  test("due dates follow the day Safepay will really charge", async () => {
    await enrolledWith();
    const sub = await approve();
    fake.setSubscription(sub, { nextChargeAt: new Date("2027-02-11T09:59:59Z") });
    await check();
    expect(await myAutopays()).toMatchObject([{ nextChargeOn: "2027-02-11" }]);
    expect((await plan()).map((l) => l.dueDate)).toEqual(["2027-01-10", "2027-02-11", "2027-03-11"]);
  });

  test("while Safepay is taking a charge the dates stay as they are, and every run asks again", async () => {
    await enrolledWith();
    const sub = await approve();
    await check();
    const charge = fake.charge(sub, "QUEUED", FEB);
    fake.setSubscription(sub, { nextChargeAt: MAR }); // Safepay may have moved on to the next month already
    await check(FEB);
    expect((await plan()).map((l) => [l.status, l.dueDate])).toEqual([["paid", "2027-01-10"], ["due", "2027-02-10"], ["due", "2027-03-10"]]);
    expect(await myAutopays()).toMatchObject([{ status: "active", nextChargeOn: null }]);
    expect(await checkDuePayments(db, FEB)).toEqual({ checked: 1, failed: 0 });
    fake.setCharge(charge, "COMPLETE");
    await check(FEB);
    expect((await plan()).map((l) => [l.status, l.dueDate])).toEqual([["paid", "2027-01-10"], ["paid", "2027-02-10"], ["due", "2027-03-10"]]);
    expect(await myAutopays()).toMatchObject([{ status: "active", nextChargeOn: "2027-03-10" }]);
  });

  test("a charge that went through counts even while the approval still reads as unfinished", async () => {
    await enrolledWith();
    const sub = await approve();
    fake.setSubscription(sub, { status: "INCOMPLETE" });
    await check();
    expect((await enrollment()).state).toBe("enrolled");
    expect(await myAutopays()).toMatchObject([{ status: "active", subscriptionId: sub }]);
  });

  test("a check that finishes late records payments but doesn't undo what a newer one found", async () => {
    await enrolledWith();
    const sub = await approve();
    await check(MAR);
    fake.charge(sub, "COMPLETE", FEB);
    fake.setSubscription(sub, { status: "CANCELED" });
    await check(FEB);
    expect((await plan()).map((l) => l.status)).toEqual(["paid", "paid", "due"]);
    expect(await myAutopays()).toMatchObject([{ status: "active", safepayStatus: "ACTIVE" }]);
    expect((await enrollment()).safepayCheckedAt).toEqual(MAR);
  });
});

describe("the first charge", () => {
  test("still on its way: nothing new can be started, and it counts once it completes", async () => {
    await enrolledWith();
    const sub = await approve(null);
    const charge = fake.charge(sub, "QUEUED");
    expect(await check()).toMatchObject({ pending: true, declined: false, processing: true });
    expect(await failure(press())).toBe("payment_processing");
    expect(fake.subscription(sub).status).toBe("INCOMPLETE");
    fake.setCharge(charge, "COMPLETE");
    expect(await check()).toMatchObject({ pending: false, declined: false, processing: false });
    expect((await enrollment()).state).toBe("enrolled");
  });

  test("still on its way although the approval already reads as running: the student waits, and isn't told there is nothing to pay", async () => {
    await enrolledWith();
    const sub = await approve("QUEUED");
    fake.setSubscription(sub, { status: "ACTIVE", nextChargeAt: FEB });
    expect(await check()).toMatchObject({ pending: true, declined: false, processing: true });
    expect(await failure(press())).toBe("payment_processing");
    expect(await getPaymentView(db, actor, enrollmentId, NOW)).toMatchObject({ confirming: true, step: null });
  });

  test("while it is on its way the pages say so instead of asking again; once it is declined the student can pay", async () => {
    await enrolledWith();
    const sub = await approve(null);
    const view = async () => {
      await check();
      const { confirming, step } = await getPaymentView(db, actor, enrollmentId, NOW);
      return { confirming, step: step?.kind ?? null };
    };
    expect(await view()).toEqual({ confirming: false, step: "approve" }); // Safepay hasn't tried the card yet
    const charge = fake.charge(sub, "QUEUED");
    expect(await view()).toEqual({ confirming: true, step: null });
    fake.setCharge(charge, "RETRY");
    expect(await view()).toEqual({ confirming: false, step: "approve" });
  });

  test("an older answer that arrives late doesn't say it is on its way again", async () => {
    await enrolledWith();
    const sub = await approve(null);
    const charge = fake.charge(sub, "RETRY");
    const before = { token: charge, status: "QUEUED", charge_at: NOW.toISOString(), amount: "10000", currency: "PKR", subscription_id: sub, failures: [] };
    fake.intercept = async (_, path) => {
      if (!path.includes("transactions")) return;
      fake.intercept = null;
      await check(later(1000));
      return Response.json({ data: { transactions: [before], count: 1 } });
    };
    expect(await check()).toMatchObject({ processing: true });
    expect(await getPaymentView(db, actor, enrollmentId, NOW)).toMatchObject({ confirming: false, step: { kind: "approve" } });
  });

  test("still not settled after a day: it no longer holds anybody up", async () => {
    await enrolledWith();
    const sub = await approve("QUEUED");
    expect(await failure(press(later(23 * HOUR)))).toBe("payment_processing");
    expect(await failure(press(later(25 * HOUR)))).toBe("no error");
    expect(fake.subscription(sub).status).toBe("CANCELED");
  });

  test("declined and left at that: two hours later it is closed, so the card isn't charged the next day", async () => {
    await enrolledWith();
    const declined = await approve("RETRY");
    await checkDuePayments(db, later(HOUR));
    expect(fake.subscription(declined).status).toBe("INCOMPLETE"); // their page may still be open, to try another card
    await checkDuePayments(db, later(2.1 * HOUR));
    expect(fake.subscription(declined).status).toBe("CANCELED");
    expect(await check(later(3 * HOUR))).toMatchObject({ declined: true, processing: false });
    const sub = fake.approve((await press(later(3 * HOUR))).searchParams.get("plan_id")!);
    await check(later(3 * HOUR));
    expect(await myAutopays()).toMatchObject([{ status: "active", subscriptionId: sub }]);
  });

  test("declined: trying again closes that approval and uses the same plan", async () => {
    await enrolledWith();
    const declined = await approve("FAILED");
    expect(await check()).toMatchObject({ pending: true, declined: true, processing: false });
    const again = await press();
    expect(fake.subscription(declined).status).toBe("CANCELED");
    const [autopay, ...others] = await myAutopays();
    expect(others).toEqual([]);
    expect(again.searchParams.get("plan_id")).toBe(autopay.planId);
    const sub = fake.approve(autopay.planId);
    expect(await check()).toMatchObject({ pending: false, declined: false });
    expect(await myAutopays()).toMatchObject([{ status: "active", subscriptionId: sub }]);
  });

  test("a retry Safepay has planned for tomorrow doesn't hold the student up today", async () => {
    await enrolledWith();
    const sub = await approve("RETRY");
    fake.charge(sub, "READY", later(24 * HOUR));
    expect(await check()).toMatchObject({ declined: true, processing: false, unstarted: [sub] });
  });
});

describe("one payment", () => {
  test("a deposit enrolls the student, and the next step is to approve the rest", async () => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    expect(await check()).toMatchObject({ pending: true, declined: false, processing: false });
    fake.pay(ref);
    expect(await check()).toEqual({ pending: false, declined: false, processing: false, unstarted: [] });
    expect((await enrollment()).state).toBe("enrolled");
    expect((await plan())[0]).toMatchObject({ status: "paid", externalRef: ref, paidAt: NOW, markedByUserId: null });
    expect(await myPayments()).toMatchObject([{ ref, autopayId: null, number: 1, status: "applied", paidAt: NOW }]);
    expect(await messages("payment_received")).toMatchObject([{ key: `pay:${ref}`, data: { number: 1, instalmentCount: 4, amountMinor: 5001 } }]);
    expect(await getPaymentView(db, actor, enrollmentId, NOW)).toMatchObject({ step: { kind: "approve", firstNumber: 2, count: 3 }, autopayOn: false });
  });

  test.each([
    ["for another amount", { amount: 100 }],
    ["in another currency", { currency: "USD" }],
  ])("a payment %s enrolls nobody", async (_, wrong) => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    fake.setPayment(ref, { state: "TRACKER_ENDED", ...wrong });
    expect(await check()).toMatchObject({ pending: false });
    expect((await enrollment()).state).toBe("confirmed");
    expect((await plan())[0].status).toBe("due");
    expect(await myPayments()).toMatchObject([{ ref, status: "mismatch", paidAt: NOW }]);
    expect(await messages("payment_received")).toEqual([]);
  });

  test("cancelled at Safepay, or left for a day, it is given up", async () => {
    await enrolledWith(DEPOSIT);
    fake.setPayment(await openPayment(), { state: "TRACKER_CANCELLED" });
    expect(await check()).toMatchObject({ pending: false, declined: true });
    const left = await openPayment();
    expect(await check(later(24 * HOUR))).toMatchObject({ pending: true, declined: false });
    expect(await check(later(24 * HOUR + 1000))).toMatchObject({ pending: false, declined: true });
    expect(await check(later(25 * HOUR))).toMatchObject({ pending: false, declined: false });
    expect((await myPayments()).map((p) => p.status)).toEqual(["abandoned", "abandoned"]);
    // Should it be paid after all, it still counts once Safepay tells us to look.
    fake.pay(left);
    await check(later(26 * HOUR), left);
    expect((await enrollment()).state).toBe("enrolled");
    expect((await plan())[0]).toMatchObject({ status: "paid", externalRef: left });
  });

  test("one Safepay doesn't know any more is given up after a day, so that they can pay again", async () => {
    await enrolledWith(DEPOSIT);
    const lost = await openPayment();
    fake.intercept = async (_, path) => (path.includes(lost) ? Response.json({ error: "not found" }, { status: 404 }) : undefined);
    expect(await failure(check(later(23 * HOUR)))).toBe("SafepayError"); // it may turn up again
    const next = await openPayment(later(25 * HOUR));
    expect(next).not.toBe(lost);
    expect((await myPayments()).map((p) => p.status).sort()).toEqual(["abandoned", "open"]);
  });

  test("paid just as the course filled up: they still get their place", async () => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    await db.update(courses).set({ seatLimit: 1 }).where(eq(courses.id, s.course.id));
    const other = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: other.enrollmentId, number: 1 }, NOW);
    fake.pay(ref);
    await check();
    expect((await enrollment()).state).toBe("enrolled");
  });
});

describe("paid, then the tab was closed", () => {
  test("pressing Pay again records the deposit instead of opening another payment", async () => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    fake.pay(ref);
    expect((await press()).href).toBe(`https://app.test/me/pay/${enrollmentId}/done`);
    expect(await myPayments()).toMatchObject([{ ref, status: "applied" }]);
    expect(fake.plans.size).toBe(0);
  });

  test("pressing it again after approving automatic payments opens nothing new either", async () => {
    await enrolledWith();
    await approve();
    expect((await press()).href).toBe(`https://app.test/me/pay/${enrollmentId}/done`);
    expect(await myAutopays()).toMatchObject([{ status: "active" }]);
    expect(fake.plans.size).toBe(1);
    expect(await failure(press())).toBe("nothing_to_pay");
  });
});

describe("asking Safepay", () => {
  test("with Safepay down, nothing changes but the time we last tried", async () => {
    await enrolledWith();
    await approve();
    const everything = async () => [await plan(), await myAutopays(), await myPayments(), await db.select().from(outbox), { ...(await enrollment()), safepayCheckedAt: null }];
    const before = await everything();
    fake.fault = "unreachable";
    await expect(check(later(HOUR))).rejects.toBeInstanceOf(SafepayError);
    expect(await everything()).toEqual(before);
    expect((await enrollment()).safepayCheckedAt).toEqual(later(HOUR));
    fake.fault = "none";
    await check(later(2 * HOUR));
    expect((await enrollment()).state).toBe("enrolled");
  });

  test("an academy without Safepay has nothing to ask", async () => {
    s = await seedAcademy(db);
    ({ enrollmentId } = await confirmedEnrollment(db, s, NOW));
    expect(await check()).toEqual({ pending: false, declined: false, processing: false, unstarted: [] });
    expect((await enrollment()).safepayCheckedAt).toBeNull();
  });

  test("what was opened with an earlier Safepay account is left alone", async () => {
    await enrolledWith();
    await approve();
    await db.update(safepayAccounts).set({ connectedAt: later(HOUR) });
    const asked = fake.requests.length;
    expect(await check(later(2 * HOUR))).toMatchObject({ pending: false, declined: false });
    expect(fake.requests).toHaveLength(asked);
  });
});
