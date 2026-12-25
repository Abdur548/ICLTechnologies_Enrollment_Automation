import { DateTime } from "luxon";

/** "1,250.50" → 125050. Null for anything that isn't a non-negative amount with at most 2 decimals. */
export function parseMoney(input: string): number | null {
  const clean = input.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

/** 1000000 → "Rs 10,000.00" in PKR, with a no-break space after "Rs". */
export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(minor / 100);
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

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** 19:00 → "7pm", 17:30 → "5:30pm", 12:00 → "12pm". */
function clockTime(minutesIntoDay: number): string {
  const hour = Math.floor(minutesIntoDay / 60);
  const minute = minutesIntoDay % 60;
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"}`;
}

/** ["Mon", "Wed", "Fri"] → "Mon, Wed & Fri". */
const listOf = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} & ${items[items.length - 1]}`;

/**
 * A course's weekly pattern in the academy's time, from its class start times: "Tue & Thu, 7pm",
 * "Mon, 5:30pm", or "Tue 7pm, Thu 5pm" when the time differs by day. Empty with no classes.
 */
export function summariseSchedule(starts: Date[], timeZone: string): string {
  const slots = new Map<string, { day: number; minutes: number }>();
  for (const start of starts) {
    const local = DateTime.fromJSDate(start, { zone: timeZone });
    slots.set(`${local.weekday}:${local.hour * 60 + local.minute}`, { day: local.weekday, minutes: local.hour * 60 + local.minute });
  }
  const sorted = [...slots.values()].sort((a, b) => a.day - b.day || a.minutes - b.minutes);
  if (sorted.length === 0) return "";
  if (new Set(sorted.map((s) => s.minutes)).size === 1) {
    return `${listOf(sorted.map((s) => DAY_NAMES[s.day - 1]))}, ${clockTime(sorted[0].minutes)}`;
  }
  return sorted.map((s) => `${DAY_NAMES[s.day - 1]} ${clockTime(s.minutes)}`).join(", ");
}

/** How a plan is paid, for the enrollment page: "£100.00 today, then £100.00 a month for 2 months". */
export function describePlan(plan: { amountMinor: number }[], currency: string): string {
  const [first, ...later] = plan.map((p) => formatMoney(p.amountMinor, currency));
  if (later.length === 0) return `${first} today`;
  return `${first} today, then ${later[0]} a month for ${later.length} month${later.length === 1 ? "" : "s"}`;
}

/** The sentence a student agrees to before automatic payments. Null when nothing is charged later. */
export function describeAutopay(plan: { amountMinor: number }[], currency: string): string | null {
  const [first, ...later] = plan.map((p) => formatMoney(p.amountMinor, currency));
  if (later.length === 0) return null;
  const when = later.length === 1 ? "one month later" : `on the same date each month, ${later.length} times`;
  return `${first} now, then ${later[0]} charged automatically ${when}, through Safepay.`;
}

/** What to expect on Safepay's page for automatic payments. */
export const APPROVAL_PAGE =
  "Safepay takes your card on its own page. You'll sign in to Safepay or create a free account there, and your bank may ask you to confirm. That page works for 15 minutes. If time runs out, come back here and start again.";

/** What a student is about to approve on Safepay's page: like the agreement, or with the date when it starts later. */
export function describeApproval(step: { amountMinor: number; count: number; firstDueDate: string }, today: string, currency: string): string {
  const money = formatMoney(step.amountMinor, currency);
  if (step.firstDueDate <= today) {
    return describeAutopay(Array.from({ length: step.count }, () => step), currency) ?? `${money} now, through Safepay.`;
  }
  const rest = step.count > 1 ? `, then the same on that date each month, ${step.count} times in all` : "";
  return `${money} on ${formatDate(step.firstDueDate)}${rest}, through Safepay.`;
}

export { countdownText } from "./countdown";
