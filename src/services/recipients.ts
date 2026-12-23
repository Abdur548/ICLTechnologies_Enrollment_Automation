import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { students, users } from "@/db/schema";
import { studentAsRecipients, type Recipient } from "@/domain/messages";
import { NotFoundError } from "./errors";

/** Who receives a student's messages: the student, at the contact details on their record. */
export async function studentRecipients(db: Db, studentId: string): Promise<Recipient[]> {
  const [student] = await db.select().from(students).where(eq(students.id, studentId));
  if (!student) throw new NotFoundError();
  return studentAsRecipients(student);
}

/** Who receives an academy's own messages: its owners. */
export async function ownerRecipients(db: Db, academyId: string): Promise<Recipient[]> {
  const owners = await db.select().from(users).where(and(eq(users.academyId, academyId), eq(users.role, "owner")));
  return owners.map((o) => ({ name: o.name, role: "owner", email: o.email, phone: null }));
}
