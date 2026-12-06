import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { academies, consents, courses, enrollments, guardians, instalments, students } from "@/db/schema";
import { parseLeadsCsv, type LineError } from "@/domain/csv";
import { generateInstalments } from "@/domain/instalments";
import { nextState } from "@/domain/lifecycle";
import { channelsFor, recipientsFor, type Recipient } from "@/domain/messages";
import { ageOn, normalizePhone, todayIn } from "@/domain/people";
import { can, type Actor } from "@/domain/permissions";
import { academyOf, loadAcademy } from "./access";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { enqueue } from "./outbox";
import { randomUUID } from "node:crypto";
import { formToken, formUrl as formLink, hashToken } from "./tokens";

const FORM_DAYS = 30;
type Source = "manual" | "import" | "public_link";
type Academy = typeof academies.$inferSelect;

export async function createLead(
  db: Db, actor: Actor | null, academyId: string, input: { name: string; email?: string | null; phone?: string | null }, source: Source, now: Date = new Date(),
): Promise<{ enrollmentId: string; formUrl: string }> {
  if (actor ? !can(actor, "lead.create", { academyId }) : source !== "public_link") throw new ForbiddenError();
  const academy = await loadAcademy(db, academyId);
  if (!academy.active) throw new NotFoundError();
  const name = input.name.trim();
  const email = input.email?.trim().toLowerCase() || null;
  const phone = input.phone ? normalizePhone(input.phone, academy.country) : null;
  if (!name) throw new ValidationError("name_required");
  if (input.phone && !phone) throw new ValidationError("invalid_phone");
  if (!email && !phone) throw new ValidationError("contact_required", "Needs an email or a phone number");

  const id = randomUUID();
  const { token, hash } = formToken(id, 1);
  const formUrl = formLink(token);
  return db.transaction(async (tx) => {
    const [e] = await tx
      .insert(enrollments)
      .values({
        id, academyId, state: "lead", source, leadName: name, leadEmail: email, leadPhone: phone,
        formTokenHash: hash, formTokenExpiresAt: new Date(now.getTime() + FORM_DAYS * 86_400_000),
      })
      .returning({ id: enrollments.id });
    await enqueue(tx, {
      key: `lead:${e.id}:details_link`,
      kind: "details_link",
      academyId,
      sendAt: now.toISOString(),
      to: [{ name, role: "lead", email, phone }],
      channels: channelsFor("details_link", academy),
      data: { formUrl, academyName: academy.name, leadName: name },
    });
    return { enrollmentId: e.id, formUrl };
  });
}

export async function importLeads(db: Db, actor: Actor, csvText: string, now: Date = new Date()): Promise<{ created: number; errors: LineError[] }> {
  const academyId = academyOf(actor);
  if (!can(actor, "lead.create", { academyId })) throw new ForbiddenError();
  const academy = await loadAcademy(db, academyId);
  const { rows, errors } = parseLeadsCsv(csvText, academy.country);
  for (const row of rows) await createLead(db, actor, academyId, row, "import", now);
  return { created: rows.length, errors };
}

async function loadByToken(db: Db, token: string, now: Date) {
  const [row] = await db
    .select({ enrollment: enrollments, academy: academies })
    .from(enrollments)
    .innerJoin(academies, eq(academies.id, enrollments.academyId))
    .where(eq(enrollments.formTokenHash, hashToken(token)));
  if (!row || !row.academy.active || !row.enrollment.formTokenExpiresAt || row.enrollment.formTokenExpiresAt <= now) return null;
  return row;
}

export async function getForm(db: Db, token: string, now: Date = new Date()) {
  const row = await loadByToken(db, token, now);
  if (!row) return null;
  const { enrollment, academy } = row;
  const activeCourses = await db
    .select()
    .from(courses)
    .where(and(eq(courses.academyId, academy.id), eq(courses.active, true)))
    .orderBy(courses.startDate, courses.name);
  const student = enrollment.studentId ? (await db.select().from(students).where(eq(students.id, enrollment.studentId)))[0] : null;
  const family = student ? await db.select().from(guardians).where(eq(guardians.studentId, student.id)) : [];
  const plan = enrollment.state === "confirmed" || enrollment.state === "paid" || enrollment.state === "enrolled"
    ? await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollment.id)).orderBy(instalments.number)
    : [];
  return {
    academy,
    courses: activeCourses,
    lead: { name: enrollment.leadName, email: enrollment.leadEmail, phone: enrollment.leadPhone },
    state: enrollment.state,
    courseId: enrollment.courseId,
    student,
    guardians: family,
    instalments: plan,
  };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optional = z.string().trim().optional().nullable().transform((v) => v || null);

