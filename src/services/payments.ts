import { and, eq, gt, ne } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, autopays, courses, enrollments, instalments, students } from "@/db/schema";
import { dueFromFirstPayment } from "@/domain/instalments";
import { nextState } from "@/domain/lifecycle";
import { channelsFor } from "@/domain/messages";
import { todayIn } from "@/domain/people";
import { can, type Action, type Actor } from "@/domain/permissions";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { enqueue } from "./outbox";
import { ownerRecipients, studentRecipients } from "./recipients";
import { appUrl } from "./tokens";

/** "safepay": our own check of Safepay's API, the only one that may record a card payment there. */
type PaymentActor = Actor | "payment_service" | "safepay";

/** Load an enrollment the caller may act on: another academy's is not found, a missing permission is forbidden. */
async function loadEnrollmentFor(db: Db, by: PaymentActor, enrollmentId: string, action: Action) {
  const [row] = await db
    .select({ enrollment: enrollments, academy: academies })
    .from(enrollments)
    .innerJoin(academies, eq(academies.id, enrollments.academyId))
    .where(eq(enrollments.id, enrollmentId));
  if (!row) throw new NotFoundError();
  if (typeof by !== "string") {
    if (by.role !== "admin" && by.academyId !== row.academy.id) throw new NotFoundError();
    if (!can(by, action, { academyId: row.academy.id })) throw new ForbiddenError();
  }
  return row;
}

/** Whatever else wants to change this enrollment's payments waits until this transaction is done. */
export async function lockEnrollment(tx: Db, enrollmentId: string): Promise<void> {
  await tx.select({ id: enrollments.id }).from(enrollments).where(eq(enrollments.id, enrollmentId)).for("update");
}

/**
 * confirmed → paid → enrolled, the later instalments dated from the first payment, and the welcome
 * and owner messages. The student already has their own login.
 */
async function enroll(tx: Db, enrollment: typeof enrollments.$inferSelect, academy: typeof academies.$inferSelect, now: Date) {
  const state = nextState(nextState(enrollment.state, "first_payment"), "enroll");
  const [moved] = await tx
    .update(enrollments)
    .set({ state, enrolledAt: now })
    .where(and(eq(enrollments.id, enrollment.id), eq(enrollments.state, "confirmed")))
    .returning({ id: enrollments.id });
  if (!moved) return false;

  // The schedule starts from the first payment: the later instalments fall due a month apart from today.
  const paidOn = todayIn(academy.timeZone, now);
  const later = await tx
    .select({ id: instalments.id, number: instalments.number })
    .from(instalments)
    .where(and(eq(instalments.enrollmentId, enrollment.id), gt(instalments.number, 1), eq(instalments.status, "due")));
  for (const inst of later) {
    await tx.update(instalments).set({ dueDate: dueFromFirstPayment(paidOn, inst.number) }).where(eq(instalments.id, inst.id));
  }

  const studentId = enrollment.studentId!;
  const [student] = await tx.select().from(students).where(eq(students.id, studentId));
  const [course] = await tx.select().from(courses).where(eq(courses.id, enrollment.courseId!));

  // The student's dashboard. A signed-out student is sent to sign in first, then lands there.
  const portalUrl = appUrl("/me");
  await enqueue(tx, {
    key: `enr:${enrollment.id}:welcome`,
    kind: "welcome",
    academyId: academy.id,
    sendAt: now.toISOString(),
    to: await studentRecipients(tx, studentId),
    channels: channelsFor("welcome", academy),
    data: { studentName: student.name, courseName: course.name, academyName: academy.name, portalUrl },
  });
  await enqueue(tx, {
    key: `enr:${enrollment.id}:owner_new_paid`,
    kind: "owner_new_paid",
    academyId: academy.id,
    sendAt: now.toISOString(),
    to: await ownerRecipients(tx, academy.id),
    channels: channelsFor("owner_new_paid", academy),
    data: { studentName: student.name, courseName: course.name },
  });
  return true;
}

export const checkoutOpen = () => new ValidationError("checkout_open", "The student is setting up this payment right now. Try again in a minute.");

/** Nobody else takes an instalment that Safepay may still charge, or that the student is arranging with Safepay right now. */
async function refuseIfAutomatic(tx: Db, enrollmentId: string, number: number): Promise<void> {
  const [live] = await tx.select().from(autopays).where(and(eq(autopays.enrollmentId, enrollmentId), ne(autopays.status, "ended")));
  if (!live || number < live.firstNumber || number >= live.firstNumber + live.count) return;
  if (live.status === "awaiting_approval") throw checkoutOpen();
  throw new ValidationError("autopay_covers", "Automatic payments cover this instalment. Stop them first.");
}

async function settle(
  db: Db, by: PaymentActor, input: { enrollmentId: string; number: number; externalRef?: string | null }, status: "paid" | "waived", now: Date,
): Promise<{ alreadyPaid: boolean; enrolledNow: boolean }> {
  const { enrollment, academy } = await loadEnrollmentFor(db, by, input.enrollmentId, "payments.mark");
  const unchanged = { alreadyPaid: true, enrolledNow: false };
  return db.transaction(async (tx) => {
    await lockEnrollment(tx, enrollment.id);
    if (input.externalRef) {
      const [seen] = await tx.select({ id: instalments.id }).from(instalments).where(eq(instalments.externalRef, input.externalRef));
      if (seen) return unchanged;
    }
    const [inst] = await tx
      .select()
      .from(instalments)
      .where(and(eq(instalments.enrollmentId, enrollment.id), eq(instalments.number, input.number)));
    if (!inst) throw new NotFoundError("No such instalment");
    if (inst.status !== "due") return unchanged;
    if (by !== "safepay") await refuseIfAutomatic(tx, enrollment.id, input.number);
    await tx
      .update(instalments)
      .set({
        status, paidAt: now, externalRef: input.externalRef ?? null,
        markedByUserId: typeof by === "string" ? null : by.userId,
      })
      .where(eq(instalments.id, inst.id));
    const enrolledNow = input.number === 1 && enrollment.state === "confirmed" ? await enroll(tx, enrollment, academy, now) : false;
    return { alreadyPaid: false, enrolledNow };
  });
}

/**
 * Record that an instalment was paid, by an owner pressing "Mark as paid" or by a payment service.
 * Safe to call twice: a paid instalment or a repeated payment reference changes nothing.
 */
export function recordInstalmentPayment(
  db: Db, by: PaymentActor, input: { enrollmentId: string; number: number; externalRef?: string | null }, now: Date = new Date(),
) {
  return settle(db, by, input, "paid", now);
}

/** The owner decides an instalment need not be paid. Waiving the first one enrolls the student. */
export function waiveInstalment(db: Db, actor: Actor, enrollmentId: string, number: number, now: Date = new Date()) {
  return settle(db, actor, { enrollmentId, number }, "waived", now);
}

export async function setPaused(db: Db, actor: Actor, enrollmentId: string, paused: boolean): Promise<void> {
  const { enrollment } = await loadEnrollmentFor(db, actor, enrollmentId, "student.pause");
  await db.update(enrollments).set({ paused }).where(eq(enrollments.id, enrollment.id));
}

export { loadEnrollmentFor };
