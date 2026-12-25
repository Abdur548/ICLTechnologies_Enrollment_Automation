import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as paymentPOST } from "@/app/api/payments/confirmed/route";
import { setDb, type Db } from "@/db/client";
import { autopays, enrollments, instalments, safepayPayments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { MessageKind } from "@/domain/messages";
import type { Actor } from "@/domain/permissions";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/errors";
import { readOutbox } from "@/services/outbox";
import { recordInstalmentPayment, waiveInstalment } from "@/services/payments";
import { getPaymentView, startCheckout } from "@/services/safepay/checkout";
import { SafepayError } from "@/services/safepay/client";
import { payByHand, stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import { NO_FUNDS, type FakeSafepay } from "../../helpers/fake-safepay";
import type { Seed } from "../../helpers/fixtures";
import { confirmedEnrollment } from "../../helpers/flows";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
const HOUR = 3_600_000;
const after = (from: Date, hours: number) => new Date(from.getTime() + hours * HOUR);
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
afterEach(() => setDb(null));

const check = (now = NOW) => checkPayments(db, enrollmentId, now);
const press = (now = NOW) => startCheckout(db, actor, enrollmentId, now).then(({ url }) => new URL(url));
const openPayment = async () => (await press()).searchParams.get("tracker")!;
const openApproval = async () => (await press()).searchParams.get("plan_id")!;
const byHand = (number: number, now = NOW, how: "paid" | "waived" = "paid", by = s.owner) => payByHand(db, by, { enrollmentId, number, how }, now);
/** Automatic payments on, with instalment 1 charged. */
async function running(): Promise<string> {
  const sub = fake.approve(await openApproval());
  await check();
  return sub;
}

const failure = (work: Promise<unknown>) =>
  work.then(() => "no error", (e: unknown) => (e instanceof ValidationError ? e.code : (e as Error).name));
const enrollment = async () => (await db.select().from(enrollments).where(eq(enrollments.id, enrollmentId)))[0];
const plan = () => db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(asc(instalments.number));
const statuses = async () => (await plan()).map((l) => l.status);
const myAutopays = () => db.select().from(autopays).orderBy(autopays.createdAt);
const autopay = async () => (await myAutopays()).at(-1)!;
const myPayments = () => db.select().from(safepayPayments).orderBy(safepayPayments.createdAt);
const messages = async (kind: MessageKind) => (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job).filter((j) => j.kind === kind);
const problems = async () => (await messages("owner_payment_problem")).map((m) => m.data);
const step = async (now = NOW) => (await getPaymentView(db, actor, enrollmentId, now)).step;

describe("charged twice", () => {
  test("approved in two tabs and charged in both: one goes on, the other is stopped and the owner is told to refund", async () => {
    await enrolledWith();
    const planId = await openApproval();
    const first = fake.approve(planId);
    fake.now = () => after(NOW, 0.01);
    const second = fake.approve(planId);
    expect(await check(after(NOW, 0.02))).toMatchObject({ pending: false, declined: false });
    expect(await myAutopays()).toMatchObject([{ status: "active", subscriptionId: first }]);
    expect(fake.subscription(first).status).toBe("ACTIVE");
    expect(fake.subscription(second).status).toBe("CANCELED");
    expect(await statuses()).toEqual(["paid", "due", "due"]);
    const payments = await myPayments();
    expect(payments.map((p) => [p.status, p.number])).toEqual([["applied", 1], ["extra", null]]);
    const told = await messages("owner_payment_problem");
    expect(told).toMatchObject([{
      key: `problem:paid_twice:${payments[1].ref}`, to: [{ role: "owner", email: "owner@bright.test" }],
      data: { problem: "paid_twice", studentName: "Ali Khan", courseName: "GCSE Maths", amountMinor: 10000, currency: "PKR", reference: payments[1].ref },
    }]);
    expect(told[0].data.text).toContain("Rs\u00a0100.00");
    expect(told[0].data.text).toContain("Ali Khan");
    await check(after(NOW, 1));
    expect(await problems()).toHaveLength(1);
  });

  test("a second approval that hasn't charged anything yet is stopped, and the owner hears of it", async () => {
    await enrolledWith(DEPOSIT);
    fake.pay(await openPayment());
    await check();
    const planId = await openApproval();
    const first = fake.approve(planId);
    fake.now = () => after(NOW, 0.01);
    const second = fake.approve(planId);
    await check(after(NOW, 0.02));
    expect([fake.subscription(first).status, fake.subscription(second).status]).toEqual(["TRIALING", "CANCELED"]);
    expect(await problems()).toMatchObject([{ problem: "duplicate_stopped", reference: second }]);
    expect(await myAutopays()).toMatchObject([{ status: "active", subscriptionId: first }]);
  });

  test("a deposit paid in an old tab after the owner took cash for it", async () => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    expect(await byHand(1)).toEqual({ alreadyPaid: false, enrolledNow: true });
    fake.pay(ref);
    await check();
    expect(await myPayments()).toMatchObject([{ ref, status: "extra", paidAt: NOW }]);
    expect(await problems()).toMatchObject([{ problem: "paid_twice", amountMinor: 5001, reference: ref }]);
    expect((await plan())[0]).toMatchObject({ status: "paid", externalRef: null, markedByUserId: s.owner.userId });
    expect(await messages("payment_received")).toEqual([]);
  });

  test("an approval that goes through after we gave it up is stopped, and its money is reported", async () => {
    await enrolledWith();
    const planId = await openApproval();
    await byHand(1);
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "abandoned" }]);
    fake.plans.get(planId)!.archived = false; // the student was already at their bank's page
    const sub = fake.approve(planId);
    await check();
    expect(fake.subscription(sub).status).toBe("CANCELED");
    expect(await statuses()).toEqual(["paid", "due", "due"]);
    expect(await myPayments()).toMatchObject([{ status: "extra", number: null }]);
    expect(await problems()).toMatchObject([{ problem: "paid_twice" }]);
  });
});

