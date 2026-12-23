import { DateTime } from "luxon";

export type PaymentPlan =
  | { kind: "equal"; count: number }
  | { kind: "deposit_monthly"; depositMinor: number; monthlyCount: number };

export type PlannedInstalment = { number: number; amountMinor: number; dueDate: string };

export class InvalidPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPlanError";
  }
}

const isWholeMinor = (n: number) => Number.isInteger(n) && n >= 0;

/** Due date of instalment index i: always counted from the first date, clamped to month end. */
export function addMonths(firstDueDate: string, i: number): string {
  return DateTime.fromISO(firstDueDate, { zone: "UTC" }).plus({ months: i }).toISODate()!;
}

/**
 * Instalments 2 onwards are always the same amount, because Safepay charges the same amount every
 * month. Any rounding difference goes on instalment 1, on top of the deposit when there is one.
 */
export function generateInstalments(plan: PaymentPlan, totalMinor: number, firstDueDate: string): PlannedInstalment[] {
  if (!isWholeMinor(totalMinor) || totalMinor === 0) throw new InvalidPlanError("Total must be a positive whole amount");
  let monthly: number;
  let laterCount: number;
  if (plan.kind === "equal") {
    if (!Number.isInteger(plan.count) || plan.count < 1) throw new InvalidPlanError("At least one instalment is needed");
    monthly = Math.floor(totalMinor / plan.count);
    laterCount = plan.count - 1;
  } else {
    if (!Number.isInteger(plan.monthlyCount) || plan.monthlyCount < 1) throw new InvalidPlanError("At least one monthly payment is needed");
    if (!isWholeMinor(plan.depositMinor) || plan.depositMinor === 0 || plan.depositMinor >= totalMinor) {
      throw new InvalidPlanError("The deposit must be more than zero and less than the total");
    }
    monthly = Math.floor((totalMinor - plan.depositMinor) / plan.monthlyCount);
    laterCount = plan.monthlyCount;
  }
  if (monthly === 0) throw new InvalidPlanError("Each payment must be more than zero");
  const amounts = [totalMinor - monthly * laterCount, ...Array.from({ length: laterCount }, () => monthly)];
  return amounts.map((amountMinor, i) => ({ number: i + 1, amountMinor, dueDate: addMonths(firstDueDate, i) }));
}

export type InstalmentState = "due" | "overdue" | "paid" | "waived";

export function instalmentStatus(
  inst: { status: "due" | "paid" | "waived"; dueDate: string },
  today: string,
): { state: InstalmentState; daysOverdue: number } {
  if (inst.status !== "due") return { state: inst.status, daysOverdue: 0 };
  const days = DateTime.fromISO(today, { zone: "UTC" }).diff(DateTime.fromISO(inst.dueDate, { zone: "UTC" }), "days").days;
  return days > 0 ? { state: "overdue", daysOverdue: Math.round(days) } : { state: "due", daysOverdue: 0 };
}

/**
 * The schedule starts from the first payment: instalment n falls due n - 1 months after the day
 * instalment 1 was paid (or waived), clamped to month end.
 */
export function dueFromFirstPayment(firstPaymentDay: string, number: number): string {
  return addMonths(firstPaymentDay, number - 1);
}

/**
 * How an instalment reads today. Until the first payment is made the later instalments have no
 * real date yet: each reads as due on the day it would fall if the first were paid today, and is
 * never overdue.
 */
export function instalmentView(
  inst: { number: number; status: "due" | "paid" | "waived"; dueDate: string },
  firstPaymentMade: boolean,
  today: string,
): { dueDate: string; state: InstalmentState; daysOverdue: number } {
  if (!firstPaymentMade && inst.number > 1 && inst.status === "due") {
    return { dueDate: dueFromFirstPayment(today, inst.number), state: "due", daysOverdue: 0 };
  }
  return { dueDate: inst.dueDate, ...instalmentStatus(inst, today) };
}