export const detailsSchema = z.object({
  courseId: z.string().uuid(),
  filledBy: z.enum(["student", "guardian"]),
  student: z.object({
    name: z.string().trim().min(1),
    dateOfBirth: date,
    email: optional,
    phone: optional,
    timeZone: optional,
  }),
  guardians: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        email: z.string().trim().toLowerCase().pipe(z.email()),
        phone: optional,
        relationship: z.string().trim().min(1),
      }),
    )
    .max(2),
});

export type DetailsInput = z.input<typeof detailsSchema>;

async function seatsTaken(db: Db, courseId: string, exceptEnrollmentId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(enrollments)
    .where(and(eq(enrollments.courseId, courseId), inArray(enrollments.state, ["paid", "enrolled"]), ne(enrollments.id, exceptEnrollmentId)));
  return r.n;
}

async function checkSeat(db: Db, course: typeof courses.$inferSelect, enrollmentId: string) {
  if (course.seatLimit != null && (await seatsTaken(db, course.id, enrollmentId)) >= course.seatLimit) {
    throw new ValidationError("course_full", "This course is full");
  }
}

function phoneOrThrow(raw: string | null, academy: Academy): string | null {
  if (!raw) return null;
  const phone = normalizePhone(raw, academy.country);
  if (!phone) throw new ValidationError("invalid_phone", `Not a valid phone number: ${raw}`);
  return phone;
}

/**
 * An existing student this unauthenticated form may safely link to: same name and birth date, and
 * the form adds nobody new. Every guardian email given must already be one of that student's
 * guardians, and a student email, if given, must be theirs. A form that would add a contact
 * gets a fresh student record instead, so nobody can attach themselves to someone else's child.
 * A linked record is never changed by the form.
 */
async function reusableStudent(
  db: Db, academyId: string, s: { name: string; dateOfBirth: string; email: string | null }, guardianEmails: string[],
) {
  if (guardianEmails.length === 0 && !s.email) return null;
  const candidates = await db
    .select()
    .from(students)
    .where(and(eq(students.academyId, academyId), eq(sql`lower(${students.name})`, s.name.toLowerCase()), eq(students.dateOfBirth, s.dateOfBirth)));
  for (const c of candidates) {
    if (s.email && s.email !== c.email) continue;
    const known = new Set((await db.select({ email: guardians.email }).from(guardians).where(eq(guardians.studentId, c.id))).map((g) => g.email));
    if (guardianEmails.every((e) => known.has(e))) return c;
  }
  return null;
}

/** True when no other enrollment points at this student, so this form owns the record. */
async function ownsStudent(db: Db, studentId: string, enrollmentId: string): Promise<boolean> {
  const [r] = await db.select({ n: count() }).from(enrollments).where(and(eq(enrollments.studentId, studentId), ne(enrollments.id, enrollmentId)));
  return r.n === 0;
}