describe("a charge that fails", () => {
  // The sandbox goes on saying ACTIVE. Its documentation says PAST_DUE.
  test.each(["ACTIVE", "PAST_DUE"])("Safepay will try again (%s): the student hears once, and nobody pays by hand meanwhile", async (status) => {
    await enrolledWith();
    const sub = await running();
    const charge = fake.charge(sub, "RETRY", FEB);
    fake.setSubscription(sub, { status });
    await check(FEB);
    await check(after(FEB, 1));
    expect(await myAutopays()).toMatchObject([{ status: "failing", safepayStatus: status, lastFailure: NO_FUNDS }]);
    expect((await plan())[1]).toMatchObject({ status: "due", dueDate: "2027-02-10" }); // still late, however far Safepay's own period runs
    const told = await messages("autopay_failed");
    expect(told).toMatchObject([{
      key: `autopay:${(await autopay()).id}:failed:2`, to: [{ email: "ali.khan@example.com" }],
      data: { studentName: "Ali Khan", courseName: "GCSE Maths", number: 2, amountMinor: 10000, currency: "PKR", willRetry: 1, paymentUrl: null },
    }]);
    expect(await step(FEB)).toBeNull();
    fake.setCharge(charge, "COMPLETE");
    await check(after(FEB, 24));
    expect(await statuses()).toEqual(["paid", "paid", "due"]);
    expect(await myAutopays()).toMatchObject([{ status: "active", lastFailure: null, nextChargeOn: "2027-03-10" }]);
  });

  test("Safepay has given up, and won't cancel it: it is paused for good, and the student pays the rest themselves", async () => {
    await enrolledWith();
    const sub = await running();
    fake.charge(sub, "FAILED", FEB);
    fake.setSubscription(sub, { status: "UNPAID" });
    await check(FEB);
    expect(fake.subscription(sub)).toEqual({ status: "PAUSED", voided: true });
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "failed", lastFailure: NO_FUNDS, endedAt: FEB, nextChargeOn: null }]);
    expect(await step(FEB)).toEqual({ kind: "pay", number: 2, amountMinor: 10000 });
    expect(await messages("autopay_failed")).toMatchObject([{
      key: `autopay:${(await autopay()).id}:gave_up`,
      data: { number: 2, amountMinor: 10000, willRetry: 0, paymentUrl: `https://app.test/me/pay/${enrollmentId}` },
    }]);
  });

  test("the first one after a deposit, which Safepay goes on calling a trial: the student hears all the same", async () => {
    await enrolledWith(DEPOSIT);
    fake.pay(await openPayment());
    await check();
    const sub = fake.approve(await openApproval());
    await check();
    const charge = fake.charge(sub, "RETRY", FEB);
    await check(FEB);
    expect(fake.subscription(sub).status).toBe("TRIALING");
    expect(await myAutopays()).toMatchObject([{ status: "failing", lastFailure: NO_FUNDS }]);
    expect(await messages("autopay_failed")).toMatchObject([{ data: { number: 2, amountMinor: 8333, willRetry: 1, paymentUrl: null } }]);
    expect(await step(FEB)).toBeNull();
    fake.setCharge(charge, "COMPLETE");
    await check(after(FEB, 24));
    expect(await statuses()).toEqual(["paid", "paid", "due", "due"]);
    expect(await myAutopays()).toMatchObject([{ status: "active", lastFailure: null, nextChargeOn: "2027-03-10" }]);
  });

  test.each(["TRIALING", "ACTIVE", "PAST_DUE"])("Safepay has given up on a charge but still says %s: it is stopped for good all the same", async (status) => {
    await enrolledWith();
    const sub = await running();
    fake.charge(sub, "FAILED", FEB);
    fake.setSubscription(sub, { status });
    await check(FEB);
    expect(["CANCELED", "PAUSED"]).toContain(fake.subscription(sub).status);
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "failed", lastFailure: NO_FUNDS }]);
    expect(await step(FEB)).toEqual({ kind: "pay", number: 2, amountMinor: 10000 });
    expect(await messages("autopay_failed")).toMatchObject([{ data: { willRetry: 0, paymentUrl: `https://app.test/me/pay/${enrollmentId}` } }]);
  });

  test("paused in Safepay's dashboard: it could go on any time, so its instalments stay covered", async () => {
    await enrolledWith();
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    await check(FEB);
    expect(await myAutopays()).toMatchObject([{ status: "failing", safepayStatus: "PAUSED" }]);
    expect(await failure(byHand(2, FEB))).toBe("autopay_covers");
    expect(await messages("autopay_failed")).toEqual([]);
    fake.setSubscription(sub, { status: "ACTIVE" });
    await check(after(FEB, 1));
    expect((await autopay()).status).toBe("active");
  });

  test("resumed there after a payment's day: Safepay takes two at once, and the next date we name is the next one it has planned", async () => {
    await enrolledWith({ kind: "equal", count: 4 });
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    await check(FEB);
    const LATE = new Date("2027-02-20T10:00:00Z");
    fake.now = () => LATE;
    fake.resume(sub);
    fake.charge(sub); // the one the pause held back
    fake.charge(sub); // and one for the month that starts now
    await check(LATE);
    expect(await statuses()).toEqual(["paid", "paid", "paid", "due"]);
    expect(await myAutopays()).toMatchObject([{ status: "active", nextChargeOn: "2027-03-20" }]);
    expect((await plan()).at(-1)).toMatchObject({ dueDate: "2027-03-20" });
    fake.charge(sub, "COMPLETE", new Date("2027-03-20T10:00:00Z"));
    await check(new Date("2027-03-20T11:00:00Z")); // the last one: the fifth, which Safepay had planned too, never comes
    expect(await statuses()).toEqual(["paid", "paid", "paid", "paid"]);
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "completed" }]);
  });

  test("resumed there, and Safepay leaves the payment it had held back for later: no date that has passed is called the next one", async () => {
    await enrolledWith({ kind: "equal", count: 4 });
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    await check(FEB);
    const LATE = new Date("2027-02-20T10:00:00Z");
    fake.now = () => LATE;
    fake.setCharge(fake.resume(sub)!, "COMPLETE");
    await check(LATE);
    expect(await statuses()).toEqual(["paid", "paid", "due", "due"]);
    expect(await myAutopays()).toMatchObject([{ status: "active", nextChargeOn: "2027-03-20" }]);
  });
});

