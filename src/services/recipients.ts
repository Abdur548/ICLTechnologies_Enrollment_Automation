import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { students } from "@/db/schema";
import type { Recipient } from "@/domain/messages";
import { NotFoundError } from "./errors";

/**
 * Who receives a student's messages: the student, at the contact details on their record.
 * There are no parents or guardians for now; whoever pays signs up as the student.
 */
export async function studentRecipients(db: Db, studentId: string): Promise<Recipient[]> {
  const [student] = await db.select().from(students).where(eq(students.id, studentId));
  if (!student) throw new NotFoundError();
  if (!student.email && !student.phone) return [];
  return [{ name: student.name, role: "student", email: student.email, phone: student.phone }];
}
