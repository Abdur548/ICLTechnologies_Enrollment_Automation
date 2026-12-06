"use server";

import { act, optStr, str } from "@/lib/actions";
import { requireStaff } from "@/lib/staff";
import { localInputToUtc, parseMoney } from "@/domain/format";
import type { PaymentPlan } from "@/domain/instalments";
import { ValidationError } from "@/services/errors";
import { createCourse, inviteTeacher, updateCourse } from "@/services/courses";
import { addAssignment, addSession, addSessionSeries, cancelSession, moveSession } from "@/services/schedule";
import { updateAcademySettings } from "@/services/academies";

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
      whatsappEnabled: fd.get("whatsappEnabled") === "on",
      classRemindersTo: str(fd, "classRemindersTo") === "guardians_only" ? "guardians_only" : "student_and_guardians",
      termsUrl: optStr(fd, "termsUrl"),
    }), "/app/settings?ok=Saved");
}

export async function inviteTeacherAction(fd: FormData) {
  const { actor, db } = await requireStaff();
  await act("/app/teachers", () => inviteTeacher(db, actor, { name: str(fd, "name"), email: str(fd, "email") }), "/app/teachers?ok=Invitation sent");
}
