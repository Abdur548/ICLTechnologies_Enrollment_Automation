import { ageOn } from "./people";

export type MessageKind =
  | "details_link"
  | "payment_request"
  | "instalment_reminder"
  | "instalment_overdue"
  | "welcome"
  | "class_reminder"
  | "assignment_reminder"
  | "owner_new_paid"
  | "owner_overdue"
  | "owner_weekly"
  | "verify_email"
  | "set_password"
  | "password_reset";

export type Channel = "email" | "whatsapp";

export type Recipient = {
  name: string;
  role: "student" | "guardian" | "owner" | "lead" | "user";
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

export type RoutingContext = {
  student: StudentContact;
  guardians: Recipient[];
  classRemindersTo: "student_and_guardians" | "guardians_only";
  today: string;
};

const PAYER_KINDS: MessageKind[] = ["details_link", "payment_request", "instalment_reminder", "instalment_overdue"];
const LEARNING_KINDS: MessageKind[] = ["class_reminder", "assignment_reminder"];

function studentRecipient(s: StudentContact): Recipient | null {
  if (!s.email && !s.phone) return null;
  return { name: s.name, role: "student", email: s.email, phone: s.phone };
}

/** Who receives a student-related message (spec §3, "Who gets which message"). */
export function recipientsFor(kind: MessageKind, ctx: RoutingContext): Recipient[] {
  const student = studentRecipient(ctx.student);
  const isAdult = ctx.student.dateOfBirth === null || ageOn(ctx.student.dateOfBirth, ctx.today) >= 18;
  const withStudent = (include: boolean) => [...(include && student ? [student] : []), ...ctx.guardians];

  if (PAYER_KINDS.includes(kind)) return withStudent(isAdult);
  if (kind === "welcome") return withStudent(true);
  if (LEARNING_KINDS.includes(kind)) {
    if (ctx.classRemindersTo === "guardians_only" && ctx.guardians.length > 0) return [...ctx.guardians];
    return withStudent(true);
  }
  throw new Error(`${kind} is not a student message`);
}

export function channelsFor(kind: MessageKind, academy: { whatsappEnabled: boolean }): Channel[] {
  return kind === "class_reminder" && academy.whatsappEnabled ? ["email", "whatsapp"] : ["email"];
}
