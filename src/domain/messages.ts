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
  | "login_link";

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
