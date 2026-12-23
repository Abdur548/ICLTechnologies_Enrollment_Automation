import { sql } from "drizzle-orm";
import {
  bigserial, boolean, date, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { PaymentPlan } from "@/domain/instalments";
import type { ReminderSettings } from "@/domain/settings";
import type { MessageJob } from "@/domain/messages";
import type { EnrollmentState } from "@/domain/lifecycle";
import type { AutopayEnd, AutopayStatus } from "@/domain/autopay";
import type { SafepayEnv } from "@/services/safepay/config";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const day = (name: string) => date(name, { mode: "string" });

export const academies = pgTable("academies", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  timeZone: text("time_zone").notNull(),
  currency: text("currency").$type<"GBP" | "PKR" | "AED">().notNull(),
  country: text("country").$type<"GB" | "PK" | "AE">().notNull(),
  active: boolean("active").notNull().default(true),
  whatsappEnabled: boolean("whatsapp_enabled").notNull().default(false),
  termsUrl: text("terms_url"),
  createdAt: createdAt(),
});

export const students = pgTable("students", {
  id: id(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  name: text("name").notNull(),
  dateOfBirth: day("date_of_birth"),
  email: text("email"),
  phone: text("phone"),
  timeZone: text("time_zone"),
  createdAt: createdAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    academyId: uuid("academy_id").references(() => academies.id),
    role: text("role").$type<"admin" | "owner" | "teacher" | "student">().notNull(),
    name: text("name").notNull(),
    email: text("email"),
    studentId: uuid("student_id").references(() => students.id),
    passwordHash: text("password_hash"),
    emailVerifiedAt: ts("email_verified_at"),
    failedLogins: integer("failed_logins").notNull().default(0),
    lockedUntil: ts("locked_until"),
    createdAt: createdAt(),
  },
  // One account per email across the whole app (emails are stored lower-cased).
  (t) => [unique("users_email").on(t.email)],
);

export const courses = pgTable("courses", {
  id: id(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  name: text("name").notNull(),
  priceMinor: integer("price_minor").notNull(),
  startDate: day("start_date").notNull(),
  endDate: day("end_date").notNull(),
  seatLimit: integer("seat_limit"),
  paymentPlan: jsonb("payment_plan").$type<PaymentPlan>().notNull(),
  reminderSettings: jsonb("reminder_settings").$type<ReminderSettings>(),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const courseTeachers = pgTable(
  "course_teachers",
  {
    courseId: uuid("course_id").notNull().references(() => courses.id),
    userId: uuid("user_id").notNull().references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.userId] })],
);

export const classSessions = pgTable("class_sessions", {
  id: id(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  courseId: uuid("course_id").notNull().references(() => courses.id),
  startsAt: ts("starts_at").notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  joinUrl: text("join_url").notNull(),
  cancelled: boolean("cancelled").notNull().default(false),
  seriesId: uuid("series_id"),
  createdAt: createdAt(),
});

export const assignments = pgTable("assignments", {
  id: id(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  courseId: uuid("course_id").notNull().references(() => courses.id),
  title: text("title").notNull(),
  dueAt: ts("due_at").notNull(),
  submitUrl: text("submit_url"),
  createdAt: createdAt(),
});

export type EnrollmentStateValue = EnrollmentState;

export const enrollments = pgTable(
  "enrollments",
  {
    id: id(),
    academyId: uuid("academy_id").notNull().references(() => academies.id),
    courseId: uuid("course_id").references(() => courses.id),
    studentId: uuid("student_id").references(() => students.id),
    state: text("state").$type<EnrollmentStateValue>().notNull(),
    paused: boolean("paused").notNull().default(false),
    confirmedAt: ts("confirmed_at"),
    enrolledAt: ts("enrolled_at"),
    /** When we last asked Safepay about this enrollment's payments. */
    safepayCheckedAt: ts("safepay_checked_at"),
    createdAt: createdAt(),
  },
  // A student holds at most one live (confirmed, paid or enrolled) enrollment per course.
  (t) => [
    uniqueIndex("enrollments_student_course_active")
      .on(t.studentId, t.courseId)
      .where(sql`"state" in ('confirmed', 'paid', 'enrolled')`),
  ],
);

export const instalments = pgTable(
  "instalments",
  {
    id: id(),
    academyId: uuid("academy_id").notNull().references(() => academies.id),
    enrollmentId: uuid("enrollment_id").notNull().references(() => enrollments.id),
    number: integer("number").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    dueDate: day("due_date").notNull(),
    status: text("status").$type<"due" | "paid" | "waived">().notNull(),
    paidAt: ts("paid_at"),
    externalRef: text("external_ref").unique(),
    markedByUserId: uuid("marked_by_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [unique("instalments_enrollment_number").on(t.enrollmentId, t.number)],
);

export const consents = pgTable("consents", {
  id: id(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  enrollmentId: uuid("enrollment_id").notNull().references(() => enrollments.id),
  agreedByName: text("agreed_by_name").notNull(),
  agreedByRole: text("agreed_by_role").$type<"student">().notNull(),
  termsUrl: text("terms_url"),
  agreedAt: ts("agreed_at").notNull(),
  ip: text("ip").notNull(),
  /** The student's agreement to automatic charges, and the exact words they agreed to. */
  autopayAgreedAt: ts("autopay_agreed_at"),
  autopayText: text("autopay_text"),
});

/** The Safepay account an academy's payments go to. Both secrets are encrypted (src/services/secrets.ts). */
export const safepayAccounts = pgTable(
  "safepay_accounts",
  {
    academyId: uuid("academy_id").primaryKey().references(() => academies.id),
    environment: text("environment").$type<SafepayEnv>().notNull(),
    publicKey: text("public_key").notNull(),
    secretKey: text("secret_key").notNull(),
    webhookSecret: text("webhook_secret"),
    connectedAt: ts("connected_at").notNull(),
  },
  // A notification is matched to its academy by this key.
  (t) => [unique("safepay_accounts_public_key").on(t.publicKey)],
);

/** Automatic payments: one row for each approval a student was asked for. Its id is the reference Safepay keeps. */
export const autopays = pgTable(
  "autopays",
  {
    id: id(),
    academyId: uuid("academy_id").notNull().references(() => academies.id),
    enrollmentId: uuid("enrollment_id").notNull().references(() => enrollments.id),
    planId: text("plan_id").notNull(),
    /** Null until the student has approved. */
    subscriptionId: text("subscription_id"),
    firstNumber: integer("first_number").notNull(),
    count: integer("count").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    trialDays: integer("trial_days").notNull(),
    status: text("status").$type<AutopayStatus>().notNull(),
    endReason: text("end_reason").$type<AutopayEnd>(),
    /** The subscription's status in Safepay's own words. While we wait for an approval: null, unless its first charge is on its way. */
    safepayStatus: text("safepay_status"),
    lastFailure: text("last_failure"),
    nextChargeOn: day("next_charge_on"),
    /** When the student was last sent to Safepay's page. */
    openedAt: ts("opened_at").notNull(),
    stopRequestedAt: ts("stop_requested_at"),
    endedAt: ts("ended_at"),
    createdAt: createdAt(),
  },
  // Never two live approvals for one enrollment: that would charge the student twice.
  (t) => [
    unique("autopays_plan").on(t.planId),
    unique("autopays_subscription").on(t.subscriptionId),
    uniqueIndex("autopays_enrollment_live").on(t.enrollmentId).where(sql`"status" <> 'ended'`),
  ],
);

/** Every Safepay payment, once: one-off payments (track_…) and automatic charges (txn_…). */
export const safepayPayments = pgTable(
  "safepay_payments",
  {
    ref: text("ref").primaryKey(),
    academyId: uuid("academy_id").notNull().references(() => academies.id),
    enrollmentId: uuid("enrollment_id").notNull().references(() => enrollments.id),
    /** Null for a one-off payment. */
    autopayId: uuid("autopay_id").references(() => autopays.id),
    /** The instalment it is for. Null for an automatic charge that settled none. */
    number: integer("number"),
    amountMinor: integer("amount_minor").notNull(),
    status: text("status").$type<"open" | "applied" | "extra" | "mismatch" | "abandoned">().notNull(),
    openedAt: ts("opened_at").notNull(),
    paidAt: ts("paid_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("safepay_payments_open").on(t.enrollmentId, t.number).where(sql`"status" = 'open'`)],
);

export const outbox = pgTable("outbox", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  academyId: uuid("academy_id").notNull().references(() => academies.id),
  key: text("key").notNull().unique(),
  job: jsonb("job").$type<MessageJob>().notNull(),
  createdAt: createdAt(),
});

export const messageLog = pgTable(
  "message_log",
  {
    id: id(),
    academyId: uuid("academy_id").references(() => academies.id),
    key: text("key").notNull(),
    channel: text("channel").$type<"email" | "whatsapp">().notNull(),
    status: text("status").$type<"sent" | "failed">().notNull(),
    at: ts("at").notNull(),
  },
  (t) => [unique("message_log_key_channel").on(t.key, t.channel)],
);

export type LinkPurpose = "verify_email" | "set_password" | "password_reset" | "login";

/** One-time links (confirm email, set or reset a password). Only the token's hash is stored. */
export const loginTokens = pgTable("login_tokens", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id),
  purpose: text("purpose").$type<LinkPurpose>().notNull().default("login"),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: createdAt(),
});

export const sessions = pgTable("sessions", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
});
