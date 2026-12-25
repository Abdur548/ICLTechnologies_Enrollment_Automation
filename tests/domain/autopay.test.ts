import { describe, expect, test } from "vitest";
import {
  afterSafepay, autopayLabel, autopayLine, coveredNumbers, minutesBetweenChecks, nextPaymentStep, onItsWay, phaseOf, trialDaysUntil,
  type AutopayRange, type PlanLine,
} from "@/domain/autopay";

const DUE = ["2027-01-10", "2027-02-10", "2027-03-10", "2027-04-10"];
const lines = (...amounts: number[]): PlanLine[] => amounts.map((amountMinor, i) => ({ number: i + 1, amountMinor, dueDate: DUE[i], status: "due" }));
const settled = (plan: PlanLine[], changes: Record<number, "paid" | "waived">): PlanLine[] =>
  plan.map((p) => ({ ...p, status: changes[p.number] ?? p.status }));
const range = (over: Partial<AutopayRange> = {}): AutopayRange => ({ firstNumber: 1, count: 3, status: "active", endReason: null, safepayStatus: null, ...over });

describe("which instalments automatic payments cover", () => {
  test("what is still due inside a range that is on, failing or being stopped", () => {
    const plan = settled(lines(10000, 10000, 10000), { 1: "paid" });
    for (const status of ["active", "failing", "stopping"] as const) expect(coveredNumbers(plan, [range({ status })])).toEqual([2, 3]);
    for (const status of ["awaiting_approval", "ended"] as const) expect(coveredNumbers(plan, [range({ status })])).toEqual([]);
    expect(coveredNumbers(lines(5001, 8333, 8333), [range({ firstNumber: 2, count: 1 })])).toEqual([2]);
  });
  test("and in one whose first charge is on its way, so there is nothing else to do about it", () => {
    const plan = lines(10000, 10000, 10000);
    const confirming = range({ status: "awaiting_approval", safepayStatus: "INCOMPLETE" });
    expect(coveredNumbers(plan, [confirming])).toEqual([1, 2, 3]);
    expect(nextPaymentStep(plan, true, [confirming])).toBeNull();
  });
});

describe("what the student does next", () => {
  const equal = lines(10000, 10000, 10000);
  const deposit = lines(5001, 8333, 8333, 8333);
  test("equal instalments: approve them all at once", () => {
    expect(nextPaymentStep(equal, true, [])).toEqual({ kind: "approve", firstNumber: 1, count: 3, amountMinor: 10000, firstDueDate: "2027-01-10" });
  });
  test("without an agreement, or with a single instalment, pay the first", () => {
    expect(nextPaymentStep(equal, false, [])).toEqual({ kind: "pay", number: 1, amountMinor: 10000 });
    expect(nextPaymentStep(lines(30000), true, [])).toEqual({ kind: "pay", number: 1, amountMinor: 30000 });
  });
  test("a deposit first, then approve the rest from their own due date", () => {
    expect(nextPaymentStep(deposit, true, [])).toEqual({ kind: "pay", number: 1, amountMinor: 5001 });
    expect(nextPaymentStep(settled(deposit, { 1: "paid" }), true, [])).toEqual({
      kind: "approve", firstNumber: 2, count: 3, amountMinor: 8333, firstDueDate: "2027-02-10",
    });
  });
  test("a deposit and a single later payment is still approved, not paid by hand", () => {
    expect(nextPaymentStep(settled(lines(5001, 8333), { 1: "paid" }), true, [])).toEqual({
      kind: "approve", firstNumber: 2, count: 1, amountMinor: 8333, firstDueDate: "2027-02-10",
    });
  });
  test("nothing while automatic payments cover what is due, or once everything is settled", () => {
    expect(nextPaymentStep(settled(equal, { 1: "paid" }), true, [range()])).toBeNull();
    expect(nextPaymentStep(settled(equal, { 1: "paid" }), true, [range({ status: "stopping", endReason: "stopped" })])).toBeNull();
    expect(nextPaymentStep(settled(equal, { 1: "paid", 2: "waived", 3: "paid" }), true, [])).toBeNull();
  });
  test("after the owner stopped them, or Safepay gave up: pay one at a time", () => {
    for (const endReason of ["stopped", "failed"] as const) {
      expect(nextPaymentStep(settled(equal, { 1: "paid" }), true, [range({ status: "ended", endReason })])).toEqual({ kind: "pay", number: 2, amountMinor: 10000 });
    }
  });
  test("after an approval that was never finished: approve again", () => {
    const again = { kind: "approve", firstNumber: 1, count: 3, amountMinor: 10000, firstDueDate: "2027-01-10" };
    expect(nextPaymentStep(equal, true, [range({ status: "ended", endReason: "abandoned" })])).toEqual(again);
    expect(nextPaymentStep(equal, true, [range({ status: "awaiting_approval" })])).toEqual(again);
  });
  test("a gap in what is due can't be one approval", () => {
    expect(nextPaymentStep(settled(lines(10000, 10000, 10000, 10000), { 1: "paid", 3: "waived" }), true, [])).toEqual({ kind: "pay", number: 2, amountMinor: 10000 });
  });
});

