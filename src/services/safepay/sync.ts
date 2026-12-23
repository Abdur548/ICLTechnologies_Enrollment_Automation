import { and, asc, eq, gte, isNull, lt, or } from "drizzle-orm";
import type { Db } from "@/db/client";
import { autopays, enrollments, instalments, safepayPayments } from "@/db/schema";
import { phaseOf } from "@/domain/autopay";
import { addMonths } from "@/domain/instalments";
import { channelsFor } from "@/domain/messages";
import { todayIn } from "@/domain/people";
import { enqueue } from "../outbox";
import { lockEnrollment, recordInstalmentPayment } from "../payments";
import { studentRecipients } from "../recipients";
import { openedWith, safepayAccountOf, type SafepayAccount } from "./accounts";
import type { SafepayCharge, SafepayPayment, SafepaySubscription } from "./client";
import { loadPayments, type EnrollmentPayments } from "./load";

export type PaymentCheck = {
  /** Something the student started isn't settled yet. */
  pending: boolean;
  /** Safepay couldn't take the last payment they tried. */
  declined: boolean;
  /** Money may be on its way, so nothing new may be started yet. */
  processing: boolean;
  /** Approvals at Safepay whose first charge never went through. */
  unstarted: string[];
};

type Autopay = typeof autopays.$inferSelect;
type Payment = typeof safepayPayments.$inferSelect;
/** An approval as Safepay knows it, with everything it has charged. */
type Approval = SafepaySubscription & { charges: SafepayCharge[] };
type Answers = { payments: Map<string, SafepayPayment>; approvals: Map<string, Approval[]> };
/** One check, inside its transaction. */
type Check = { tx: Db; p: EnrollmentPayments; account: SafepayAccount; now: Date; outcome: PaymentCheck };

const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;

const PAID = "TRACKER_ENDED";
/** Not paid yet, and its page still works. ENROLLED: the student's bank is asking them to confirm. */
const UNPAID = ["TRACKER_STARTED", "TRACKER_ENROLLED"];
const OVER = ["TRACKER_CANCELLED", "TRACKER_EXPIRED", "TRACKER_VOIDED", "TRACKER_REVERSED", "TRACKER_REFUNDED"];

/**
 * Ask Safepay what became of everything this student started, and record it. This is the only way
 * a card payment ever reaches an instalment. It is safe to run at any time, twice, or from two
 * places at once. When Safepay can't be asked it throws a SafepayError and records nothing.
 *
 * `include` is a payment's ref or an autopay's id, to be checked however old it is.
 */
export async function checkPayments(db: Db, enrollmentId: string, now: Date = new Date(), opts: { include?: string } = {}): Promise<PaymentCheck> {
  const outcome: PaymentCheck = { pending: false, declined: false, processing: false, unstarted: [] };
  const known = await loadPayments(db, enrollmentId);
  const account = await safepayAccountOf(db, known.academy.id);
  if (!account) return outcome;
  await db.update(enrollments).set({ safepayCheckedAt: now })
    .where(and(eq(enrollments.id, enrollmentId), or(isNull(enrollments.safepayCheckedAt), lt(enrollments.safepayCheckedAt, now))));
  const answers = await askSafepay(account, known, now, opts.include);

  const justApproved = await db.transaction(async (tx) => {
    await lockEnrollment(tx, enrollmentId);
    const p = await loadPayments(tx, enrollmentId); // again: another check may have finished since
    const check: Check = { tx, p, account, now, outcome };
    for (const payment of p.payments) {
      const answer = answers.payments.get(payment.ref);
      if (answer) await recordPayment(check, payment, answer);
    }
    const approved: Autopay[] = [];
    for (const autopay of p.autopays) {
      const approvals = answers.approvals.get(autopay.id);
      if (approvals && (await recordApproval(check, autopay, approvals)) && !autopay.subscriptionId) approved.push(autopay);
    }
    return approved;
  });

  // An old tab must not approve the same plan again. Should this fail, a second approval is still found and stopped.
  for (const { planId } of justApproved) {
    await account.api.archivePlan(planId).catch((e: unknown) => console.error(`${planId} could not be closed`, e));
  }
  return outcome;
}

