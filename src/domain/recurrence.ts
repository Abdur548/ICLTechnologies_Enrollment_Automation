import { DateTime } from "luxon";

export type RecurrenceRule = {
  /** 1 = Monday … 7 = Sunday */
  weekdays: number[];
  /** HH:mm, local to timeZone */
  localTime: string;
  timeZone: string;
  fromDate: string;
  toDate: string;
};

export class InvalidRecurrenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRecurrenceError";
  }
}

export const MAX_SESSIONS = 200;

export function expandRecurrence(rule: RecurrenceRule): Date[] {
  const days = new Set(rule.weekdays);
  if (days.size === 0 || [...days].some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new InvalidRecurrenceError("Pick at least one weekday");
  }
  const match = /^(\d{2}):(\d{2})$/.exec(rule.localTime);
  if (!match) throw new InvalidRecurrenceError("Time must be HH:mm");
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  const from = DateTime.fromISO(rule.fromDate, { zone: rule.timeZone });
  const to = DateTime.fromISO(rule.toDate, { zone: rule.timeZone });
  if (!from.isValid || !to.isValid) throw new InvalidRecurrenceError("Invalid dates or time zone");
  if (to < from) throw new InvalidRecurrenceError("The end date is before the start date");

  const out: Date[] = [];
  for (let d = from; d <= to; d = d.plus({ days: 1 })) {
    if (!days.has(d.weekday)) continue;
    if (out.length >= MAX_SESSIONS) throw new InvalidRecurrenceError(`More than ${MAX_SESSIONS} sessions`);
    out.push(d.set({ hour, minute, second: 0, millisecond: 0 }).toJSDate());
  }
  return out;
}
