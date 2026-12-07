import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { students } from "@/db/schema";
import { studentAsRecipients, type Recipient } from "@/domain/messages";
import { NotFoundError } from "./errors";

/** Who receives a student's messages: the student, at the contact details on their record. */
export async function studentRecipients(db: Db, studentId: string): Promise<Recipient[]> {
  const [student] = await db.select().from(students).where(eq(students.id, studentId));
  if (!student) throw new NotFoundError();
  return studentAsRecipients(student);
}
