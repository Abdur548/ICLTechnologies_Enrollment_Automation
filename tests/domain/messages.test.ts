import { describe, expect, test } from "vitest";
import { channelsFor, recipientsFor, type MessageKind } from "@/domain/messages";

const ali = { name: "Ali", email: "ali@x.test", phone: null, dateOfBirth: "2015-01-01" };
const studentKinds: MessageKind[] = [
  "payment_request", "payment_received", "finish_payment", "autopay_notice", "autopay_failed", "instalment_reminder", "instalment_overdue",
  "welcome", "class_reminder", "assignment_reminder", "enroll_nudge",
];

describe("recipientsFor", () => {
  test.each(studentKinds)("%s goes to the student alone, even under 18", (kind) => {
    expect(recipientsFor(kind, ali)).toEqual([{ name: "Ali", role: "student", email: "ali@x.test", phone: null }]);
  });
  test("a student with no email or phone gets nothing", () => {
    expect(recipientsFor("class_reminder", { ...ali, email: null })).toEqual([]);
  });
  test("a phone alone is enough", () => {
    expect(recipientsFor("class_reminder", { ...ali, email: null, phone: "+447911123456" }).map((r) => r.phone)).toEqual(["+447911123456"]);
  });
  test("staff and account messages are not student messages", () => {
    expect(() => recipientsFor("owner_weekly", ali)).toThrow();
  });
});

describe("channelsFor", () => {
  test("WhatsApp only for class reminders when enabled", () => {
    expect(channelsFor("class_reminder", { whatsappEnabled: true })).toEqual(["email", "whatsapp"]);
    expect(channelsFor("class_reminder", { whatsappEnabled: false })).toEqual(["email"]);
    expect(channelsFor("assignment_reminder", { whatsappEnabled: true })).toEqual(["email"]);
    expect(channelsFor("enroll_nudge", { whatsappEnabled: true })).toEqual(["email"]);
  });
});
