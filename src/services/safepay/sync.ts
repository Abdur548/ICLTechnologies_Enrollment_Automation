import { and, asc, eq, gte, isNull, lt, ne, or } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, autopays, enrollments, instalments, safepayAccounts, safepayPayments } from "@/db/schema";
import { chargeFailed, minutesBetweenChecks, onItsWay, phaseOf } from "@/domain/autopay";
import { addMonths } from "@/domain/instalments";
import { todayIn } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { lockEnrollment, recordInstalmentPayment } from "../payments";
import { waitAtMost } from "../wait";
import { openedWith, safepayAccountOf, siteEnv, type SafepayAccount } from "./accounts";
import { SafepayError, type SafepayCharge, type SafepayPayment, type SafepaySubscription } from "./client";
import { loadPayments, type EnrollmentPayments } from "./load";
import { reportingRejectedKeys, tellAutopayFailed, tellOwnersOfProblem, tellPaymentReceived } from "./notices";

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
type Found = {
  outcome: PaymentCheck;
  /** Subscriptions that have to stop at Safepay. */
  stop: string[];
  /** Those among them that were running and that nobody needed. */
  unneeded: string[];
};
/** What the first look asked to stop: those Safepay agreed to, and those among them that nobody needed. */
type Tried = { stopped: string[]; unneeded: string[] };
/** One look, inside its transaction. `tried` is null the first time. */
type Look = { tx: Db; p: EnrollmentPayments; now: Date; found: Found; tried: Tried | null };

const MINUTE_MS = 60_000;
const DAY_MS = 1440 * MINUTE_MS;
/** Safepay's pages work for 15 minutes. By now the student isn't trying another card there, or confirming at their bank. */
const PAGE_CLOSED_MS = 120 * MINUTE_MS;

const PAID = "TRACKER_ENDED";
/** Not paid yet, and its page still works. ENROLLED: the student's bank is asking them to confirm. */
const UNPAID = ["TRACKER_STARTED", "TRACKER_ENROLLED"];
const OVER = ["TRACKER_CANCELLED", "TRACKER_EXPIRED", "TRACKER_VOIDED", "TRACKER_REVERSED", "TRACKER_REFUNDED"];

/**
 * Ask Safepay what became of everything this student started, and record it. This is the only way
 * a card payment ever reaches an instalment. It is safe to run at any time, twice, or from two
 * places at once. Subscriptions that shouldn't go on are stopped. When Safepay can't be asked it
 * throws a SafepayError and records nothing.
 *
 * `include` is a payment's ref or an autopay's id, to be checked however old it is.
 */
export async function checkPayments(db: Db, enrollmentId: string, now: Date = new Date(), opts: { include?: string } = {}): Promise<PaymentCheck> {
  const { academy } = await loadPayments(db, enrollmentId);
  const account = await safepayAccountOf(db, academy.id);
  if (!account) return nothing();
  return reportingRejectedKeys(db, academy, now, async () => {
    const first = await look(db, account, enrollmentId, now, opts.include, null);
    if (first.stop.length === 0) return first.outcome;
    let refusal: unknown = null;
    const tried: Tried = { stopped: [], unneeded: first.unneeded };
    for (const id of first.stop) await account.api.stopSubscription(id).then(() => tried.stopped.push(id), (e: unknown) => { refusal ??= e; });
    // Look again, to see that they have stopped and to pick up a charge made at the last moment.
    const { outcome } = await look(db, account, enrollmentId, now, opts.include, tried);
    if (refusal) throw refusal;
    return { ...outcome, declined: first.outcome.declined || outcome.declined };
  });
}

const nothing = (): PaymentCheck => ({ pending: false, declined: false, processing: false, unstarted: [] });

/** How many students to ask Safepay about at the same time. */
const AT_ONCE = 5;