export async function submitDetails(db: Db, token: string, raw: DetailsInput, now: Date = new Date()): Promise<void> {
  const row = await loadByToken(db, token, now);
  if (!row) throw new NotFoundError();
  const { enrollment, academy } = row;
  const parsed = detailsSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError("invalid_details", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const input = parsed.data;
  const newState = nextState(enrollment.state, "submit_details");

  const [course] = await db.select().from(courses).where(and(eq(courses.id, input.courseId), eq(courses.academyId, academy.id), eq(courses.active, true)));
  if (!course) throw new ValidationError("invalid_course", "Choose one of this academy's courses");
  const today = todayIn(academy.timeZone, now);
  if (input.student.dateOfBirth > today) throw new ValidationError("invalid_date_of_birth");
  if (ageOn(input.student.dateOfBirth, today) < 18 && input.guardians.length === 0) {
    throw new ValidationError("guardian_required", "Students under 18 need a parent or guardian");
  }
  if (input.guardians.length === 0 && !input.student.email && !input.student.phone) {
    throw new ValidationError("contact_required", "Please give the student's email or phone so we can reach them");
  }
  await checkSeat(db, course, enrollment.id);

  const studentFields = {
    name: input.student.name,
    dateOfBirth: input.student.dateOfBirth,
    email: input.student.email?.toLowerCase() ?? null,
    phone: phoneOrThrow(input.student.phone, academy),
    timeZone: input.student.timeZone,
  };
  const family = input.guardians.map((g) => ({ ...g, phone: phoneOrThrow(g.phone, academy) }));

  await db.transaction(async (tx) => {
    const writeGuardians = async (id: string) => {
      await tx.delete(guardians).where(eq(guardians.studentId, id));
      if (family.length) await tx.insert(guardians).values(family.map((g) => ({ ...g, academyId: academy.id, studentId: id })));
    };
    let studentId: string;
    if (enrollment.studentId && (await ownsStudent(tx, enrollment.studentId, enrollment.id))) {
      // Correcting this form's own record.
      studentId = enrollment.studentId;
      await tx.update(students).set(studentFields).where(eq(students.id, studentId));
      await writeGuardians(studentId);
    } else {
      const reuse = await reusableStudent(tx, academy.id, studentFields, family.map((g) => g.email));
      if (reuse) {
        studentId = reuse.id;
      } else {
        studentId = (await tx.insert(students).values({ ...studentFields, academyId: academy.id }).returning({ id: students.id }))[0].id;
        await writeGuardians(studentId);
      }
    }
    const [moved] = await tx
      .update(enrollments)
      .set({ state: newState, courseId: course.id, studentId })
      .where(and(eq(enrollments.id, enrollment.id), eq(enrollments.state, enrollment.state)))
      .returning({ id: enrollments.id });
    if (!moved) throw new ValidationError("already_confirmed", "This enrollment has already been confirmed");
  });
}

/** Recipients for a student's messages: the student and their guardians, routed per spec §3. */
export async function studentRecipients(db: Db, academy: Academy, studentId: string, kind: Parameters<typeof recipientsFor>[0], today: string): Promise<Recipient[]> {
  const [student] = await db.select().from(students).where(eq(students.id, studentId));
  const family = await db.select().from(guardians).where(eq(guardians.studentId, studentId));
  return recipientsFor(kind, {
    student,
    guardians: family.map((g) => ({ name: g.name, role: "guardian" as const, email: g.email, phone: g.phone })),
    classRemindersTo: academy.classRemindersTo,
    today,
  });
}

export async function confirmEnrollment(
  db: Db, token: string, input: { agreedByName: string; agreedByRole: "student" | "guardian"; ip: string }, now: Date = new Date(),
): Promise<void> {
  const row = await loadByToken(db, token, now);
  if (!row) throw new NotFoundError();
  const { enrollment, academy } = row;
  const newState = nextState(enrollment.state, "confirm");
  if (!input.agreedByName.trim()) throw new ValidationError("name_required");
  const [course] = await db.select().from(courses).where(eq(courses.id, enrollment.courseId!));
  await checkSeat(db, course, enrollment.id);
  const today = todayIn(academy.timeZone, now);
  const plan = generateInstalments(course.paymentPlan, course.priceMinor, today);

  await db.transaction(async (tx) => {
    const [moved] = await tx
      .update(enrollments)
      .set({ state: newState, confirmedAt: now })
      .where(and(eq(enrollments.id, enrollment.id), eq(enrollments.state, enrollment.state)))
      .returning({ id: enrollments.id });
    if (!moved) throw new ValidationError("already_confirmed");
    await tx.insert(consents).values({
      academyId: academy.id, enrollmentId: enrollment.id, agreedByName: input.agreedByName.trim(), agreedByRole: input.agreedByRole,
      termsUrl: academy.termsUrl, agreedAt: now, ip: input.ip,
    });
    await tx.insert(instalments).values(plan.map((p) => ({ ...p, academyId: academy.id, enrollmentId: enrollment.id, status: "due" as const })));
    const [student] = await tx.select().from(students).where(eq(students.id, enrollment.studentId!));
    await enqueue(tx, {
      key: `enr:${enrollment.id}:payment_request`,
      kind: "payment_request",
      academyId: academy.id,
      sendAt: now.toISOString(),
      to: await studentRecipients(tx, academy, enrollment.studentId!, "payment_request", today),
      channels: channelsFor("payment_request", academy),
      data: {
        studentName: student.name, courseName: course.name, amountMinor: plan[0].amountMinor, currency: academy.currency,
        dueDate: plan[0].dueDate, instalmentCount: plan.length, paymentUrl: null,
      },
    });
  });
}
