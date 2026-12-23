export type MessageKind =
  | "payment_request"
  | "finish_payment"
  | "payment_received"
  | "autopay_notice"
  | "autopay_failed"
  | "instalment_reminder"
  | "instalment_overdue"
  | "welcome"
  | "class_reminder"
  | "assignment_reminder"
  | "enroll_nudge"
  | "owner_new_paid"
  | "owner_overdue"
  | "owner_payment_problem"
  | "owner_weekly"
  | "verify_email"
  | "set_password"
  | "password_reset";

export type Channel = "email" | "whatsapp";

export type Recipient = {
  name: string;
  role: "student" | "owner" | "user";
  email: string | null;
  phone: string | null;
};

export type MessageJob = {
  key: string;
  kind: MessageKind;
  academyId: string;
  sendAt: string;
  to: Recipient[];
  channels: Channel[];
  data: Record<string, string | number | null>;
};

export type StudentContact = { name: string; email: string | null; phone: string | null; dateOfBirth: string | null };

const STUDENT_KINDS: MessageKind[] = [
  "payment_request", "finish_payment", "payment_received", "autopay_notice", "autopay_failed", "instalment_reminder", "instalment_overdue",
  "welcome", "class_reminder", "assignment_reminder", "enroll_nudge",
];

/**
 * Who receives a student-related message: the student, whatever their age. There are no parents
 * or guardians for now; whoever pays signs up as the student. Unreachable students get nothing.
 */
export function recipientsFor(kind: MessageKind, student: StudentContact): Recipient[] {
  if (!STUDENT_KINDS.includes(kind)) throw new Error(`${kind} is not a student message`);
  return studentAsRecipients(student);
}

/** The student as the one recipient, or nobody when they have no email or phone. */
export function studentAsRecipients(student: StudentContact): Recipient[] {
  if (!student.email && !student.phone) return [];
  return [{ name: student.name, role: "student", email: student.email, phone: student.phone }];
}

export function channelsFor(kind: MessageKind, academy: { whatsappEnabled: boolean }): Channel[] {
  return kind === "class_reminder" && academy.whatsappEnabled ? ["email", "whatsapp"] : ["email"];
}
