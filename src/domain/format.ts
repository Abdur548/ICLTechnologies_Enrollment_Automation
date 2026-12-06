import { DateTime } from "luxon";

/** "1,250.50" → 125050. Null for anything that isn't a non-negative amount with at most 2 decimals. */
export function parseMoney(input: string): number | null {
  const clean = input.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
}

/** A datetime-local value ("YYYY-MM-DDTHH:mm") read in the given zone. */
export function localInputToUtc(value: string, timeZone: string): Date | null {
  const dt = DateTime.fromISO(value, { zone: timeZone });
  return value && dt.isValid ? dt.toJSDate() : null;
}

export function utcToLocalInput(date: Date, timeZone: string): string {
  return DateTime.fromJSDate(date, { zone: timeZone }).toFormat("yyyy-MM-dd'T'HH:mm");
}

export function formatDateTime(date: Date, timeZone: string): string {
  return DateTime.fromJSDate(date, { zone: timeZone }).toFormat("ccc d LLL yyyy, HH:mm");
}

export function formatDate(isoDate: string): string {
  return DateTime.fromISO(isoDate).toFormat("d LLL yyyy");
}

const MAX_REMINDER_MINUTES = 43_200; // 30 days

/** "1440, 60" → [1440, 60] (largest first). Empty → []. Null if any entry isn't 1–43200 whole minutes. */
export function parseMinutesList(input: string): number[] | null {
  const parts = input.split(",").map((p) => p.trim()).filter(Boolean);
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_REMINDER_MINUTES)) return null;
  return [...new Set(nums)].sort((a, b) => b - a);
}