describe("the owner stops automatic payments", () => {
  test("Safepay cancels them, and the owner can take the rest by hand", async () => {
    await enrolledWith();
    const sub = await running();
    expect(await failure(byHand(2, FEB))).toBe("autopay_covers");
    expect(await failure(byHand(2, FEB, "waived"))).toBe("autopay_covers");
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: true });
    expect(fake.subscription(sub).status).toBe("CANCELED");
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "stopped", stopRequestedAt: FEB, endedAt: FEB }]);
    expect(await byHand(2, FEB)).toEqual({ alreadyPaid: false, enrolledNow: false });
    expect(await step(FEB)).toEqual({ kind: "pay", number: 3, amountMinor: 10000 });
  });

  test("only the academy's owner may", async () => {
    await enrolledWith();
    await running();
    await expect(stopAutopay(db, s.teacher, enrollmentId, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(stopAutopay(db, s.otherOwner, enrollmentId, NOW)).rejects.toBeInstanceOf(NotFoundError);
    await expect(byHand(2, NOW, "paid", s.teacher)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(byHand(2, NOW, "paid", s.otherOwner)).rejects.toBeInstanceOf(NotFoundError);
    expect((await autopay()).status).toBe("active");
  });

  test("with Safepay down it keeps trying, and the instalments stay covered until it is sure", async () => {
    await enrolledWith();
    const sub = await running();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.fault = "unreachable";
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: false });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ name: "SafepayError" }));
    log.mockRestore();
    expect((await autopay()).status).toBe("stopping");
    expect(await failure(byHand(2, FEB))).toBe("autopay_covers");
    fake.fault = "none";
    await check(after(FEB, 1));
    expect(fake.subscription(sub).status).toBe("CANCELED");
    expect((await autopay()).status).toBe("ended");
  });

  test("a charge made just before Safepay stops still counts", async () => {
    await enrolledWith();
    const sub = await running();
    fake.intercept = async (method, path) => {
      if (method !== "POST" || !path.endsWith("/cancel")) return;
      fake.intercept = null;
      fake.charge(sub, "COMPLETE", FEB);
    };
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: true });
    expect(await statuses()).toEqual(["paid", "paid", "due"]);
    expect((await plan())[1].paidAt).toEqual(FEB);
  });

  test("a charge that turns up after it stopped pays its own instalment, or is extra if that was paid by hand", async () => {
    await enrolledWith();
    const sub = await running();
    await stopAutopay(db, s.owner, enrollmentId, FEB);
    await byHand(2, FEB);
    fake.charge(sub, "COMPLETE", FEB); // for instalment 2, never for 3
    await check(after(FEB, 1));
    expect(await statuses()).toEqual(["paid", "paid", "due"]);
    expect((await myPayments()).map((p) => p.status)).toEqual(["applied", "extra"]);
    expect(await problems()).toMatchObject([{ problem: "paid_twice" }]);
  });

  test("Safepay refuses for a whole day: the owner is asked to cancel it there", async () => {
    await enrolledWith();
    const sub = await running();
    fake.intercept = async (method) => (method === "POST" || method === "PUT" ? new Response("{}", { status: 406 }) : undefined);
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: false });
    await expect(check(after(FEB, 23))).rejects.toBeInstanceOf(SafepayError);
    expect(await problems()).toEqual([]);
    await expect(check(after(FEB, 25))).rejects.toBeInstanceOf(SafepayError);
    expect(await problems()).toMatchObject([{ problem: "stop_unconfirmed", reference: sub }]);
    expect((await autopay()).status).toBe("stopping");
  });

  test("paused in Safepay before that: it can't be cancelled there, so the owner hears not to resume it", async () => {
    await enrolledWith();
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    await check(after(NOW, 1));
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: true });
    expect(fake.subscription(sub)).toEqual({ status: "PAUSED", voided: false }); // so it still holds the next charge back
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "stopped" }]);
    expect(await problems()).toMatchObject([{ problem: "only_paused", reference: sub, text: expect.stringContaining("Don't resume") }]);
    expect(await byHand(2, FEB)).toEqual({ alreadyPaid: false, enrolledNow: false });
  });

  test("paused, but Safepay doesn't answer: not stopped until it does", async () => {
    await enrolledWith();
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    fake.intercept = async (method) => (method === "GET" ? undefined : new Response("busy", { status: 503 }));
    expect(await stopAutopay(db, s.owner, enrollmentId, FEB)).toEqual({ stopped: false });
    fake.intercept = null;
    await check(after(FEB, 1));
    expect((await autopay()).status).toBe("ended");
  });

  test("resumed in Safepay after a stop: they are stopped again", async () => {
    await enrolledWith();
    const sub = await running();
    fake.setSubscription(sub, { status: "PAUSED" });
    await stopAutopay(db, s.owner, enrollmentId, after(NOW, 1));
    fake.setSubscription(sub, { status: "ACTIVE" });
    await check(after(NOW, 25));
    expect(fake.subscription(sub).status).toBe("CANCELED");
    expect((await autopay()).status).toBe("ended");
  });

  test("pressing it twice at once is fine", async () => {
    await enrolledWith();
    await running();
    expect(await Promise.all([stopAutopay(db, s.owner, enrollmentId, FEB), stopAutopay(db, s.owner, enrollmentId, FEB)])).toContainEqual({ stopped: true });
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "stopped" }]);
  });
});

