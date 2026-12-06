import type { Db } from "@/db/client";
import { confirmEnrollment, createLead, submitDetails } from "@/services/leads";
import type { Seed } from "./fixtures";

export const tokenOf = (formUrl: string) => formUrl.split("/f/")[1];

/** A lead taken through details and confirmation for s.course, with a 12-year-old and one guardian. */
export async function confirmedEnrollment(db: Db, s: Seed, now: Date, opts: { courseId?: string; studentName?: string; studentEmail?: string } = {}) {
  const { enrollmentId, formUrl } = await createLead(db, s.owner, s.academy.id, { name: "Sara Khan", email: "sara@example.com" }, "manual", now);
  const token = tokenOf(formUrl);
  await submitDetails(db, token, {
    courseId: opts.courseId ?? s.course.id,
    filledBy: "guardian",
    student: { name: opts.studentName ?? "Ali Khan", dateOfBirth: "2015-04-01", email: opts.studentEmail ?? null },
    guardians: [{ name: "Sara Khan", email: "sara@example.com", phone: "07911 123456", relationship: "mother" }],
  }, now);
  await confirmEnrollment(db, token, { agreedByName: "Sara Khan", agreedByRole: "guardian", ip: "127.0.0.1" }, now);
  return { enrollmentId, token };
}
