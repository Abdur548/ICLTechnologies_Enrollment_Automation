import { describe, expect, test } from "vitest";
import { channelsFor, recipientsFor, type Recipient } from "@/domain/messages";

const guardian: Recipient = { name: "Sara Khan", role: "guardian", email: "sara@example.com", phone: "+923001234567" };
const child = { name: "Ali Khan", email: null, phone: null, dateOfBirth: "2014-05-01" };
const base = { guardians: [guardian], classRemindersTo: "student_and_guardians" as const, today: "2027-01-10" };

describe("recipientsFor", () => {
  test("payment messages for a child go to the guardian only", () => {
    expect(recipientsFor("payment_request", { ...base, student: child })).toEqual([guardian]);
  });
  test("a child with an email still doesn't get payment messages", () => {
    expect(recipientsFor("instalment_overdue", { ...base, student: { ...child, email: "ali@example.com" } }).map((r) => r.role)).toEqual(["guardian"]);
  });
  test("guardians_only sends class reminders to the guardian", () => {
    expect(
      recipientsFor("class_reminder", { ...base, classRemindersTo: "guardians_only", student: { ...child, email: "ali@example.com" } }).map((r) => r.role),
    ).toEqual(["guardian"]);
  });
  test("class reminders go to a reachable student and copy the guardian", () => {
    expect(recipientsFor("class_reminder", { ...base, student: { ...child, email: "ali@example.com" } }).map((r) => r.role)).toEqual(["student", "guardian"]);
  });
  test("a student with no email or phone is left out", () => {
    expect(recipientsFor("welcome", { ...base, student: child }).map((r) => r.role)).toEqual(["guardian"]);
  });
  test("an adult with no guardian gets payment messages", () => {
    expect(
      recipientsFor("payment_request", { ...base, guardians: [], student: { name: "Adult", email: "a@example.com", phone: null, dateOfBirth: "2000-01-01" } }).map((r) => r.role),
    ).toEqual(["student"]);
  });
  test("an adult with no guardian still gets class reminders under guardians_only", () => {
    expect(
      recipientsFor("class_reminder", {
        ...base, guardians: [], classRemindersTo: "guardians_only",
        student: { name: "Adult", email: "a@example.com", phone: null, dateOfBirth: "2000-01-01" },
      }).map((r) => r.role),
    ).toEqual(["student"]);
  });
  test("an adult student also gets payment messages alongside a guardian", () => {
    expect(
      recipientsFor("payment_request", { ...base, student: { name: "Adult", email: "a@example.com", phone: null, dateOfBirth: "2000-01-01" } }).map((r) => r.role),
    ).toEqual(["student", "guardian"]);
  });
});

describe("channelsFor", () => {
  test("WhatsApp only for class reminders when enabled", () => {
    expect(channelsFor("class_reminder", { whatsappEnabled: true })).toEqual(["email", "whatsapp"]);
    expect(channelsFor("class_reminder", { whatsappEnabled: false })).toEqual(["email"]);
    expect(channelsFor("assignment_reminder", { whatsappEnabled: true })).toEqual(["email"]);
  });
});
