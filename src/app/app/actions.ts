"use server";

import { redirect } from "next/navigation";
import { act, devLink, optStr, str, withParam } from "@/lib/actions";
import { requireStaff } from "@/lib/staff";
import { localInputToUtc, parseMinutesList, parseMoney } from "@/domain/format";
import type { PaymentPlan } from "@/domain/instalments";
import { ValidationError } from "@/services/errors";
import { createCourse, inviteTeacher, updateCourse } from "@/services/courses";
import { addAssignment, addSession, addSessionSeries, cancelSession, moveSession } from "@/services/schedule";
import { updateAcademySettings } from "@/services/academies";
import { setPaused } from "@/services/payments";
import { connectSafepay, disconnectSafepay } from "@/services/safepay/connection";
import { payByHand, stopAutopay } from "@/services/safepay/controls";

function money(fd: FormData, name: string): number {
  const v = parseMoney(str(fd, name));
  if (v === null) throw new ValidationError("invalid_amount", "Enter an amount like 300 or 300.50");
  return v;
}

function plan(fd: FormData): PaymentPlan {
  const count = Number(str(fd, "count"));
  if (str(fd, "planKind") === "deposit_monthly") return { kind: "deposit_monthly", depositMinor: money(fd, "deposit"), monthlyCount: count };
  return { kind: "equal", count };
}

function when(fd: FormData, name: string, timeZone: string): Date {
  const d = localInputToUtc(str(fd, name), timeZone);
  if (!d) throw new ValidationError("invalid_date", "Enter a date and time");
  return d;
}

export async function createCourseAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/courses/new", () => {
    const seat = str(fd, "seatLimit");
    return createCourse(db, actor, {
      name: str(fd, "name"),
      priceMinor: money(fd, "price"),
      startDate: str(fd, "startDate"),
      endDate: str(fd, "endDate"),
      seatLimit: seat ? Number(seat) : null,
      paymentPlan: plan(fd),
      teacherIds: fd.getAll("teacherIds").map(String),
    });
  }, "/app?ok=Course created");
}

export async function updateCourseAction(courseId: string, ownerFields: boolean, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () => {
    const seat = str(fd, "seatLimit");
    return updateCourse(db, actor, courseId, ownerFields
      ? {
          name: str(fd, "name"), priceMinor: money(fd, "price"), startDate: str(fd, "startDate"), endDate: str(fd, "endDate"),
          seatLimit: seat ? Number(seat) : null, paymentPlan: plan(fd), teacherIds: fd.getAll("teacherIds").map(String),
          active: fd.get("active") === "on",
        }
      : { name: str(fd, "name") });
  }, `${path}?ok=Saved`);
}

function minutes(fd: FormData, name: string): number[] {
  const v = parseMinutesList(str(fd, name));
  if (v === null) throw new ValidationError("invalid_minutes", "Enter minutes as whole numbers separated by commas, like 1440, 60");
  return v;
}

export async function updateReminderSettingsAction(courseId: string, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () =>
    updateCourse(db, actor, courseId, {
      reminderSettings: {
        classMinutesBefore: minutes(fd, "classMinutesBefore"),
        assignmentMinutesBefore: minutes(fd, "assignmentMinutesBefore"),
        assignmentMorningOf: fd.get("assignmentMorningOf") === "on",
      },
    }), `${path}?ok=Reminder timing saved`);
}

export async function addSeriesAction(courseId: string, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () =>
    addSessionSeries(db, actor, courseId, {
      weekdays: fd.getAll("weekdays").map(Number),
      localTime: str(fd, "localTime"),
      fromDate: str(fd, "fromDate"),
      toDate: str(fd, "toDate"),
      durationMinutes: Number(str(fd, "durationMinutes")) || 60,
      joinUrl: str(fd, "joinUrl"),
    }), `${path}?ok=Classes added`);
}

