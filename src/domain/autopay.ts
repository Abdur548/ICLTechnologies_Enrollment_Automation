import { DateTime } from "luxon";

/**
 * The rules for automatic payments. An autopay is one approval a student gave (or was asked for):
 * Safepay charges `count` instalments from `firstNumber`, the same amount each month.
 */
export type AutopayStatus = "awaiting_approval" | "active" | "failing" | "stopping" | "ended";
export type AutopayEnd = "completed" | "stopped" | "failed" | "abandoned";
export type PlanLine = { number: number; amountMinor: number; dueDate: string; status: "due" | "paid" | "waived" };
export type AutopayRange = { firstNumber: number; count: number; status: AutopayStatus; endReason: AutopayEnd | null; safepayStatus: string | null };
export type PaymentStep =
  | { kind: "pay"; number: number; amountMinor: number }
  | { kind: "approve"; firstNumber: number; count: number; amountMinor: number; firstDueDate: string };
export type Phase = "starting" | "running" | "failing" | "failed" | "paused" | "over";

const MAY_STILL_CHARGE: AutopayStatus[] = ["active", "failing", "stopping"];

/** Safepay is taking the first payment right now. An approval that is still waiting has a Safepay status only then. */
export const isConfirming = (a: { status: AutopayStatus; safepayStatus: string | null }) => a.status === "awaiting_approval" && a.safepayStatus !== null;

/** Due instalments Safepay may still charge by itself, so nobody may pay them another way. */
export function coveredNumbers(plan: PlanLine[], autopays: AutopayRange[]): number[] {
  const ranges = autopays.filter((a) => MAY_STILL_CHARGE.includes(a.status) || isConfirming(a));
  return plan
    .filter((p) => p.status === "due" && ranges.some((a) => p.number >= a.firstNumber && p.number < a.firstNumber + a.count))
    .map((p) => p.number);
}

/**
 * What the student does next, or null when there is nothing for them to do. `plan` is in order.
 * They approve automatic payments for everything still due when they agreed to them and it is one
 * run of equal instalments. Once automatic payments were stopped or failed, they pay one at a time.
 */
export function nextPaymentStep(plan: PlanLine[], agreed: boolean, autopays: AutopayRange[]): PaymentStep | null {
  const [first, ...later] = plan.filter((p) => p.status === "due");
  if (!first || coveredNumbers(plan, autopays).length > 0) return null;
  const paidOnItsOwn = first.number === 1 && first.amountMinor !== plan[1]?.amountMinor;
  const oneRun = later.every((p, i) => p.number === first.number + i + 1 && p.amountMinor === first.amountMinor);
  const gaveUp = autopays.some((a) => a.endReason === "stopped" || a.endReason === "failed");
  if (paidOnItsOwn || !oneRun || !agreed || gaveUp) return { kind: "pay", number: first.number, amountMinor: first.amountMinor };
  return { kind: "approve", firstNumber: first.number, count: later.length + 1, amountMinor: first.amountMinor, firstDueDate: first.dueDate };
}

/** What to tell a student who comes back from Safepay's page. */
export function afterSafepay(
  now: { declined: boolean; pending: boolean; firstPaymentMade: boolean; step: PaymentStep | null },
): "declined" | "confirming" | "unpaid" | "approve" | "paid" {
  if (now.declined) return "declined";
  if (now.pending) return "confirming";
  if (!now.firstPaymentMade) return "unpaid";
  return now.step?.kind === "approve" ? "approve" : "paid";
}

const PHASES: Record<string, Phase> = {
  INCOMPLETE: "starting", // until the first charge succeeds
  TRIALING: "running", // until the first charge of a delayed start
  TRAILING: "running", // the same, as Safepay's documentation spells it
  ACTIVE: "running",
  PAST_DUE: "failing", // Safepay will try again
  UNPAID: "failed", // Safepay has given up
  PAUSED: "paused",
  CANCELED: "over",
  INCOMPLETE_EXPIRED: "over",
  ENDED: "over",
};

/** The bank said no. RETRY: Safepay will try the same charge again. FAILED: it has given up on it. */
export const chargeFailed = (charge: { status: string }) => charge.status === "RETRY" || charge.status === "FAILED";

/**
 * Where an approval stands. A status we don't know counts as running: its instalments stay covered,
 * so nobody pays them twice. Once it is under way, Safepay's status can lag behind: it goes on saying
 * TRIALING after the first charge was declined. So the last charge it tried has the final word.
 * `charges` has the oldest first.
 */