describe("what a Safepay status means", () => {
  test.each([
    ["INCOMPLETE", "starting"], ["TRAILING", "running"], ["TRIALING", "running"], ["ACTIVE", "running"], ["PAST_DUE", "failing"], ["UNPAID", "failed"],
    ["PAUSED", "paused"], ["CANCELED", "over"], ["INCOMPLETE_EXPIRED", "over"], ["ENDED", "over"],
  ])("%s → %s", (status, phase) => {
    expect(phaseOf(status)).toBe(phase);
  });
  test("a word we don't know counts as running, so nobody pays twice", () => {
    expect(phaseOf("SOMETHING_NEW")).toBe("running");
  });
  test.each<[string, string[], string]>([
    ["TRIALING", ["READY"], "running"],
    ["TRIALING", ["RETRY"], "failing"], // seen in the sandbox
    ["ACTIVE", ["COMPLETE", "RETRY", "READY"], "failing"],
    ["TRIALING", ["FAILED"], "failed"],
    ["ACTIVE", ["COMPLETE", "FAILED"], "failed"],
    ["PAST_DUE", ["COMPLETE", "FAILED"], "failed"],
    ["ACTIVE", ["FAILED", "COMPLETE", "VOID"], "running"],
    ["PAST_DUE", ["COMPLETE"], "failing"],
    ["UNPAID", ["COMPLETE", "RETRY"], "failed"],
    ["INCOMPLETE", ["RETRY"], "starting"],
    ["PAUSED", ["COMPLETE", "RETRY"], "paused"],
    ["CANCELED", ["COMPLETE", "FAILED"], "over"],
  ])("Safepay's status can lag behind: %s with charges %j → %s", (status, charges, phase) => {
    expect(phaseOf(status, charges.map((c) => ({ status: c })))).toBe(phase);
  });
});

test("days until the first automatic charge", () => {
  expect(trialDaysUntil("2027-02-10", "2027-01-10")).toBe(31);
  expect(trialDaysUntil("2027-01-10", "2027-01-10")).toBe(0);
  expect(trialDaysUntil("2027-01-10", "2027-01-15")).toBe(0);
});

describe("how often to ask Safepay again, in minutes (0: every run)", () => {
  const now = new Date("2027-01-10T10:00:00Z");
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const every = (over: Partial<Parameters<typeof minutesBetweenChecks>[0]>) =>
    minutesBetweenChecks({ status: "active", safepayStatus: null, nextChargeOn: "2027-02-10", openedAt: ago(500), endedAt: null, ...over }, now, "2027-01-10");
  test("anything going wrong: every run", () => {
    expect(every({ status: "failing" })).toBe(0);
    expect(every({ status: "stopping" })).toBe(0);
  });
  test("waiting for an approval: every run for a day, daily for a week, then not at all", () => {
    expect(every({ status: "awaiting_approval", openedAt: ago(23) })).toBe(0);
    expect(every({ status: "awaiting_approval", openedAt: ago(25) })).toBe(1440);
    expect(every({ status: "awaiting_approval", openedAt: ago(24 * 7 + 1) })).toBeNull();
  });
  test("the first charge on its way: every run, however long the bank takes", () => {
    expect(every({ status: "awaiting_approval", safepayStatus: "INCOMPLETE", openedAt: ago(25) })).toBe(0);
  });
  test("running: every run around a charge, otherwise daily", () => {
    expect(every({ nextChargeOn: "2027-01-11" })).toBe(0);
    expect(every({ nextChargeOn: "2027-01-09" })).toBe(0);
    expect(every({ nextChargeOn: null })).toBe(0);
    expect(every({ nextChargeOn: "2027-01-12" })).toBe(1440);
  });
  test("ended: every run while its page may still be open, daily for a week, then not at all", () => {
    expect(every({ status: "ended", openedAt: ago(2), endedAt: ago(1) })).toBe(0);
    expect(every({ status: "ended", openedAt: ago(30), endedAt: ago(24) })).toBe(1440);
    expect(every({ status: "ended", openedAt: ago(400), endedAt: ago(24 * 7 + 1) })).toBeNull();
  });
});

describe("a charge on its way", () => {
  const now = new Date("2027-01-10T10:00:00Z");
  test.each([
    ["being taken now", "QUEUED", -1, true],
    ["due any minute", "READY", 4, true],
    ["planned for tomorrow", "READY", 24 * 60, false],
    ["still not settled after a day", "QUEUED", -24 * 60, false],
    ["made", "COMPLETE", -1, false],
    ["declined", "RETRY", -1, false],
  ] as const)("%s", (_, status, minutes, expected) => {
    expect(onItsWay({ status, at: new Date(now.getTime() + minutes * 60_000) }, now)).toBe(expected);
  });
});