/** What Safepay says now about each payment and approval that could still change. */
async function askSafepay(account: SafepayAccount, p: EnrollmentPayments, now: Date, include: string | undefined): Promise<Answers> {
  const { api } = account;
  const within = (date: Date | null, days: number) => date !== null && now.getTime() - date.getTime() <= days * DAY_MS;
  const payments = p.payments.filter((x) => openedWith(account, x) && x.autopayId === null && (x.status === "open" || x.ref === include));
  const approvals = p.autopays.filter((x) => openedWith(account, x) && (x.status !== "ended" || within(x.endedAt, 7) || x.id === include));

  async function approvalsOf(a: Autopay): Promise<Approval[]> {
    // The page they approve on stays open for a while, so for a day look for a second approval too.
    const known = a.subscriptionId !== null && !within(a.openedAt, 1) && a.id !== include;
    const found = known ? [await api.getSubscription(a.subscriptionId!)] : await api.subscriptionsOf(a.planId);
    found.sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
    return Promise.all(found.map(async (s) => ({ ...s, charges: await api.chargesOf(s.id) })));
  }
  const [paymentAnswers, approvalAnswers] = await Promise.all([
    Promise.all(payments.map((x) => api.getPayment(x.ref))),
    Promise.all(approvals.map(async (x) => [x.id, await approvalsOf(x)] as const)),
  ]);
  return { payments: new Map(paymentAnswers.map((x) => [x.ref, x])), approvals: new Map(approvalAnswers) };
}

/** A one-off payment: record it once Safepay has the money, or give it up. */
async function recordPayment(check: Check, payment: Payment, answer: SafepayPayment): Promise<void> {
  const { tx, account, now, outcome } = check;
  if (payment.status !== "open" && payment.status !== "abandoned") return; // already recorded
  const save = (values: Partial<Payment>) => tx.update(safepayPayments).set(values).where(eq(safepayPayments.ref, payment.ref));
  if (answer.state === PAID) {
    const right = answer.publicKey === account.publicKey && answer.currency === "PKR" && answer.amountMinor === payment.amountMinor;
    await save({ status: right ? await settle(check, { ...answer, number: payment.number, at: now }) : "mismatch", paidAt: now });
  } else if (payment.status === "open") {
    if (OVER.includes(answer.state) || now.getTime() - payment.openedAt.getTime() > DAY_MS) {
      await save({ status: "abandoned" });
      outcome.declined = true;
    } else {
      outcome.pending = true;
      if (!UNPAID.includes(answer.state)) outcome.processing = true;
    }
  }
}

/** Automatic payments: record what was charged, and what will be. True once Safepay has an approval that went through. */
async function recordApproval(check: Check, autopay: Autopay, approvals: Approval[]): Promise<boolean> {
  const { tx, p, now } = check;
  if (autopay.endReason === "abandoned") return false;
  const kept = approvals.find((a) => (autopay.subscriptionId ? a.id === autopay.subscriptionId : wentThrough(a)));
  if (!kept) {
    if (autopay.status === "awaiting_approval") stillStarting(check, approvals);
    return false;
  }
  if (!autopay.subscriptionId) await tx.update(autopays).set({ subscriptionId: kept.id }).where(eq(autopays.id, autopay.id));

  const recorded = new Set(p.payments.map((x) => x.ref));
  for (const charge of kept.charges.filter((c) => c.status === "COMPLETE" && !recorded.has(c.ref))) {
    const right = charge.currency === "PKR" && charge.amountMinor === autopay.amountMinor;
    const number = right ? ((await stillDue(tx, autopay))[0]?.number ?? null) : null;
    const status = right ? await settle(check, { ...charge, number }) : "mismatch";
    await tx.insert(safepayPayments).values({
      ref: charge.ref, academyId: p.academy.id, enrollmentId: p.enrollment.id, autopayId: autopay.id, number: status === "applied" ? number : null,
      amountMinor: charge.amountMinor, status, openedAt: charge.at, paidAt: charge.at,
    });
  }

  const newerCheck = p.enrollment.safepayCheckedAt !== null && p.enrollment.safepayCheckedAt > now;
  if (autopay.status !== "ended" && !newerCheck) await follow(check, autopay, kept);
  return true;
}

