"use server";

import { act, messageFor, optStr, str } from "@/lib/actions";
import { requireStaff } from "@/lib/staff";
import { localInputToUtc, parseMinutesList, parseMoney } from "@/domain/format";
import type { PaymentPlan } from "@/domain/instalments";
import { ValidationError } from "@/services/errors";
import { createCourse, inviteTeacher, updateCourse } from "@/services/courses";
import { addAssignment, addSession, addSessionSeries, cancelSession, moveSession } from "@/services/schedule";
import { updateAcademySettings } from "@/services/academies";
import { recordInstalmentPayment, setPaused, waiveInstalment } from "@/services/payments";
import { createLead, importLeads } from "@/services/leads";
import { newFormLink } from "@/services/students";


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
      classRemindersTo: str(fd, "classRemindersTo") === "guardians_only" ? "guardians_only" : "student_and_guardians",
      termsUrl: optStr(fd, "termsUrl"),
    }), "/app/settings?ok=Saved");
}

export async function inviteTeacherAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/teachers", () => inviteTeacher(db, actor, { name: str(fd, "name"), email: str(fd, "email") }), "/app/teachers?ok=Invitation sent");
}


export async function markPaidAction(enrollmentId: string, number: number) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => recordInstalmentPayment(db, actor, { enrollmentId, number }), `/app/students?ok=Instalment ${number} marked as paid`);
}

export async function waiveAction(enrollmentId: string, number: number) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => waiveInstalment(db, actor, enrollmentId, number), `/app/students?ok=Instalment ${number} waived`);
}

export async function pauseAction(enrollmentId: string, paused: boolean) {
  const { actor, db } = await requireStaff();
  await act("/app/students", () => setPaused(db, actor, enrollmentId, paused), `/app/students?ok=${paused ? "Paused" : "Resumed"}`);
}

export async function addLeadAction(fd: FormData) {
  const { actor, academy, db } = await requireStaff();
  await act("/app/leads", () =>
    createLead(db, actor, academy.id, { name: str(fd, "name"), email: optStr(fd, "email"), phone: optStr(fd, "phone") }, "manual"),
    "/app/leads?ok=Lead added. They have been sent the details form.");
}

export type ImportState = { done: boolean; created: number; errors: { line: number; message: string }[]; error?: string };

export async function importLeadsAction(_prev: ImportState, fd: FormData): Promise<ImportState> {
  const { actor, db } = await requireStaff();
  const file = fd.get("file");
  const text = file instanceof File && file.size > 0 ? await file.text() : str(fd, "csv");
  if (!text) return { done: false, created: 0, errors: [], error: "Paste a spreadsheet or choose a CSV file." };
  try {
    const result = await importLeads(db, actor, text);
    return { done: true, ...result };
  } catch (e) {
    const message = messageFor(e);
    if (message === null) throw e;
    return { done: false, created: 0, errors: [], error: message };
  }
}

export async function formLinkAction(enrollmentId: string): Promise<{ url?: string; error?: string }> {
  const { actor, db } = await requireStaff();
  try {
    return { url: await newFormLink(db, actor, enrollmentId) };
  } catch (e) {
    const message = messageFor(e);
    if (message === null) throw e;
    return { error: message };
  }
}
