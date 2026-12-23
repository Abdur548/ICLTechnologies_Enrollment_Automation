import { DateTime } from "luxon";

export type Timed<C extends string = string> = { code: C; sendAt: Date };

const MORNING = { hour: 8, minute: 0 };
const NINE = { hour: 9, minute: 0 };

const localDayAt = (isoDate: string, timeZone: string, at: { hour: number; minute: number }, plusDays = 0) =>
  DateTime.fromISO(isoDate, { zone: timeZone }).plus({ days: plusDays }).set({ ...at, second: 0, millisecond: 0 }).toJSDate();

export function classReminderTimes(startsAt: Date, minutesBefore: number[]): Timed[] {
  return minutesBefore.map((m) => ({ code: `m${m}`, sendAt: new Date(startsAt.getTime() - m * 60_000) }));
}

/** Minutes-before reminders, plus 08:00 local on the due date when that is still before the deadline. */
export function assignmentReminderTimes(dueAt: Date, minutesBefore: number[], morningOf: boolean, timeZone: string): Timed[] {
  const out = classReminderTimes(dueAt, minutesBefore);
  if (morningOf) {
    const dueDay = DateTime.fromJSDate(dueAt, { zone: timeZone }).toISODate()!;
    const morning = localDayAt(dueDay, timeZone, MORNING);
    if (morning < dueAt) out.push({ code: "morning", sendAt: morning });
  }
  return out;
}

export type InstalmentCode = "pre3d" | "post1d" | "post3d" | "owner7d";

export function instalmentReminderTimes(dueDate: string, timeZone: string): Timed<InstalmentCode>[] {
  return ([["pre3d", -3], ["post1d", 1], ["post3d", 3], ["owner7d", 7]] as const).map(([code, days]) => ({
    code,
    sendAt: localDayAt(dueDate, timeZone, NINE, days),
  }));
}

export function weeklySummaryAt(weekOf: Date, timeZone: string): { isoWeek: string; sendAt: Date } {
  const monday = DateTime.fromJSDate(weekOf, { zone: timeZone }).startOf("week");
  return { isoWeek: monday.toFormat("kkkk-'W'WW"), sendAt: monday.set(NINE).toJSDate() };
}

/** 09:00 local, this many days after `from`. */
function morningsAfter<C extends string>(from: Date, timeZone: string, codes: (readonly [C, number])[]): Timed<C>[] {
  const day = DateTime.fromJSDate(from, { zone: timeZone }).toISODate()!;
  return codes.map(([code, days]) => ({ code, sendAt: localDayAt(day, timeZone, NINE, days) }));
}

/** "Finish enrolling" nudges for a student who signed up but has not enrolled. */
export function signupNudgeTimes(createdAt: Date, timeZone: string): Timed<"nudge2d" | "nudge5d">[] {
  return morningsAfter(createdAt, timeZone, [["nudge2d", 2], ["nudge5d", 5]]);
}

/** "Finish paying" nudges for a student who enrolled, or made the first payment, but has not set up the rest. */
export function finishPaymentTimes(from: Date, timeZone: string): Timed<"nudge1d" | "nudge3d">[] {
  return morningsAfter(from, timeZone, [["nudge1d", 1], ["nudge3d", 3]]);
}
