import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { autopays, safepayPayments } from "@/db/schema";
import { nextPaymentStep, onItsWay, phaseOf, trialDaysUntil, type PaymentStep } from "@/domain/autopay";
import { firstPaymentMade, type EnrollmentState } from "@/domain/lifecycle";
import { todayIn } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { seatsTaken } from "../enrollment";
import { NotFoundError, ValidationError } from "../errors";
import { lockEnrollment } from "../payments";
import { appUrl } from "../tokens";
import { openedWith, safepayAccountOf, type SafepayAccount } from "./accounts";
import { testIntervalMinutes } from "./config";
import { loadPayments, type EnrollmentPayments } from "./load";
import { reportingRejectedKeys } from "./notices";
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
  return reportingRejectedKeys(db, before.academy, now, () => toSafepay(db, actor, account, before, now));
}

const stillProcessing = () => new ValidationError("payment_processing", "Safepay is still working on your last payment. Try again in a minute.");

async function toSafepay(db: Db, actor: Actor, account: SafepayAccount, before: EnrollmentPayments, now: Date): Promise<{ url: string }> {
  const enrollmentId = before.enrollment.id;
  const check = await checkPayments(db, enrollmentId, now);
  if (check.processing) throw stillProcessing();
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

/**
 * The enrollment again, locked, just before we keep what we are about to send the student to. The
 * owner may have taken this payment by hand while Safepay was answering.
 */
async function ifStillNext(tx: Db, enrollmentId: string, step: PaymentStep): Promise<EnrollmentPayments> {
  await lockEnrollment(tx, enrollmentId);
  const p = await loadPayments(tx, enrollmentId);
  if (isDeepStrictEqual(nextPaymentStep(p.plan, p.agreed, p.autopays), step)) return p;
  throw new ValidationError("payment_changed", "Your payments have just been updated. Check what is left to pay.");
}

/** Safepay's payment page for one instalment. One payment stays open for it, however often they press Pay. */
async function openPayment(db: Db, account: SafepayAccount, p: EnrollmentPayments, step: Step<"pay">, now: Date): Promise<string> {
  const { api } = account;
  const enrollmentId = p.enrollment.id;
  const openIn = (of: EnrollmentPayments) => of.payments.find((x) => x.number === step.number && x.status === "open");
  const open = openIn(p); // and the check found it still unpaid
  const usable = open && open.amountMinor === step.amountMinor && openedWith(account, open);

  let ref: string;
  if (usable) {
    ref = open.ref;
    await db.update(safepayPayments).set({ openedAt: now }).where(eq(safepayPayments.ref, ref));
  } else {
    if (open) await db.update(safepayPayments).set({ status: "abandoned" }).where(and(eq(safepayPayments.ref, open.ref), eq(safepayPayments.status, "open")));
    const made = await api.createPayment({ amountMinor: step.amountMinor, orderId: `${enrollmentId}:${step.number}` });
    ref = await db.transaction(async (tx) => {
      const other = openIn(await ifStillNext(tx, enrollmentId, step));
      if (other) return other.ref; // another tab got there first: send this one to the same payment
      await tx.insert(safepayPayments).values({
        ref: made.ref, academyId: p.academy.id, enrollmentId, number: step.number, amountMinor: step.amountMinor, status: "open", openedAt: now,
      });
      return made.ref;
    });
  }
  return api.paymentUrl({ ref, token: await api.token(), ...returnTo(enrollmentId) });
}

/** Safepay's page for approving automatic payments. Each approval has a plan of its own, so we can always find what became of it. */
async function openApproval(db: Db, account: SafepayAccount, p: EnrollmentPayments, step: Step<"approve">, now: Date): Promise<string> {
  const { api } = account;
  const enrollmentId = p.enrollment.id;
  const trialDays = testIntervalMinutes() ? 0 : trialDaysUntil(step.firstDueDate, todayIn(p.academy.timeZone, now));
  const terms = { firstNumber: step.firstNumber, count: step.count, amountMinor: step.amountMinor, trialDays };
  const waitingIn = (of: EnrollmentPayments) => of.autopays.find((x) => x.status === "awaiting_approval");
  const waiting = waitingIn(p);
  const usable = waiting && openedWith(account, waiting)
    && (Object.keys(terms) as (keyof typeof terms)[]).every((key) => waiting[key] === terms[key]);

  let approval: Pick<Autopay, "id" | "planId"> | undefined;
  if (usable) {
    approval = waiting;
    await db.update(autopays).set({ openedAt: now }).where(eq(autopays.id, waiting.id));
  } else {
    if (waiting && !(await dropApproval(db, account, waiting, now))) throw stillProcessing();
    const id = randomUUID();
    const planId = await api.createPlan({
      name: `${p.course.name}, ${step.count} payment${step.count === 1 ? "" : "s"}`, product: `icl-${id}`,
      amountMinor: step.amountMinor, cycles: step.count, trialDays,
    });
    try {
      approval = await db.transaction(async (tx) => {
        const other = waitingIn(await ifStillNext(tx, enrollmentId, step));
        if (other) return other; // another tab got there first: send this one to the same plan
        await tx.insert(autopays).values({ id, academyId: p.academy.id, enrollmentId, planId, ...terms, status: "awaiting_approval", openedAt: now });
        return { id, planId };
      });
    } finally {
      if (approval?.id !== id) await api.archivePlan(planId);
    }
  }
  return api.approvalUrl({ planId: approval.planId, reference: approval.id, token: await api.token(), ...returnTo(enrollmentId) });
}

/**
 * See what became of everything a student has started at Safepay, and close an approval they didn't
 * finish, so that nothing comes of it later. False while Safepay may still be taking a payment.
 */
export async function closeCheckout(db: Db, enrollmentId: string, now: Date): Promise<boolean> {
  if ((await checkPayments(db, enrollmentId, now)).processing) return false;
  const p = await loadPayments(db, enrollmentId);
  const waiting = p.autopays.find((x) => x.status === "awaiting_approval");
  return !waiting || dropApproval(db, await safepayAccountOf(db, p.academy.id), waiting, now);
}

/**
 * Give up on an approval that never went through, so that it can't be used later. The plan closes
 * first, so nobody can approve it any more. Then its subscriptions that never started are stopped:
 * left alone, Safepay would try a failed first charge again the next day.
 *
 * False when the student turns out to have approved it at the last moment. It is kept then, for the
 * next check to record.
 */
async function dropApproval(db: Db, account: SafepayAccount | null, autopay: Autopay, now: Date): Promise<boolean> {
  if (account && openedWith(account, autopay)) {
    const { api } = account;
    await api.archivePlan(autopay.planId);
    const approvals = await api.subscriptionsOf(autopay.planId);
    if (approvals.some((a) => !["starting", "over"].includes(phaseOf(a.status)))) return false;
    const starting = approvals.filter((a) => phaseOf(a.status) === "starting");
    const charges = (await Promise.all(starting.map((a) => api.chargesOf(a.id)))).flat();
    if (charges.some((c) => c.status === "COMPLETE" || onItsWay(c, now))) return false;
    for (const a of starting) await api.stopSubscription(a.id);
  }
  return db.transaction(async (tx) => {
    await lockEnrollment(tx, autopay.enrollmentId);
    const [row] = await tx.select({ status: autopays.status }).from(autopays).where(eq(autopays.id, autopay.id));
    if (row.status === "awaiting_approval") {
      await tx.update(autopays).set({ status: "ended", endReason: "abandoned", endedAt: now }).where(eq(autopays.id, autopay.id));
    }
    return row.status === "awaiting_approval" || row.status === "ended"; // else a check has just recorded it
  });
}
