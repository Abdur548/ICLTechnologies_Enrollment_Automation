import { and, count, eq, inArray } from "drizzle-orm";
import { DateTime } from "luxon";
import type { Db } from "@/db/client";
import { isUniqueViolation } from "@/db/errors";
import { academies, consents, courses, enrollments, instalments, students, users } from "@/db/schema";
import { generateInstalments } from "@/domain/instalments";
import { channelsFor } from "@/domain/messages";
import { normalizePhone, todayIn, type Country } from "@/domain/people";
import type { Actor } from "@/domain/permissions";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { enqueue } from "./outbox";
import { recordInstalmentPayment } from "./payments";
import { studentRecipients } from "./recipients";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The "Demo payment — no card needed" button: only with DEMO_PAYMENTS=1, and never in production. */
export function demoPaymentsEnabled(): boolean {
  return process.env.DEMO_PAYMENTS === "1" && process.env.NODE_ENV !== "production";
}

const alreadyEnrolled = () => new ValidationError("already_enrolled", "You're already enrolled in this course");
const badBirthday = () => new ValidationError("invalid_date_of_birth", "Enter your date of birth");
const isRealDay = (day: string) => ISO_DAY.test(day) && DateTime.fromISO(day, { zone: "UTC" }).isValid;

/** True for an id shaped like a UUID, so a mistyped link is "not found" rather than a database error. */
export const isUuid = (id: string) => UUID.test(id);

/** A student's own details, checked and tidied. A date of birth may be left out (null); one given must be a real past date. */
export function cleanDetails(
  input: { name: string; phone: string; dateOfBirth: string | null }, academy: { country: Country }, today: string,
): { name: string; phone: string; dateOfBirth: string | null } {
  const name = input.name.trim();
  if (!name) throw new ValidationError("name_required", "Enter your full name");
  const dateOfBirth = input.dateOfBirth?.trim() || null;
  if (dateOfBirth !== null && (!isRealDay(dateOfBirth) || dateOfBirth > today)) throw badBirthday();
  const phone = normalizePhone(input.phone.trim(), academy.country);
  if (!phone) throw new ValidationError("invalid_phone", "Enter a valid WhatsApp number");
  return { name, phone, dateOfBirth };
}

/**
 * A signed-in student enrolls themselves in one of their academy's open courses: their details are
 * saved, the enrollment, their agreement and the instalments are created, and then either
 * - "manual": the student is asked to pay and the owner marks the first payment as paid, or
 * - "demo": the first instalment is paid at once, as a successful card payment would be (local only).
 */
export async function enrollStudent(
  db: Db,
  actor: Actor,
  courseId: string,
  details: { name: string; dateOfBirth: string; phone: string },
  ctx: { ip: string; paymentMode: "demo" | "manual" },
  now: Date = new Date(),
): Promise<{ enrollmentId: string; enrolled: boolean; courseName: string; academyName: string }> {
  if (actor.role !== "student" || !actor.studentId || !actor.academyId) throw new ForbiddenError();
  if (ctx.paymentMode === "demo" && !demoPaymentsEnabled()) throw new ForbiddenError("Demo payments are switched off");
  const [account] = await db.select({ emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, actor.userId));
  if (!account?.emailVerifiedAt) throw new ValidationError("email_unverified", "Confirm your email first");

  if (!isUuid(courseId)) throw new NotFoundError();
  const [row] = await db
    .select({ course: courses, academy: academies })
    .from(courses)
    .innerJoin(academies, eq(academies.id, courses.academyId))
    .where(and(eq(courses.id, courseId), eq(courses.academyId, actor.academyId), eq(courses.active, true), eq(academies.active, true)));
  if (!row) throw new NotFoundError();
  const { course, academy } = row;

  const today = todayIn(academy.timeZone, now);
  const { name, phone, dateOfBirth } = cleanDetails(details, academy, today);
  if (!dateOfBirth) throw badBirthday();
  const plan = generateInstalments(course.paymentPlan, course.priceMinor, today);
  const studentId = actor.studentId;
  const names = { courseName: course.name, academyName: academy.name };

  try {
    return await db.transaction(async (tx) => {
      // Enrollments in one course are taken one at a time, so the checks below still hold at commit.
      await tx.select({ id: courses.id }).from(courses).where(eq(courses.id, course.id)).for("update");
      const [existing] = await tx
        .select({ id: enrollments.id })
        .from(enrollments)
        .where(and(eq(enrollments.studentId, studentId), eq(enrollments.courseId, course.id), inArray(enrollments.state, ["confirmed", "paid", "enrolled"])));
      if (existing) throw alreadyEnrolled();
      if (course.seatLimit != null) {
        const [taken] = await tx
          .select({ n: count() })
          .from(enrollments)
          .where(and(eq(enrollments.courseId, course.id), inArray(enrollments.state, ["paid", "enrolled"])));
        if (taken.n >= course.seatLimit) throw new ValidationError("course_full", "This course is full");
      }

      await tx.update(students).set({ name, dateOfBirth, phone }).where(eq(students.id, studentId));
      await tx.update(users).set({ name }).where(eq(users.id, actor.userId));
      const [enrollment] = await tx
        .insert(enrollments)
        .values({
          academyId: academy.id, courseId: course.id, studentId, state: "confirmed", confirmedAt: now,
        })
        .returning({ id: enrollments.id });
      await tx.insert(consents).values({
        academyId: academy.id, enrollmentId: enrollment.id, agreedByName: name, agreedByRole: "student",
        termsUrl: academy.termsUrl, agreedAt: now, ip: ctx.ip,
      });
      await tx.insert(instalments).values(plan.map((p) => ({ ...p, academyId: academy.id, enrollmentId: enrollment.id, status: "due" as const })));

      if (ctx.paymentMode === "demo") {
        const { enrolledNow } = await recordInstalmentPayment(
          tx, "payment_service", { enrollmentId: enrollment.id, number: 1, externalRef: `demo:${enrollment.id}:1` }, now,
        );
        return { enrollmentId: enrollment.id, enrolled: enrolledNow, ...names };
      }
      await enqueue(tx, {
        key: `enr:${enrollment.id}:payment_request`,
        kind: "payment_request",
        academyId: academy.id,
        sendAt: now.toISOString(),
        to: await studentRecipients(tx, studentId),
        channels: channelsFor("payment_request", academy),
        data: {
          studentName: name, courseName: course.name, amountMinor: plan[0].amountMinor, currency: academy.currency,
          dueDate: plan[0].dueDate, instalmentCount: plan.length, paymentUrl: null,
        },
      });
      return { enrollmentId: enrollment.id, enrolled: false, ...names };
    });
  } catch (e) {
    if (isUniqueViolation(e, "enrollments_student_course_active")) throw alreadyEnrolled();
    throw e;
  }
}