export async function addSessionAction(courseId: string, timeZone: string, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () =>
    addSession(db, actor, courseId, { startsAt: when(fd, "startsAt", timeZone), durationMinutes: Number(str(fd, "durationMinutes")) || 60, joinUrl: str(fd, "joinUrl") }),
    `${path}?ok=Class added`);
}

export async function moveSessionAction(courseId: string, sessionId: string, timeZone: string, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () => moveSession(db, actor, sessionId, when(fd, "startsAt", timeZone)), `${path}?ok=Class moved`);
}

export async function cancelSessionAction(courseId: string, sessionId: string) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () => cancelSession(db, actor, sessionId), `${path}?ok=Class cancelled`);
}

export async function addAssignmentAction(courseId: string, timeZone: string, fd: FormData) {
  const { actor, db } = await requireStaff();
  const path = `/app/courses/${courseId}`;
  await act(path, () =>
    addAssignment(db, actor, courseId, { title: str(fd, "title"), dueAt: when(fd, "dueAt", timeZone), submitUrl: optStr(fd, "submitUrl") }),
    `${path}?ok=Due date added`);
}

export async function saveSettingsAction(fd: FormData) {
  const { actor, academy, db } = await requireStaff();
  await act("/app/settings", () =>
    updateAcademySettings(db, actor, academy.id, {
      termsUrl: optStr(fd, "termsUrl"),
    }), "/app/settings?ok=Saved");
}

const cancelledThere = (fd: FormData) => fd.get("cancelledThere") === "on";

/** Once Safepay has stopped accepting the old account's keys, Settings asks the owner whether that account is over. */
async function askingIfLost(work: Promise<void>): Promise<void> {
  try {
    await work;
  } catch (e) {
    if (e instanceof ValidationError && e.code === "account_lost") redirect(withParam("/app/settings?lost=1", "error", e.message));
    throw e;
  }
}

export async function connectSafepayAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/settings", () =>
    askingIfLost(connectSafepay(db, actor, {
      publicKey: str(fd, "publicKey"), secretKey: str(fd, "secretKey"), webhookSecret: optStr(fd, "webhookSecret"), cancelledThere: cancelledThere(fd),
    })), "/app/settings?ok=Safepay connected. Students can now pay by card.");
}

export async function disconnectSafepayAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/settings", () =>
    askingIfLost(disconnectSafepay(db, actor, new Date(), { cancelledThere: cancelledThere(fd) })), "/app/settings?ok=Safepay disconnected");
}

export async function inviteTeacherAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/teachers", () => inviteTeacher(db, actor, { name: str(fd, "name"), email: str(fd, "email") }), ({ setPasswordUrl }) =>
    withParam("/app/teachers", "ok", `Invitation sent. They have been emailed a link to set their password.${devLink("Set-password link (dev)", setPasswordUrl)}`));
}

/** The student may have paid it by card a moment ago, and then the owner has to know that nothing changed. */
async function byHand(enrollmentId: string, number: number, how: "paid" | "waived", done: string) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => payByHand(db, actor, { enrollmentId, number, how }), ({ alreadyPaid }) =>
    withParam("/app/students", "ok", `Instalment ${number} ${alreadyPaid ? "was already paid or waived. Nothing changed." : done}`));
}

export async function markPaidAction(enrollmentId: string, number: number) {
  await byHand(enrollmentId, number, "paid", "marked as paid");
}

export async function waiveAction(enrollmentId: string, number: number) {
  await byHand(enrollmentId, number, "waived", "waived");
}

export async function stopAutopayAction(enrollmentId: string) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => stopAutopay(db, actor, enrollmentId), ({ stopped }) => (stopped
    ? withParam("/app/students", "ok", "Automatic payments stopped")
    : withParam("/app/students", "error", "Safepay hasn't confirmed yet. We'll keep trying.")));
}

export async function pauseAction(enrollmentId: string, paused: boolean) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => setPaused(db, actor, enrollmentId, paused), `/app/students?ok=${paused ? "Paused" : "Resumed"}`);
}