/**
 * The regular check: ask Safepay about everybody whose payments may have changed, whoever has
 * waited longest first. Nothing new starts once `budgetMs` has passed; the rest wait for the next
 * run. One check that fails doesn't stop the others, and what is still under way after twice that
 * time goes on without us.
 */
export async function checkDuePayments(db: Db, now: Date, budgetMs = 20_000): Promise<{ checked: number; failed: number }> {
  const startedAt = performance.now();
  const due = (await watched(db, now)).filter((x) => lastCheckedBefore(x, now, x.everyMinutes * MINUTE_MS));
  const waiting = idsOf(due.sort((a, b) => (a.checkedAt?.getTime() ?? 0) - (b.checkedAt?.getTime() ?? 0)));
  const done = { checked: 0, failed: 0 };
  async function checkOneAfterAnother() {
    while (waiting.length > 0 && performance.now() - startedAt < budgetMs) {
      done[(await tryToCheck(db, waiting.shift()!, now)) ? "checked" : "failed"] += 1;
    }
  }
  await waitAtMost(2 * budgetMs, Promise.all(Array.from({ length: AT_ONCE }, checkOneAfterAnother)));
  return { ...done };
}

/**
 * Before a student's dashboard is shown: have they just paid? It never fails, and waits no longer
 * than 4 seconds, because the page is useful without it.
 */
export async function checkMyPayments(db: Db, actor: Actor, now: Date = new Date()): Promise<void> {
  const { studentId } = actor;
  if (!studentId) return;
  async function check() {
    const mine = (await watched(db, now, studentId!)).filter((x) => x.everyMinutes === 0 && lastCheckedBefore(x, now, 30_000));
    await Promise.all(idsOf(mine).map((id) => tryToCheck(db, id, now)));
  }
  await waitAtMost(4_000, check()).catch((e: unknown) => console.error("A student's payments could not be checked", e));
}

/** False when Safepay couldn't be asked. The next check tries again. */
async function tryToCheck(db: Db, enrollmentId: string, now: Date): Promise<boolean> {
  try {
    await checkPayments(db, enrollmentId, now);
    return true;
  } catch (e) {
    console.error(`The payments of enrollment ${enrollmentId} could not be checked`, e);
    return false;
  }
}

/** An enrollment with something at Safepay that may still change. `everyMinutes`: 0 means at every check. */
type Watched = { enrollmentId: string; checkedAt: Date | null; everyMinutes: number };

const idsOf = (all: Watched[]) => [...new Set(all.map((x) => x.enrollmentId))];
const lastCheckedBefore = (x: Watched, now: Date, ms: number) => !x.checkedAt || now.getTime() - x.checkedAt.getTime() >= ms;

/** Everybody's, or one student's. An academy that is switched off still has to hear what was charged. */
async function watched(db: Db, now: Date, studentId?: string): Promise<Watched[]> {
  const env = siteEnv();
  if (!env) return [];
  const theirs = studentId ? eq(enrollments.studentId, studentId) : undefined;
  // Only what was started with the Safepay account the academy uses now: we can't ask about anything else.
  const canAsk = (row: typeof autopays | typeof safepayPayments) =>
    and(eq(safepayAccounts.academyId, row.academyId), eq(safepayAccounts.environment, env), gte(row.openedAt, safepayAccounts.connectedAt));
  const open = await db.select({ enrollmentId: enrollments.id, checkedAt: enrollments.safepayCheckedAt }).from(safepayPayments)
    .innerJoin(enrollments, eq(enrollments.id, safepayPayments.enrollmentId))
    .innerJoin(safepayAccounts, canAsk(safepayPayments))
    .where(and(eq(safepayPayments.status, "open"), theirs));
  const approvals = await db.select({ enrollmentId: enrollments.id, checkedAt: enrollments.safepayCheckedAt, autopay: autopays, timeZone: academies.timeZone })
    .from(autopays)
    .innerJoin(enrollments, eq(enrollments.id, autopays.enrollmentId))
    .innerJoin(academies, eq(academies.id, autopays.academyId))
    .innerJoin(safepayAccounts, canAsk(autopays))
    .where(and(or(ne(autopays.status, "ended"), gte(autopays.endedAt, new Date(now.getTime() - 7 * DAY_MS))), theirs));
  return [
    ...open.map((x) => ({ ...x, everyMinutes: 0 })),
    ...approvals.flatMap(({ autopay, timeZone, ...x }) => {
      const everyMinutes = minutesBetweenChecks(autopay, now, todayIn(timeZone, now));
      return everyMinutes === null ? [] : [{ ...x, everyMinutes }];
    }),
  ];
}

