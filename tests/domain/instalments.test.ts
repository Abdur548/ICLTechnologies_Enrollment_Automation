import { describe, expect, test } from "vitest";
import { dueFromFirstPayment, generateInstalments, instalmentStatus, instalmentView, InvalidPlanError } from "@/domain/instalments";

describe("generateInstalments", () => {
  test("equal split puts the remainder on the last instalment", () => {
    expect(generateInstalments({ kind: "equal", count: 3 }, 10000, "2027-01-15").map((i) => i.amountMinor)).toEqual([3333, 3333, 3334]);
  });
  test("due dates count from the first date and clamp to month end", () => {
    expect(generateInstalments({ kind: "equal", count: 3 }, 10000, "2027-01-31").map((i) => i.dueDate)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  });
  test("deposit then monthly payments", () => {
    expect(
      generateInstalments({ kind: "deposit_monthly", depositMinor: 6000, monthlyCount: 3 }, 30000, "2027-01-10").map((i) => [i.amountMinor, i.dueDate]),
    ).toEqual([[6000, "2027-01-10"], [8000, "2027-02-10"], [8000, "2027-03-10"], [8000, "2027-04-10"]]);
  });
  test("numbers start at 1", () => {
    expect(generateInstalments({ kind: "equal", count: 2 }, 100, "2027-01-01").map((i) => i.number)).toEqual([1, 2]);
  });
  test("a deposit as large as the total is invalid", () => {
    expect(() => generateInstalments({ kind: "deposit_monthly", depositMinor: 30000, monthlyCount: 2 }, 30000, "2027-01-10")).toThrow(InvalidPlanError);
  });
  test("zero instalments is invalid", () => {
    expect(() => generateInstalments({ kind: "equal", count: 0 }, 30000, "2027-01-10")).toThrow(InvalidPlanError);
  });
});

describe("instalmentStatus", () => {
  test("overdue counts whole days", () => {
    expect(instalmentStatus({ status: "due", dueDate: "2027-02-10" }, "2027-02-17")).toEqual({ state: "overdue", daysOverdue: 7 });
  });
  test("due on the due date itself", () => {
    expect(instalmentStatus({ status: "due", dueDate: "2027-02-10" }, "2027-02-10")).toEqual({ state: "due", daysOverdue: 0 });
  });
  test("paid stays paid", () => {
    expect(instalmentStatus({ status: "paid", dueDate: "2027-02-10" }, "2027-03-10")).toEqual({ state: "paid", daysOverdue: 0 });
  });
});

describe("the schedule starts from the first payment", () => {
  test("later instalments fall due a month apart from the first payment, clamped to month end", () => {
    expect([1, 2, 3].map((n) => dueFromFirstPayment("2027-01-31", n))).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  });
  test("before the first payment a later instalment reads as due from today and is never overdue", () => {
    const later = { number: 2, status: "due" as const, dueDate: "2027-02-10" };
    expect(instalmentView(later, false, "2027-02-15")).toEqual({ dueDate: "2027-03-15", state: "due", daysOverdue: 0 });
    expect(instalmentView(later, true, "2027-02-15")).toEqual({ dueDate: "2027-02-10", state: "overdue", daysOverdue: 5 });
    expect(instalmentView({ number: 1, status: "due", dueDate: "2027-01-10" }, false, "2027-02-15")).toEqual({ dueDate: "2027-01-10", state: "overdue", daysOverdue: 36 });
  });
});