describe("how it reads on a page", () => {
  test.each([
    ["active", null, "ACTIVE", { text: "Automatic payments on", tone: "ok" }],
    ["failing", null, "PAST_DUE", { text: "Automatic payment failed", tone: "bad" }],
    ["failing", null, "PAUSED", { text: "Automatic payments paused in Safepay", tone: "warn" }],
    ["stopping", "stopped", "ACTIVE", { text: "Stopping automatic payments", tone: "warn" }],
    ["ended", "stopped", "CANCELED", { text: "Automatic payments stopped", tone: "warn" }],
    ["ended", "failed", "PAUSED", { text: "Automatic payments failed", tone: "bad" }],
    ["ended", "completed", "ENDED", { text: "All automatic payments made", tone: "ok" }],
    ["ended", "abandoned", null, null],
    ["awaiting_approval", null, null, null],
    ["awaiting_approval", null, "INCOMPLETE", { text: "Confirming payment…", tone: "" }],
  ] as const)("%s, %s, %s", (status, endReason, safepayStatus, label) => {
    expect(autopayLabel({ status, endReason, safepayStatus })).toEqual(label);
  });
});

describe("afterSafepay", () => {
  const approve = { kind: "approve" as const, firstNumber: 2, count: 3, amountMinor: 8333, firstDueDate: "2027-02-10" };
  const pay = { kind: "pay" as const, number: 3, amountMinor: 8333 };
  test.each([
    ["a refused card comes first", { declined: true, pending: true, firstPaymentMade: false, step: approve }, "declined"],
    ["then waiting for Safepay", { declined: false, pending: true, firstPaymentMade: true, step: approve }, "confirming"],
    ["back without paying anything", { declined: false, pending: false, firstPaymentMade: false, step: approve }, "unpaid"],
    ["deposit paid, the rest to approve", { declined: false, pending: false, firstPaymentMade: true, step: approve }, "approve"],
    ["one instalment paid, more to pay later", { declined: false, pending: false, firstPaymentMade: true, step: pay }, "paid"],
    ["everything arranged", { declined: false, pending: false, firstPaymentMade: true, step: null }, "paid"],
  ] as const)("%s", (_, outcome, expected) => {
    expect(afterSafepay(outcome)).toBe(expected);
  });
});

describe("an enrollment's automatic payments in one line", () => {
  type Line = Parameters<typeof autopayLine>[0][number];
  const one = (over: Partial<Line> = {}): Line => ({
    status: "active", endReason: null, safepayStatus: "ACTIVE", amountMinor: 8333, nextChargeOn: "2027-02-10", lastFailure: null, ...over,
  });
  test("running: the next charge, and the owner can stop them", () => {
    expect(autopayLine([one()])).toEqual({
      text: "Automatic payments on", tone: "ok", reason: null, next: { amountMinor: 8333, on: "2027-02-10" }, canStop: true, paused: false,
    });
  });
  test("failing: why, and no date, because Safepay tries again when it likes", () => {
    expect(autopayLine([one({ status: "failing", safepayStatus: "PAST_DUE", lastFailure: "Insufficient funds" })])).toEqual({
      text: "Automatic payment failed", tone: "bad", reason: "Insufficient funds", next: null, canStop: true, paused: false,
    });
  });
  test("paused in Safepay's dashboard: no reason and no date, and the owner can still stop them", () => {
    expect(autopayLine([one({ status: "failing", safepayStatus: "PAUSED" })])).toEqual({
      text: "Automatic payments paused in Safepay", tone: "warn", reason: null, next: null, canStop: true, paused: true,
    });
  });
  test("a failure from before no longer matters once they are stopped", () => {
    expect(autopayLine([one({ status: "ended", endReason: "stopped", nextChargeOn: null, lastFailure: "Insufficient funds" })])).toEqual({
      text: "Automatic payments stopped", tone: "warn", reason: null, next: null, canStop: false, paused: false,
    });
  });
  test("the latest that came to something, and nothing at all before that", () => {
    const abandoned = one({ status: "ended", endReason: "abandoned" });
    const waiting = one({ status: "awaiting_approval", safepayStatus: null, nextChargeOn: null });
    expect(autopayLine([abandoned, one()])?.text).toBe("Automatic payments on");
    expect(autopayLine([one({ status: "ended", endReason: "stopped" }), abandoned])?.text).toBe("Automatic payments stopped");
    expect(autopayLine([abandoned, waiting])).toBeNull();
    expect(autopayLine([])).toBeNull();
  });
});
