import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { autopays, courses, safepayPayments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { Actor } from "@/domain/permissions";
import { updateCourse } from "@/services/courses";
import { NotFoundError, ValidationError } from "@/services/errors";
import { recordInstalmentPayment } from "@/services/payments";
import { getPaymentView, startCheckout } from "@/services/safepay/checkout";
import { SafepayError } from "@/services/safepay/client";
import type { FakeSafepay } from "../../helpers/fake-safepay";
import { seedAcademy, type Seed } from "../../helpers/fixtures";
import { confirmedEnrollment } from "../../helpers/flows";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
const TOMORROW = new Date("2027-01-11T10:00:00Z");
/** Rs 300 with Rs 50 down: Rs 50.01, then 3 × Rs 83.33. */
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

const failure = (work: Promise<unknown>) =>
  work.then(() => "no error", (e: unknown) => (e instanceof ValidationError ? e.code : (e as Error).name));
const start = (now = NOW) => startCheckout(db, actor, enrollmentId, now).then(({ url }) => new URL(url));
const myAutopays = () => db.select().from(autopays).orderBy(autopays.createdAt);
const myPayments = () => db.select().from(safepayPayments).orderBy(safepayPayments.createdAt);
const depositPaid = (at = NOW) => recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, at);

describe("approving automatic payments", () => {
  test("three equal instalments: Safepay's approval page, for a plan of three monthly charges", async () => {
    await enrolledWith();
    const url = await start();
    const [autopay] = await myAutopays();
    expect(url.origin + url.pathname).toBe("https://sandbox.api.getsafepay.com/checkout/auth/login");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      plan_id: autopay.planId, reference: autopay.id, auth_token: expect.any(String), env: "sandbox",
      redirect_url: `https://app.test/me/pay/${enrollmentId}/done`, cancel_url: `https://app.test/me/pay/${enrollmentId}`,
    });
    expect(autopay).toMatchObject({
      academyId: s.academy.id, enrollmentId, firstNumber: 1, count: 3, amountMinor: 10000, trialDays: 0,
      status: "awaiting_approval", subscriptionId: null, openedAt: NOW,
    });
    expect([...fake.plans]).toEqual([[autopay.planId, expect.objectContaining({
      name: "GCSE Maths 3 payments", product: `icl-${autopay.id}`, amount: "10000", currency: "PKR",
      interval: "MONTH", interval_count: 1, number_of_billing_cycles: 3, trial_period_days: 0,
    })]]);
  });

  test("the rest after a deposit start on instalment 2's due date", async () => {
    await enrolledWith(DEPOSIT);
    await depositPaid();
    await start();
    expect([...fake.plans.values()]).toMatchObject([{ name: "GCSE Maths 3 payments", amount: "8333", number_of_billing_cycles: 3, trial_period_days: 31 }]);
    expect(await myAutopays()).toMatchObject([{ firstNumber: 2, count: 3, amountMinor: 8333, trialDays: 31 }]);
  });

  test("pressing again uses the same plan, even an hour later", async () => {
    await enrolledWith();
    const first = await start();
    const later = new Date(NOW.getTime() + 3_600_000);
    const second = await start(later);
    expect(second.searchParams.get("plan_id")).toBe(first.searchParams.get("plan_id"));
    expect(second.searchParams.get("auth_token")).not.toBe(first.searchParams.get("auth_token"));
    expect(await myAutopays()).toMatchObject([{ status: "awaiting_approval", openedAt: later }]);
    expect(fake.plans.size).toBe(1);
  });

  test("pressing twice at once leaves one plan, and both pages name it", async () => {
    await enrolledWith();
    const pages = await Promise.all([start(), start()]);
    const rows = await myAutopays();
    expect(rows).toHaveLength(1);
    expect(pages.map((p) => [p.searchParams.get("plan_id"), p.searchParams.get("reference")])).toEqual([
      [rows[0].planId, rows[0].id], [rows[0].planId, rows[0].id],
    ]);
    expect([...fake.plans].filter(([, plan]) => !plan.archived).map(([id]) => id)).toEqual([rows[0].planId]);
  });

  test("a day later the start date is a day closer, so the plan is made again and the old one closed", async () => {
    await enrolledWith(DEPOSIT);
    await depositPaid();
    await start();
    const url = await start(TOMORROW);
    const [old, current] = await myAutopays();
    expect(old).toMatchObject({ status: "ended", endReason: "abandoned", trialDays: 31, endedAt: TOMORROW });
    expect(current).toMatchObject({ status: "awaiting_approval", trialDays: 30, openedAt: TOMORROW });
    expect(url.searchParams.get("plan_id")).toBe(current.planId);
    expect([...fake.plans.values()].map((p) => [p.trial_period_days, p.archived])).toEqual([[31, true], [30, false]]);
  });

  test.each([
    ["is closed at Safepay", (id: string) => { fake.plans.get(id)!.archived = true; }], // in its dashboard, or by us when something went wrong half way
    ["Safepay doesn't know", (id: string) => { fake.plans.delete(id); }],
  ])("a plan that %s can't be approved any more, so there is a new one", async (_, lose) => {
    await enrolledWith();
    await start();
    const [first] = await myAutopays();
    lose(first.planId);
    const planId = (await start()).searchParams.get("plan_id")!;
    expect(planId).not.toBe(first.planId);
    expect(fake.plans.get(planId)).toMatchObject({ archived: false });
    expect(await myAutopays()).toMatchObject([{ status: "ended", endReason: "abandoned" }, { status: "awaiting_approval", planId }]);
  });

  test("in the sandbox, charges can come minutes apart and start at once", async () => {
    vi.stubEnv("SAFEPAY_TEST_INTERVAL_MINUTES", "3");
    await enrolledWith(DEPOSIT);
    await depositPaid();
    await start();
    expect([...fake.plans.values()]).toMatchObject([{ interval: "MINUTE_TEST_INTERVAL", interval_count: 3, trial_period_days: 0 }]);
    expect(await myAutopays()).toMatchObject([{ trialDays: 0 }]);
  });
});

