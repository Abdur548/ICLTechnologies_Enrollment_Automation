import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isUniqueViolation } from "@/db/errors";
import { autopays, safepayPayments } from "@/db/schema";
import { nextPaymentStep, phaseOf, trialDaysUntil, type PaymentStep } from "@/domain/autopay";
import { firstPaymentMade, type EnrollmentState } from "@/domain/lifecycle";
import { todayIn } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { seatsTaken } from "../enrollment";
import { NotFoundError, ValidationError } from "../errors";
import { appUrl } from "../tokens";
import { openedWith, safepayAccountOf, type SafepayAccount } from "./accounts";
import type { SafepayApi } from "./client";
import { testIntervalMinutes } from "./config";
import { loadPayments, type EnrollmentPayments } from "./load";
import { checkPayments } from "./sync";

type Autopay = typeof autopays.$inferSelect;
type Step<K extends PaymentStep["kind"]> = Extract<PaymentStep, { kind: K }>;

const DAY_MS = 86_400_000;

export type PaymentView = {
  enrollmentId: string;
  courseName: string;
  academyName: string;
  currency: string;
  /** The date where the academy is. */
  today: string;
  /** Test payments only: automatic charges come this many minutes apart, starting at once. */
  testMinutes: number | null;
  state: EnrollmentState;
  instalmentCount: number;
  step: PaymentStep | null;
  /** Automatic payments are on, and nothing is wrong with them. */
  autopayOn: boolean;
  /** The student was sent to Safepay in the last day and hasn't finished, as far as we know. */
  attemptOpen: boolean;
};

/** A student's own enrollment. To anyone else it doesn't exist. */
async function loadOwn(db: Db, actor: Actor, enrollmentId: string): Promise<EnrollmentPayments> {
  const p = await loadPayments(db, enrollmentId);
  if (actor.role !== "student" || p.enrollment.studentId !== actor.studentId) throw new NotFoundError();
  return p;
}

export async function getPaymentView(db: Db, actor: Actor, enrollmentId: string, now: Date = new Date()): Promise<PaymentView> {
  const p = await loadOwn(db, actor, enrollmentId);
  const recent = (openedAt: Date) => now.getTime() - openedAt.getTime() <= DAY_MS;
  return {
    enrollmentId,
    courseName: p.course.name,
    academyName: p.academy.name,
    currency: p.academy.currency,
    today: todayIn(p.academy.timeZone, now),
    testMinutes: testIntervalMinutes(),
    state: p.enrollment.state,
    instalmentCount: p.plan.length,
    step: nextPaymentStep(p.plan, p.agreed, p.autopays),
    autopayOn: p.autopays.some((x) => x.status === "active"),
    attemptOpen: p.payments.some((x) => x.status === "open" && recent(x.openedAt))
      || p.autopays.some((x) => x.status === "awaiting_approval" && recent(x.openedAt)),
  };
}

/**
 * The address of the Safepay page where this student makes their next payment, or approves
 * automatic ones. If something they did earlier turns out to have gone through, it is our own page
 * that says so.
 */
export async function startCheckout(db: Db, actor: Actor, enrollmentId: string, now: Date = new Date()): Promise<{ url: string }> {
  const before = await loadOwn(db, actor, enrollmentId);
  const account = await safepayAccountOf(db, before.academy.id);
  if (!account) throw new ValidationError("pay_offline", "This academy doesn't take card payments here yet.");
  const check = await checkPayments(db, enrollmentId, now);
  if (check.processing) throw new ValidationError("payment_processing", "Safepay is still working on your last payment. Try again in a minute.");
  // Left alone, Safepay would try a declined first charge again tomorrow.
  for (const id of check.unstarted) await account.api.stopSubscription(id);

  const p = await loadOwn(db, actor, enrollmentId);
  const paidLines = (of: EnrollmentPayments) => of.plan.filter((line) => line.status === "paid").length;
  if (paidLines(p) > paidLines(before)) return { url: returnTo(enrollmentId).returnUrl };
  const step = nextPaymentStep(p.plan, p.agreed, p.autopays);
  if (!step) throw new ValidationError("nothing_to_pay", "There's nothing to pay right now.");
  if (!firstPaymentMade(p.enrollment.state)) {
    if (!p.course.active) throw new ValidationError("course_closed", "This course isn't open any more.");
    if (p.course.seatLimit !== null && (await seatsTaken(db, p.course.id)) >= p.course.seatLimit) {
      throw new ValidationError("course_full", "This course is full now.");
    }
  }
  return { url: step.kind === "pay" ? await openPayment(db, account, p, step, now) : await openApproval(db, account, p, step, now) };
}

