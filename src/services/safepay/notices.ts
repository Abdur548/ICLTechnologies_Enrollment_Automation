import type { Db } from "@/db/client";
import type { academies, autopays } from "@/db/schema";
import { formatMoney } from "@/domain/format";
import { channelsFor, type MessageJob, type MessageKind, type Recipient } from "@/domain/messages";
import { todayIn } from "@/domain/people";
import { enqueue } from "../outbox";
import { ownerRecipients, studentRecipients } from "../recipients";
import { appUrl } from "../tokens";
import { SafepayError } from "./client";
import type { EnrollmentPayments } from "./load";

/** The messages that come out of checking with Safepay. Each has a key of its own, so checking again never sends it twice. */

type Academy = typeof academies.$inferSelect;

const send = (db: Db, academy: Academy, kind: MessageKind, key: string, to: Recipient[], sendAt: Date, data: MessageJob["data"]) =>
  enqueue(db, { key, kind, academyId: academy.id, sendAt: sendAt.toISOString(), to, channels: channelsFor(kind, academy), data });

export async function tellPaymentReceived(tx: Db, p: EnrollmentPayments, paid: { ref: string; number: number; amountMinor: number; at: Date }): Promise<void> {
  await send(tx, p.academy, "payment_received", `pay:${paid.ref}`, await studentRecipients(tx, p.student.id), paid.at, {
    studentName: p.student.name, courseName: p.course.name, number: paid.number, instalmentCount: p.plan.length,
    amountMinor: paid.amountMinor, currency: p.academy.currency, paidOn: todayIn(p.academy.timeZone, paid.at),
  });
}

/** Once for each instalment while Safepay keeps trying, then once more, with a link to pay, when it has given up. */
export async function tellAutopayFailed(
  tx: Db, p: EnrollmentPayments, autopay: typeof autopays.$inferSelect, unpaid: { number: number; amountMinor: number }, willRetry: boolean, now: Date,
): Promise<void> {
  const key = `autopay:${autopay.id}:${willRetry ? `failed:${unpaid.number}` : "gave_up"}`;
  await send(tx, p.academy, "autopay_failed", key, await studentRecipients(tx, p.student.id), now, {
    studentName: p.student.name, courseName: p.course.name, number: unpaid.number, amountMinor: unpaid.amountMinor, currency: p.academy.currency,
    willRetry: willRetry ? 1 : 0, paymentUrl: willRetry ? null : appUrl(`/me/pay/${p.enrollment.id}`),
  });
}

export type PaymentProblem = "paid_twice" | "duplicate_stopped" | "wrong_amount" | "stop_unconfirmed" | "only_paused";

/** Something only the owner can put right, in Safepay's dashboard. `reference` is what to look for there. */
export async function tellOwnersOfProblem(
  tx: Db, p: EnrollmentPayments, problem: PaymentProblem, about: { reference: string; amountMinor: number; currency?: string }, now: Date,
): Promise<void> {
  const { reference, amountMinor, currency = p.academy.currency } = about;
  const money = formatMoney(amountMinor, currency);
  const who = p.student.name;
  const what = p.course.name;
  const text = {
    paid_twice: `Safepay took ${money} from ${who} for ${what}, but nothing was due for it. Refund payment ${reference} in your Safepay dashboard.`,
    duplicate_stopped: `${who} approved automatic payments for ${what} that weren't needed. We stopped them before anything was charged, so there is nothing to refund. In Safepay they are ${reference}.`,
    wrong_amount: `Safepay reports a payment of ${money} from ${who} for ${what} that doesn't match what we asked for, so it hasn't been counted. Look at payment ${reference} in your Safepay dashboard.`,
    stop_unconfirmed: `Safepay still hasn't stopped ${who}'s automatic payments for ${what}. Cancel subscription ${reference} in your Safepay dashboard, or their card may be charged ${money} again.`,
    only_paused: `${who}'s automatic payments for ${what} are stopped. They had been paused in Safepay, which can't cancel paused ones, so there they stay paused. Don't resume subscription ${reference} in your Safepay dashboard, or their card will be charged ${money} again.`,
  }[problem];
  await send(tx, p.academy, "owner_payment_problem", `problem:${problem}:${reference}`, await ownerRecipients(tx, p.academy.id), now, {
    problem, studentName: who, courseName: what, amountMinor, currency, reference, text,
  });
}

/**
 * Do something that asks Safepay. If it turns out that Safepay no longer accepts the academy's
 * keys, nobody can pay until the owner enters them again: tell them, at most once a day.
 */
export async function reportingRejectedKeys<T>(db: Db, academy: Academy, now: Date, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof SafepayError && e.keysRejected) {
      const reference = `${academy.id}:${todayIn(academy.timeZone, now)}`;
      await send(db, academy, "owner_payment_problem", `problem:keys_rejected:${reference}`, await ownerRecipients(db, academy.id), now, {
        problem: "keys_rejected", studentName: null, courseName: null, amountMinor: null, currency: academy.currency, reference,
        text: "Safepay no longer accepts your academy's keys, so students can't pay by card and new payments aren't being recorded. Enter your keys again in Settings.",
      });
    }
    throw e;
  }
}