describe("paying one instalment", () => {
  test("a deposit goes to Safepay's payment page, and pressing again uses the same payment", async () => {
    await enrolledWith(DEPOSIT);
    const url = await start();
    const [payment] = await myPayments();
    expect(url.origin + url.pathname).toBe("https://sandbox.api.getsafepay.com/embedded/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      environment: "sandbox", tbt: expect.any(String), tracker: payment.ref, source: "hosted",
      redirect_url: `https://app.test/me/pay/${enrollmentId}/done`, cancel_url: `https://app.test/me/pay/${enrollmentId}`,
    });
    expect(payment).toMatchObject({ academyId: s.academy.id, enrollmentId, autopayId: null, number: 1, amountMinor: 5001, status: "open", openedAt: NOW });
    const again = await start(TOMORROW);
    expect(again.searchParams.get("tracker")).toBe(payment.ref);
    expect(await myPayments()).toMatchObject([{ ref: payment.ref, openedAt: TOMORROW }]);
  });

  test("pressing twice at once leaves one open payment, and both pages name it", async () => {
    await enrolledWith(DEPOSIT);
    const pages = await Promise.all([start(), start()]);
    const rows = await myPayments();
    expect(rows).toHaveLength(1);
    expect(pages.map((p) => p.searchParams.get("tracker"))).toEqual([rows[0].ref, rows[0].ref]);
  });

  test("a payment left at the bank's confirmation step is opened again, never doubled", async () => {
    await enrolledWith(DEPOSIT);
    const ref = (await start()).searchParams.get("tracker")!;
    fake.setPayment(ref, { state: "TRACKER_ENROLLED" });
    expect((await start()).searchParams.get("tracker")).toBe(ref);
    fake.setPayment(ref, { state: "TRACKER_AUTHORIZED" }); // the bank has agreed, and Safepay is about to take the money
    expect(await failure(start())).toBe("payment_processing");
    expect(await myPayments()).toMatchObject([{ ref, status: "open" }]);
  });

  test("a payment Safepay has cancelled is replaced", async () => {
    await enrolledWith(DEPOSIT);
    const first = (await start()).searchParams.get("tracker")!;
    fake.setPayment(first, { state: "TRACKER_CANCELLED" });
    const second = (await start()).searchParams.get("tracker")!;
    expect(second).not.toBe(first);
    expect((await myPayments()).map((p) => [p.ref, p.status])).toEqual([[first, "abandoned"], [second, "open"]]);
  });

  test("nobody is sent to pay into somebody else's Safepay account", async () => {
    await enrolledWith(DEPOSIT);
    const money = { amount: 5001, currency: "PKR" };
    const theirs = { token: "track_theirs", client: "sec_somebody-else", state: "TRACKER_STARTED", purchase_totals: { quote_amount: money } };
    fake.intercept = async (method, path) => (method === "POST" && path === "/order/payments/v3/" ? Response.json({ data: { tracker: theirs } }) : undefined);
    expect(await failure(start())).toBe("SafepayError");
    expect(await myPayments()).toEqual([]);
  });

  test("a course paid in one go is one payment", async () => {
    await enrolledWith({ kind: "equal", count: 1 });
    await start();
    expect(await myPayments()).toMatchObject([{ number: 1, amountMinor: 30000 }]);
    expect(fake.plans.size).toBe(0);
  });
});