async function look(db: Db, account: SafepayAccount, enrollmentId: string, now: Date, include: string | undefined, tried: Tried | null): Promise<Found> {
  await db.update(enrollments).set({ safepayCheckedAt: now })
    .where(and(eq(enrollments.id, enrollmentId), or(isNull(enrollments.safepayCheckedAt), lt(enrollments.safepayCheckedAt, now))));
  const answers = await askSafepay(account, await loadPayments(db, enrollmentId), now, include);

  const found: Found = { outcome: nothing(), stop: [], unneeded: [] };
  const justApproved = await db.transaction(async (tx) => {
    await lockEnrollment(tx, enrollmentId);
    const p = await loadPayments(tx, enrollmentId); // again: another check may have finished since
    const current: Look = { tx, p, now, found, tried };
    for (const payment of p.payments) {
      const answer = answers.payments.get(payment.ref);
      if (answer) await recordPayment(current, payment, answer);
    }
    const approved: Autopay[] = [];
    for (const autopay of p.autopays) {
      const approvals = answers.approvals.get(autopay.id);
      if (approvals && (await recordApprovals(current, autopay, approvals)) && !autopay.subscriptionId) approved.push(autopay);
    }
    return approved;
  });

  // An old tab must not approve the same plan again. Should this fail, a second approval is still found and stopped.
  for (const { planId } of justApproved) {
    await account.api.archivePlan(planId).catch((e: unknown) => console.error(`${planId} could not be closed`, e));
  }
  return found;
}

/** What Safepay says now about each payment and approval that could still change. */
async function askSafepay(account: SafepayAccount, p: EnrollmentPayments, now: Date, include: string | undefined): Promise<Answers> {
  const { api } = account;
  const within = (date: Date | null, days: number) => date !== null && now.getTime() - date.getTime() <= days * DAY_MS;
  const payments = p.payments.filter((x) => openedWith(account, x) && x.autopayId === null && (x.status === "open" || x.ref === include));
  const approvals = p.autopays.filter((x) => openedWith(account, x) && (x.status !== "ended" || within(x.endedAt, 7) || x.id === include));

  /** One that Safepay still doesn't know after a day can't be paid any more. */
  async function paymentOf(x: Payment): Promise<SafepayPayment> {
    try {
      return await api.getPayment(x.ref);
    } catch (e) {
      if (!(e instanceof SafepayError && e.status === 404) || within(x.openedAt, 1)) throw e;
      return { ref: x.ref, publicKey: account.publicKey, state: "TRACKER_EXPIRED", amountMinor: x.amountMinor, currency: "PKR" };
    }
  }
  async function approvalsOf(a: Autopay): Promise<Approval[]> {
    // The page they approve on stays open for a while, so for a day look for a second approval too.
    const known = a.subscriptionId !== null && !within(a.openedAt, 1) && a.id !== include;
    const found = known ? [await api.getSubscription(a.subscriptionId!)] : await api.subscriptionsOf(a.planId);
    found.sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
    return Promise.all(found.map(async (s) => ({ ...s, charges: await api.chargesOf(s.id) })));
  }
  const [paymentAnswers, approvalAnswers] = await Promise.all([
    Promise.all(payments.map(paymentOf)),
    Promise.all(approvals.map(async (x) => [x.id, await approvalsOf(x)] as const)),
  ]);
  return { payments: new Map(paymentAnswers.map((x) => [x.ref, x])), approvals: new Map(approvalAnswers) };
}