export function phaseOf(safepayStatus: string, charges: { status: string }[] = []): Phase {
  const phase = PHASES[safepayStatus] ?? "running";
  if (phase !== "running" && phase !== "failing") return phase;
  const lastTried = charges.findLast((c) => c.status === "COMPLETE" || chargeFailed(c));
  if (lastTried?.status === "FAILED") return "failed";
  return lastTried?.status === "RETRY" ? "failing" : phase;
}

/**
 * Is Safepay taking this charge right now? One planned for later isn't on its way yet: after a
 * failure Safepay may already list tomorrow's try. One that still hasn't settled after a day no
 * longer counts, or it would hold the student up for good.
 */
export function onItsWay(charge: { status: string; at: Date }, now: Date): boolean {
  const minutesAgo = (now.getTime() - charge.at.getTime()) / 60_000;
  return (charge.status === "READY" || charge.status === "QUEUED") && minutesAgo >= -5 && minutesAgo < DAILY;
}

/** Safepay starts charging after a trial of whole days. */
export function trialDaysUntil(firstDueDate: string, today: string): number {
  const days = DateTime.fromISO(firstDueDate, { zone: "UTC" }).diff(DateTime.fromISO(today, { zone: "UTC" }), "days").days;
  return Math.max(0, Math.round(days));
}

const DAILY = 24 * 60;
const DAY_MS = DAILY * 60_000;

/**
 * How often the regular check asks Safepay about an autopay: 0 means every run, null means no more.
 * For a day after a student was sent to Safepay its page may still be open in a tab, whatever has
 * happened to the autopay since.
 */
export function minutesBetweenChecks(
  a: { status: AutopayStatus; safepayStatus: string | null; nextChargeOn: string | null; openedAt: Date; endedAt: Date | null }, now: Date, today: string,
): number | null {
  const daysSince = (date: Date) => (now.getTime() - date.getTime()) / DAY_MS;
  if (a.status === "failing" || a.status === "stopping" || isConfirming(a)) return 0;
  if (a.status === "active") {
    const tomorrow = DateTime.fromISO(today, { zone: "UTC" }).plus({ days: 1 }).toISODate()!;
    return a.nextChargeOn === null || a.nextChargeOn <= tomorrow ? 0 : DAILY;
  }
  if (daysSince(a.openedAt) < 1) return 0;
  const since = a.status === "ended" ? a.endedAt : a.openedAt;
  return since && daysSince(since) < 7 ? DAILY : null;
}

type Shown = { status: AutopayStatus; endReason: AutopayEnd | null; safepayStatus: string | null };
type Tone = "ok" | "warn" | "bad" | "";

/**
 * How an enrollment's automatic payments stand, for a page: the latest approval that came to
 * something. Null when there is none. `autopays` has the oldest first.
 */
export function autopayLine(
  autopays: (Shown & { amountMinor: number; nextChargeOn: string | null; lastFailure: string | null })[],
): { text: string; tone: Tone; reason: string | null; next: { amountMinor: number; on: string } | null; canStop: boolean; paused: boolean } | null {
  const latest = autopays.findLast((a) => autopayLabel(a) !== null);
  if (!latest) return null;
  const label = autopayLabel(latest)!;
  return {
    ...label,
    reason: label.tone === "bad" ? latest.lastFailure : null,
    // After a failure Safepay picks its own day to try again.
    next: latest.status === "active" && latest.nextChargeOn ? { amountMinor: latest.amountMinor, on: latest.nextChargeOn } : null,
    canStop: latest.status === "active" || latest.status === "failing",
    paused: isPaused(latest),
  };
}

/** Somebody has paused it in Safepay's dashboard. */
const isPaused = (a: Shown) => a.status === "failing" && a.safepayStatus === "PAUSED";

/** How an autopay reads to the student and the owner. Null when there is nothing to say about it. */
export function autopayLabel(a: Shown): { text: string; tone: Tone } | null {
  if (isConfirming(a)) return { text: "Confirming payment…", tone: "" };
  if (a.status === "active") return { text: "Automatic payments on", tone: "ok" };
  if (a.status === "failing") {
    return isPaused(a)
      ? { text: "Automatic payments paused in Safepay", tone: "warn" }
      : { text: "Automatic payment failed", tone: "bad" };
  }
  if (a.status === "stopping") return { text: "Stopping automatic payments", tone: "warn" };
  if (a.status === "ended" && a.endReason === "stopped") return { text: "Automatic payments stopped", tone: "warn" };
  if (a.status === "ended" && a.endReason === "failed") return { text: "Automatic payments failed", tone: "bad" };
  if (a.status === "ended" && a.endReason === "completed") return { text: "All automatic payments made", tone: "ok" };
  return null;
}