/** Safepay adds its own query to these, so they have none. */
const returnTo = (enrollmentId: string) => ({ returnUrl: appUrl(`/me/pay/${enrollmentId}/done`), cancelUrl: appUrl(`/me/pay/${enrollmentId}`) });

/** Safepay's payment page for one instalment. One payment stays open for it, however often they press Pay. */
async function openPayment(db: Db, account: SafepayAccount, p: EnrollmentPayments, step: Step<"pay">, now: Date): Promise<string> {
  const { api } = account;
  const enrollmentId = p.enrollment.id;
  const isOpen = and(eq(safepayPayments.enrollmentId, enrollmentId), eq(safepayPayments.number, step.number), eq(safepayPayments.status, "open"));
  const open = p.payments.find((x) => x.number === step.number && x.status === "open"); // and the check found it still unpaid
  const usable = open && open.amountMinor === step.amountMinor && openedWith(account, open);

  let ref: string;
  if (usable) {
    ref = open.ref;
    await db.update(safepayPayments).set({ openedAt: now }).where(eq(safepayPayments.ref, ref));
  } else {
    if (open) await db.update(safepayPayments).set({ status: "abandoned" }).where(and(eq(safepayPayments.ref, open.ref), isOpen));
    ({ ref } = await api.createPayment({ amountMinor: step.amountMinor, orderId: `${enrollmentId}:${step.number}` }));
    try {
      await db.insert(safepayPayments).values({
        ref, academyId: p.academy.id, enrollmentId, number: step.number, amountMinor: step.amountMinor, status: "open", openedAt: now,
      });
    } catch (e) {
      if (!isUniqueViolation(e, "safepay_payments_open")) throw e;
      [{ ref }] = await db.select().from(safepayPayments).where(isOpen); // another tab got there first
    }
  }
  return api.paymentUrl({ ref, token: await api.token(), ...returnTo(enrollmentId) });
}

/** Safepay's page for approving automatic payments. Each approval has a plan of its own, so we can always find what became of it. */
async function openApproval(db: Db, account: SafepayAccount, p: EnrollmentPayments, step: Step<"approve">, now: Date): Promise<string> {
  const { api } = account;
  const enrollmentId = p.enrollment.id;
  const trialDays = testIntervalMinutes() ? 0 : trialDaysUntil(step.firstDueDate, todayIn(p.academy.timeZone, now));
  const terms = { firstNumber: step.firstNumber, count: step.count, amountMinor: step.amountMinor, trialDays };
  const waiting = p.autopays.find((x) => x.status === "awaiting_approval");
  const usable = waiting && openedWith(account, waiting)
    && (Object.keys(terms) as (keyof typeof terms)[]).every((key) => waiting[key] === terms[key]);

  let approval: Pick<Autopay, "id" | "planId">;
  if (usable) {
    approval = waiting;
    await db.update(autopays).set({ openedAt: now }).where(eq(autopays.id, waiting.id));
  } else {
    if (waiting) await dropApproval(db, api, waiting, now);
    const id = randomUUID();
    const planId = await api.createPlan({
      name: `${p.course.name}, ${step.count} payment${step.count === 1 ? "" : "s"}`, product: `icl-${id}`,
      amountMinor: step.amountMinor, cycles: step.count, trialDays,
    });
    approval = { id, planId };
    try {
      await db.insert(autopays).values({ id, academyId: p.academy.id, enrollmentId, planId, ...terms, status: "awaiting_approval", openedAt: now });
    } catch (e) {
      if (!isUniqueViolation(e, "autopays_enrollment_live")) throw e;
      await api.archivePlan(planId); // another tab got there first: send this one to the same plan
      [approval] = await db.select().from(autopays).where(and(eq(autopays.enrollmentId, enrollmentId), eq(autopays.status, "awaiting_approval")));
      if (!approval) throw new ValidationError("nothing_to_pay", "There's nothing to pay right now.");
    }
  }
  return api.approvalUrl({ planId: approval.planId, reference: approval.id, token: await api.token(), ...returnTo(enrollmentId) });
}

/**
 * Give up on an approval that never went through, so that it can't be used later. The plan closes
 * first, so nobody can approve it any more. Then its subscriptions that never started are stopped:
 * left alone, Safepay would try a failed first charge again the next day.
 */
export async function dropApproval(db: Db, api: SafepayApi, autopay: Autopay, now: Date): Promise<void> {
  await api.archivePlan(autopay.planId);
  for (const sub of await api.subscriptionsOf(autopay.planId)) {
    if (phaseOf(sub.status) === "starting") await api.stopSubscription(sub.id);
  }
  await db.update(autopays).set({ status: "ended", endReason: "abandoned", endedAt: now })
    .where(and(eq(autopays.id, autopay.id), eq(autopays.status, "awaiting_approval")));
}
