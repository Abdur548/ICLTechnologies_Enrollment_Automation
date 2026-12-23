import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { autopays } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { checkoutOpen, loadEnrollmentFor, lockEnrollment, recordInstalmentPayment, waiveInstalment } from "../payments";
import { closeCheckout } from "./checkout";
import { SafepayError } from "./client";
import { loadPayments } from "./load";
import { checkPayments } from "./sync";

/** What the owner can do about one student's card payments. */

/**
 * Stop a student's automatic payments. `stopped` is false until Safepay has confirmed it. Until
 * then their instalments stay covered, and the regular check keeps trying.
 */
export async function stopAutopay(db: Db, actor: Actor, enrollmentId: string, now: Date = new Date()): Promise<{ stopped: boolean }> {
  const { enrollment } = await loadEnrollmentFor(db, actor, enrollmentId, "payments.mark");
  const theirs = eq(autopays.enrollmentId, enrollment.id);
  await db.transaction(async (tx) => {
    // Without the lock, a check that is under way could write what it knew before over this.
    await lockEnrollment(tx, enrollment.id);
    await tx.update(autopays).set({ status: "stopping", endReason: "stopped", stopRequestedAt: now })
      .where(and(theirs, inArray(autopays.status, ["active", "failing"])));
  });
  await checkPayments(db, enrollment.id, now).catch((e: unknown) => {
    if (!(e instanceof SafepayError)) throw e;
    console.error(e);
  });
  const [unconfirmed] = await db.select({ id: autopays.id }).from(autopays).where(and(theirs, eq(autopays.status, "stopping")));
  return { stopped: !unconfirmed };
}

/**
 * Take an instalment by hand: paid in cash or by transfer, or waived. If the student has one of
 * Safepay's pages open, what they did there is recorded first, and an unfinished approval is closed.
 */
export async function payByHand(
  db: Db, actor: Actor, input: { enrollmentId: string; number: number; how: "paid" | "waived" }, now: Date = new Date(),
): Promise<{ alreadyPaid: boolean; enrolledNow: boolean }> {
  const { enrollmentId, number, how } = input;
  await loadEnrollmentFor(db, actor, enrollmentId, "payments.mark");
  const { payments, autopays: approvals } = await loadPayments(db, enrollmentId);
  const unfinished = payments.some((x) => x.status === "open") || approvals.some((a) => a.status === "awaiting_approval");
  if (unfinished && !(await closeCheckout(db, enrollmentId, now))) throw checkoutOpen();
  return how === "paid"
    ? recordInstalmentPayment(db, actor, { enrollmentId, number }, now)
    : waiveInstalment(db, actor, enrollmentId, number, now);
}
