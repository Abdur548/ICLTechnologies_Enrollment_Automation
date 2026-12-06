import { DateTime } from "luxon";
import { parsePhoneNumberFromString } from "libphonenumber-js";

export type Country = "GB" | "PK" | "AE";

export function ageOn(dateOfBirth: string, today: string): number {
  const dob = DateTime.fromISO(dateOfBirth, { zone: "UTC" });
  const now = DateTime.fromISO(today, { zone: "UTC" });
  let age = now.year - dob.year;
  if (now.month < dob.month || (now.month === dob.month && now.day < dob.day)) age -= 1;
  return age;
}

export function normalizePhone(raw: string, defaultCountry: Country): string | null {
  const parsed = parsePhoneNumberFromString(raw, defaultCountry);
  return parsed && parsed.isValid() ? parsed.number : null;
}

export function todayIn(timeZone: string, now: Date): string {
  return DateTime.fromJSDate(now, { zone: timeZone }).toISODate()!;
}