/** A one-off payment: record it once Safepay has the money, or give it up. */
async function recordPayment({ tx, p, now, found: { outcome } }: Look, payment: Payment, answer: SafepayPayment): Promise<void> {
  if (payment.status !== "open" && payment.status !== "abandoned") return; // already recorded
  const save = (values: Partial<Payment>) => tx.update(safepayPayments).set(values).where(eq(safepayPayments.ref, payment.ref));
  if (answer.state === PAID) {
    const right = answer.currency === "PKR" && answer.amountMinor === payment.amountMinor;
    const status = right ? await settle(tx, p, { ref: payment.ref, number: payment.number!, amountMinor: payment.amountMinor, at: now }) : "mismatch";
    await save({ status, paidAt: now });
    await reportUnlessApplied(tx, p, status, { ...answer, reference: payment.ref }, now);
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

/**
 * Automatic payments. The first approval that went through is the one we keep: record what it
 * charged, and follow it. Any other would charge the student twice. True when there is one we keep.
 */
async function recordApprovals(current: Look, autopay: Autopay, approvals: Approval[]): Promise<boolean> {
  const { tx, p, now } = current;
  const newerCheck = p.enrollment.safepayCheckedAt !== null && p.enrollment.safepayCheckedAt > now;
  const kept = autopay.endReason === "abandoned"
    ? undefined
    : approvals.find((a) => (autopay.subscriptionId ? a.id === autopay.subscriptionId : wentThrough(a, now)));
  if (!kept && autopay.status === "awaiting_approval") {
    const safepayStatus = stillStarting(current, autopay, approvals);
    if (safepayStatus !== autopay.safepayStatus && !newerCheck) await tx.update(autopays).set({ safepayStatus }).where(eq(autopays.id, autopay.id));
    return false;
  }
  if (kept) {
    if (!autopay.subscriptionId) await tx.update(autopays).set({ subscriptionId: kept.id }).where(eq(autopays.id, autopay.id));
    await recordCharges(current, autopay, kept);
    if (autopay.status !== "ended") {
      if (!newerCheck) await follow(current, autopay, kept);
    } else if (!hasStopped(kept)) {
      current.found.stop.push(kept.id); // somebody has resumed it in Safepay's dashboard
    }
  }
  for (const other of approvals) if (other !== kept) await turnAway(current, autopay, other);
  return kept !== undefined;
}

/** An approval counts once it is under way. Safepay may be early or late to say so, so its first charge has the last word. */
const wentThrough = (a: Approval, now: Date) =>
  charged(a).length > 0 || ["failing", "failed", "paused"].includes(phaseOf(a.status)) || (phaseOf(a.status) === "running" && !beingCharged(a, now));
const charged = (a: Approval) => a.charges.filter((c) => c.status === "COMPLETE");
const failed = (a: Approval) => a.charges.filter(chargeFailed);
const beingCharged = (a: Approval, now: Date) => a.charges.some((c) => onItsWay(c, now));
/** Declined, or over before anything was charged. Once it is over, Safepay calls a charge that had failed void. */
const cameToNothing = (a: Approval) => failed(a).length > 0 || phaseOf(a.status) === "over";
const hasStopped = (a: Approval) => ["over", "paused"].includes(phaseOf(a.status));

/**
 * Approvals Safepay has, but no first charge that worked. The latest one is what the student last
 * tried. The answer is the status of one whose first charge is on its way, if there is one.
 */
function stillStarting({ now, found }: Look, autopay: Autopay, approvals: Approval[]): string | null {
  const { outcome } = found;
  const starting = approvals.filter((a) => phaseOf(a.status) !== "over");
  const taking = starting.find((a) => beingCharged(a, now));
  outcome.pending = true;
  if (taking) outcome.processing = true;
  else if (approvals.length > 0 && cameToNothing(approvals.at(-1)!)) outcome.declined = true;
  outcome.unstarted.push(...starting.filter((a) => !beingCharged(a, now)).map((a) => a.id));
  // Left alone, Safepay would try a declined first charge again the next day, when nobody expects it.
  if (now.getTime() - autopay.openedAt.getTime() > PAGE_CLOSED_MS) found.stop.push(...outcome.unstarted);
  return taking?.status ?? null;
}

/** The nth charge pays the nth instalment of the range. If somebody paid that one by hand meanwhile, the charge is extra. */
async function recordCharges(current: Look, autopay: Autopay, kept: Approval): Promise<void> {
  const { tx, p, now } = current;
  // A charge the owner has refunded since keeps its place, or each one after it would pay an instalment too early.
  const made = kept.charges.filter((c) => c.status === "COMPLETE" || isRecorded(p, c));
  const asAgreed = made.filter((c) => c.currency === "PKR" && c.amountMinor === autopay.amountMinor);
  for (const charge of made.filter((c) => !isRecorded(p, c))) {
    const n = asAgreed.indexOf(charge);
    const number = n >= 0 && n < autopay.count ? autopay.firstNumber + n : null;
    const status = n < 0 ? "mismatch" : number === null ? "extra" : await settle(tx, p, { ...charge, number });
    await keep(current, autopay, charge, status, status === "applied" ? number : null);
    await reportUnlessApplied(tx, p, status, { ...charge, reference: charge.ref }, now);
  }
}

/** An approval nobody needs: stop it, and put any money it took in front of the owner. */
async function turnAway(current: Look, autopay: Autopay, other: Approval): Promise<void> {
  const { tx, p, now, found, tried } = current;
  for (const charge of charged(other).filter((c) => !isRecorded(p, c))) {
    await keep(current, autopay, charge, "extra", null);
    await reportUnlessApplied(tx, p, "extra", { ...charge, reference: charge.ref }, now);
  }
  if (!hasStopped(other)) {
    found.stop.push(other.id);
    if (phaseOf(other.status) !== "starting") found.unneeded.push(other.id);
  } else if (tried?.unneeded.includes(other.id) && charged(other).length === 0) {
    await tellOwnersOfProblem(tx, p, "duplicate_stopped", { reference: other.id, amountMinor: autopay.amountMinor }, now);
  }
}

/** Bring automatic payments, and the dates they will be charged, into line with Safepay. */
async function follow({ tx, p, now, found, tried }: Look, autopay: Autopay, kept: Approval): Promise<void> {
  const due = await stillDue(tx, autopay);
  const phase = phaseOf(kept.status, kept.charges);
  const stopping = autopay.status === "stopping";
  const save = (values: Partial<Autopay>) => tx.update(autopays).set({ safepayStatus: kept.status, ...values }).where(eq(autopays.id, autopay.id));
  const lastFailure = failed(kept).at(-1)?.failure ?? null;
  // Somebody else's pause may hold a charge back for later. It counts as stopped only once we have tried to stop it.
  const pausedForGood = phase === "paused" && stopping && tried !== null && tried.stopped.includes(kept.id);

  if (phase === "over" || pausedForGood) {
    const endReason = due.length === 0 ? "completed" : stopping ? autopay.endReason : "stopped";
    await save({ status: "ended", endReason, endedAt: now, nextChargeOn: null });
    if (endReason === "failed") await tellAutopayFailed(tx, p, autopay, due[0], false, now);
    if (pausedForGood && phaseOf(autopay.safepayStatus ?? "") === "paused") {
      await tellOwnersOfProblem(tx, p, "only_paused", { reference: kept.id, amountMinor: autopay.amountMinor }, now);
    }
  } else if (stopping) {
    await save({});
    found.stop.push(kept.id);
    if (tried && now.getTime() - autopay.stopRequestedAt!.getTime() > DAY_MS) {
      await tellOwnersOfProblem(tx, p, "stop_unconfirmed", { reference: kept.id, amountMinor: autopay.amountMinor }, now);
    }
  } else if (due.length === 0 || phase === "failed") {
    // Nothing left to pay, or Safepay has given up. Either way it must never charge again.
    await save({ status: "stopping", endReason: due.length === 0 ? "completed" : "failed", stopRequestedAt: now, lastFailure });
    found.stop.push(kept.id);
  } else if (phase === "failing" || phase === "paused") {
    // Paused by somebody else, it could go on at any time, so nobody may pay by hand meanwhile.
    await save({ status: "failing", lastFailure });
    if (phase === "failing") await tellAutopayFailed(tx, p, autopay, due[0], true, now);
  } else if (beingCharged(kept, now)) {
    // Safepay may already name next month's date, so leave the dates alone until this charge has settled.
    await save({ status: "active", nextChargeOn: null, lastFailure: null });
  } else {
    const next = nextCharge(kept, now);
    const nextChargeOn = next && todayIn(p.academy.timeZone, next);
    await save({ status: "active", nextChargeOn, lastFailure: null });
    if (!nextChargeOn) return;
    for (const [i, line] of due.entries()) {
      await tx.update(instalments).set({ dueDate: addMonths(nextChargeOn, i) }).where(eq(instalments.id, line.id));
    }
  }
}

/**
 * When Safepay charges next: the first charge it has planned from now on. Its period may already run
 * to the one after that, because two are planned once somebody has resumed a paused subscription
 * late. With none planned the period has to do: it ends a second before the next charge, so take the
 * minute after.
 */
const nextCharge = (a: Approval, now: Date): Date | null =>
  a.charges.find((c) => c.status === "READY" && c.at > now)?.at ?? (a.nextChargeAt && new Date(a.nextChargeAt.getTime() + MINUTE_MS));

/** The instalments these automatic payments are for that nobody has paid yet, next one first. */
const stillDue = (tx: Db, autopay: Autopay) =>
  tx.select().from(instalments).where(and(
    eq(instalments.enrollmentId, autopay.enrollmentId), eq(instalments.status, "due"),
    gte(instalments.number, autopay.firstNumber), lt(instalments.number, autopay.firstNumber + autopay.count),
  )).orderBy(asc(instalments.number));

/** Put money Safepay has taken on its instalment, and tell the student. "extra": somebody had settled that instalment already. */
async function settle(tx: Db, p: EnrollmentPayments, paid: { ref: string; number: number; amountMinor: number; at: Date }): Promise<"applied" | "extra"> {
  const { alreadyPaid } = await recordInstalmentPayment(tx, "safepay", { enrollmentId: p.enrollment.id, number: paid.number, externalRef: paid.ref }, paid.at);
  if (alreadyPaid) return "extra";
  await tellPaymentReceived(tx, p, paid);
  return "applied";
}

const isRecorded = (p: EnrollmentPayments, charge: SafepayCharge) => p.payments.some((x) => x.ref === charge.ref);

async function keep({ tx, p }: Look, autopay: Autopay, charge: SafepayCharge, status: Payment["status"], number: number | null): Promise<void> {
  await tx.insert(safepayPayments).values({
    ref: charge.ref, academyId: p.academy.id, enrollmentId: p.enrollment.id, autopayId: autopay.id, number, amountMinor: charge.amountMinor,
    status, openedAt: charge.at, paidAt: charge.at,
  });
}

/** Money that settled nothing: only the owner can give it back. */
async function reportUnlessApplied(
  tx: Db, p: EnrollmentPayments, status: "applied" | "extra" | "mismatch", money: { reference: string; amountMinor: number; currency: string }, now: Date,
): Promise<void> {
  if (status !== "applied") await tellOwnersOfProblem(tx, p, status === "extra" ? "paid_twice" : "wrong_amount", money, now);
}