describe("a refund the owner makes in Safepay's dashboard", () => {
  test.each([
    ["the charge itself reads as refunded", (ref: string) => fake.setCharge(ref, "REFUNDED")],
    ["the refund is listed beside it", (ref: string) => fake.refund(ref, after(NOW, 24))],
  ])("isn't a payment, and later charges stay where they belong: %s", async (_, refund) => {
    await enrolledWith();
    const sub = await running();
    refund((await myPayments())[0].ref);
    await check(after(NOW, 25));
    expect(await statuses()).toEqual(["paid", "due", "due"]);
    fake.charge(sub, "COMPLETE", FEB);
    await check(FEB);
    expect((await plan()).map((l) => [l.status, l.paidAt])).toEqual([["paid", NOW], ["paid", FEB], ["due", null]]);
    expect(await problems()).toEqual([]);
  });
});

test("when nothing is left to pay, automatic payments stop by themselves", async () => {
  await enrolledWith();
  const sub = await running();
  await db.update(instalments).set({ status: "waived" }).where(eq(instalments.enrollmentId, enrollmentId));
  await check(FEB);
  expect(fake.subscription(sub).status).toBe("CANCELED");
  expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "completed" }]);
  expect(await problems()).toEqual([]);
});

describe("paid by hand while the student is on Safepay's page", () => {
  test("their approval is closed first", async () => {
    await enrolledWith();
    const planId = await openApproval();
    expect(await failure(recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, NOW))).toBe("checkout_open");
    expect(await failure(waiveInstalment(db, s.owner, enrollmentId, 1, NOW))).toBe("checkout_open");
    expect(await byHand(1)).toEqual({ alreadyPaid: false, enrolledNow: true });
    expect(fake.plans.get(planId)!.archived).toBe(true);
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "abandoned" }]);
    expect(await step()).toMatchObject({ kind: "approve", firstNumber: 2, count: 2 });
  });

  test("so is one whose first charge was declined", async () => {
    await enrolledWith();
    const declined = fake.approve(await openApproval(), "FAILED");
    await byHand(1);
    expect(fake.subscription(declined).status).toBe("CANCELED");
  });

  test("if Safepay already has the money, that is what counts", async () => {
    await enrolledWith();
    fake.approve(await openApproval());
    expect(await byHand(1)).toEqual({ alreadyPaid: true, enrolledNow: false });
    expect((await plan())[0].externalRef).toMatch(/^txn_/);
    expect(await myAutopays()).toMatchObject([{ status: "active" }]);
  });

  test("while the student's own payment is on its way, the owner waits", async () => {
    await enrolledWith();
    const sub = fake.approve(await openApproval(), "QUEUED");
    expect(await failure(byHand(1))).toBe("checkout_open");
    expect(fake.subscription(sub).status).toBe("INCOMPLETE");
    expect(await statuses()).toEqual(["due", "due", "due"]);
  });

  test("the student approves in the very moment we close it: the owner is asked to try again, and then it counts", async () => {
    await enrolledWith();
    const planId = await openApproval();
    fake.intercept = async (method) => {
      if (method !== "DELETE") return;
      fake.intercept = null;
      fake.approve(planId);
    };
    expect(await failure(byHand(1))).toBe("checkout_open");
    expect(await byHand(1)).toEqual({ alreadyPaid: true, enrolledNow: false });
    expect((await enrollment()).state).toBe("enrolled");
  });

  test.each(["QUEUED", "COMPLETE"] as const)("approved in that moment, with the first charge %s but the approval not running yet: the owner waits", async (charge) => {
    await enrolledWith();
    const planId = await openApproval();
    let sub = "";
    fake.intercept = async (method) => {
      if (method !== "DELETE") return;
      fake.intercept = null;
      sub = fake.approve(planId, charge);
      fake.setSubscription(sub, { status: "INCOMPLETE" });
    };
    expect(await failure(byHand(1))).toBe("checkout_open");
    expect(fake.subscription(sub).status).toBe("INCOMPLETE");
    expect((await statuses())[0]).toBe("due");
  });

  describe("the owner marks it paid while Safepay is still opening the student's page: they aren't sent there", () => {
    const paidMeanwhile = () => {
      fake.intercept = async (method) => {
        if (method !== "POST") return;
        fake.intercept = null;
        await byHand(1);
      };
    };
    test("to approve", async () => {
      await enrolledWith();
      paidMeanwhile();
      expect(await failure(press())).toBe("payment_changed");
      expect(await myAutopays()).toEqual([]);
      expect([...fake.plans.values()].map((p) => p.archived)).toEqual([true]);
    });
    test("to pay", async () => {
      await enrolledWith(DEPOSIT);
      paidMeanwhile();
      expect(await failure(press())).toBe("payment_changed");
      expect(await myPayments()).toEqual([]);
    });
  });

  test("a payment service that isn't Safepay is refused with 409", async () => {
    await enrolledWith();
    await openApproval();
    vi.stubEnv("PAYMENTS_API_KEY", "payments-test-key");
    setDb(db);
    const res = await paymentPOST(new Request("http://localhost/api/payments/confirmed", {
      method: "POST", headers: { "x-icl-key": "payments-test-key", "content-type": "application/json" },
      body: JSON.stringify({ enrollmentId, instalmentNumber: 1, externalRef: "pi_1" }),
    }));
    expect([res.status, await res.json()]).toEqual([409, { error: "checkout_open" }]);
  });
});

describe("what the owner has to look into", () => {
  test("a payment that doesn't match what we asked for", async () => {
    await enrolledWith(DEPOSIT);
    const ref = await openPayment();
    fake.setPayment(ref, { state: "TRACKER_ENDED", amount: 100 });
    await check();
    expect(await problems()).toMatchObject([{ problem: "wrong_amount", amountMinor: 100, currency: "PKR", reference: ref }]);
  });

  test("keys Safepay no longer accepts: said once a day, however many students are checked or turned away", async () => {
    await enrolledWith();
    await openApproval();
    fake.fault = 401;
    await expect(check(after(NOW, 1))).rejects.toBeInstanceOf(SafepayError);
    await expect(check(after(NOW, 2))).rejects.toBeInstanceOf(SafepayError);
    const other = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt" });
    await expect(startCheckout(db, other.actor, other.enrollmentId, after(NOW, 3))).rejects.toBeInstanceOf(SafepayError);
    expect(await problems()).toMatchObject([{ problem: "keys_rejected", reference: `${s.academy.id}:2027-01-10`, studentName: null }]);
    await expect(check(after(NOW, 24))).rejects.toBeInstanceOf(SafepayError);
    expect(await problems()).toHaveLength(2);
  });
});