describe("when the student can't pay", () => {
  test("a course that filled up or closed stops the first payment only", async () => {
    await enrolledWith();
    await db.update(courses).set({ seatLimit: 1 }).where(eq(courses.id, s.course.id));
    const other = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt" });
    await recordInstalmentPayment(db, s.owner, { enrollmentId: other.enrollmentId, number: 1 }, NOW);
    expect(await failure(start())).toBe("course_full");
    await updateCourse(db, s.owner, s.course.id, { active: false });
    expect(await failure(start())).toBe("course_closed");
    expect(fake.plans.size).toBe(0);
    await depositPaid(); // the owner takes the first payment in cash all the same
    expect((await start()).pathname).toBe("/checkout/auth/login");
  });

  test("nobody else can pay for them, and there has to be something to pay", async () => {
    await enrolledWith({ kind: "equal", count: 1 });
    const bilal = await confirmedEnrollment(db, s, NOW, { studentName: "Bilal Butt" });
    for (const someoneElse of [bilal.actor, s.owner, s.admin]) {
      await expect(startCheckout(db, someoneElse, enrollmentId, NOW)).rejects.toBeInstanceOf(NotFoundError);
      await expect(getPaymentView(db, someoneElse, enrollmentId, NOW)).rejects.toBeInstanceOf(NotFoundError);
    }
    await expect(startCheckout(db, actor, "not-an-id", NOW)).rejects.toBeInstanceOf(NotFoundError);
    await depositPaid();
    expect(await failure(start())).toBe("nothing_to_pay");
  });

  test("an academy that hasn't connected Safepay takes no cards", async () => {
    s = await seedAcademy(db);
    ({ actor, enrollmentId } = await confirmedEnrollment(db, s, NOW));
    expect(await failure(start())).toBe("pay_offline");
  });

  test("with Safepay down, nothing is left half done", async () => {
    await enrolledWith();
    fake.fault = "unreachable";
    await expect(start()).rejects.toBeInstanceOf(SafepayError);
    expect(await myAutopays()).toEqual([]);
    fake.fault = "none";
    await start();
    expect(await myAutopays()).toHaveLength(1);
  });
});

describe("what the pay page shows", () => {
  test("the next step, and whether a page of Safepay's may still be open", async () => {
    await enrolledWith(DEPOSIT);
    const view = (now = NOW) => getPaymentView(db, actor, enrollmentId, now);
    expect(await view()).toEqual({
      enrollmentId, courseName: "GCSE Maths", academyName: "Bright Tutors", currency: "PKR", today: "2027-01-10", testMinutes: null,
      state: "confirmed", instalmentCount: 4, step: { kind: "pay", number: 1, amountMinor: 5001 }, confirming: false, autopayOn: false, attemptOpen: false,
    });
    await start();
    expect((await view()).attemptOpen).toBe(true);
    expect((await view(new Date("2027-01-11T10:00:01Z"))).attemptOpen).toBe(false);
    await depositPaid();
    await start();
    expect(await view()).toMatchObject({
      state: "enrolled", step: { kind: "approve", firstNumber: 2, count: 3, amountMinor: 8333, firstDueDate: "2027-02-10" }, attemptOpen: true,
    });
  });
});