/** An approval counts once it is under way. A first charge can also show up before Safepay updates the approval itself. */
const wentThrough = (a: Approval) =>
  ["running", "failing", "failed", "paused"].includes(phaseOf(a.status)) || a.charges.some((c) => c.status === "COMPLETE");

/** Approvals Safepay has, but no first charge that worked. The latest one is what the student last tried. */
function stillStarting({ now, outcome }: Check, approvals: Approval[]): void {
  outcome.pending = true;
  const starting = approvals.filter((a) => phaseOf(a.status) === "starting");
  // Safepay may already have planned a retry for tomorrow. Only a charge that is due by now is on its way.
  const onItsWay = (a: Approval) => a.charges.some((c) => ["READY", "QUEUED"].includes(c.status) && c.at.getTime() <= now.getTime() + 5 * MINUTE_MS);
  if (starting.some(onItsWay)) outcome.processing = true;
  else if (starting.at(-1)?.charges.some((c) => ["RETRY", "FAILED"].includes(c.status))) outcome.declined = true;
  outcome.unstarted.push(...starting.filter((a) => !onItsWay(a)).map((a) => a.id));
}

/** Bring automatic payments and the dates they will be charged into line with Safepay. */
async function follow({ tx, p, now }: Check, autopay: Autopay, kept: Approval): Promise<void> {
  const due = await stillDue(tx, autopay);
  const phase = phaseOf(kept.status);
  const save = (values: Partial<Autopay>) => tx.update(autopays).set({ safepayStatus: kept.status, ...values }).where(eq(autopays.id, autopay.id));
  if (phase === "over") {
    await save({ status: "ended", endReason: due.length > 0 ? "stopped" : "completed", endedAt: now, nextChargeOn: null });
  } else if (phase === "failing") {
    await save({ status: "failing" });
  } else {
    // Safepay's period ends a second before the next charge, so look at the date a minute later.
    const nextChargeOn = kept.nextChargeAt && todayIn(p.academy.timeZone, new Date(kept.nextChargeAt.getTime() + MINUTE_MS));
    await save({ status: "active", nextChargeOn });
    if (!nextChargeOn) return;
    for (const [i, line] of due.entries()) {
      await tx.update(instalments).set({ dueDate: addMonths(nextChargeOn, i) }).where(eq(instalments.id, line.id));
    }
  }
}

/** The instalments these automatic payments are for that nobody has paid yet, next one first. */
const stillDue = (tx: Db, autopay: Autopay) =>
  tx.select().from(instalments).where(and(
    eq(instalments.enrollmentId, autopay.enrollmentId), eq(instalments.status, "due"),
    gte(instalments.number, autopay.firstNumber), lt(instalments.number, autopay.firstNumber + autopay.count),
  )).orderBy(asc(instalments.number));

/** Put money Safepay has taken on its instalment, and tell the student. "extra": there is no such instalment left to pay. */
async function settle({ tx, p }: Check, paid: { ref: string; number: number | null; amountMinor: number; at: Date }): Promise<"applied" | "extra"> {
  if (paid.number === null) return "extra";
  const { alreadyPaid } = await recordInstalmentPayment(tx, "safepay", { enrollmentId: p.enrollment.id, number: paid.number, externalRef: paid.ref }, paid.at);
  if (alreadyPaid) return "extra";
  await enqueue(tx, {
    key: `pay:${paid.ref}`,
    kind: "payment_received",
    academyId: p.academy.id,
    sendAt: paid.at.toISOString(),
    to: await studentRecipients(tx, p.student.id),
    channels: channelsFor("payment_received", p.academy),
    data: {
      studentName: p.student.name, courseName: p.course.name, number: paid.number, instalmentCount: p.plan.length,
      amountMinor: paid.amountMinor, currency: p.academy.currency, paidOn: todayIn(p.academy.timeZone, paid.at),
    },
  });
  return "applied";
}
