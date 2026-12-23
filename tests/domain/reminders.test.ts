import { describe, expect, test } from "vitest";
import {
  assignmentReminderTimes, classReminderTimes, finishPaymentTimes, instalmentReminderTimes, signupNudgeTimes, weeklySummaryAt,
} from "@/domain/reminders";

const iso = (xs: { code: string; sendAt: Date }[]) => xs.map((x) => [x.code, x.sendAt.toISOString()]);

describe("reminder times", () => {
  test("class reminders count back from the start", () => {
    expect(iso(classReminderTimes(new Date("2027-03-30T18:00:00Z"), [1440, 60]))).toEqual([
      ["m1440", "2027-03-29T18:00:00.000Z"], ["m60", "2027-03-30T17:00:00.000Z"],
    ]);
  });
  test("no morning reminder for work due before 8am local", () => {
    expect(iso(assignmentReminderTimes(new Date("2027-02-10T07:00:00Z"), [2880], true, "Europe/London"))).toEqual([["m2880", "2027-02-08T07:00:00.000Z"]]);
  });
  test("morning reminder at 8am local on the due date", () => {
    expect(iso(assignmentReminderTimes(new Date("2027-02-10T17:00:00Z"), [], true, "Asia/Dubai"))).toEqual([["morning", "2027-02-10T04:00:00.000Z"]]);
  });
  test("instalment reminders at 9am local", () => {
    expect(iso(instalmentReminderTimes("2027-02-10", "Asia/Karachi"))).toEqual([
      ["pre3d", "2027-02-07T04:00:00.000Z"], ["post1d", "2027-02-11T04:00:00.000Z"],
      ["post3d", "2027-02-13T04:00:00.000Z"], ["owner7d", "2027-02-17T04:00:00.000Z"],
    ]);
  });
  test("weekly summary is Monday 9am of that week", () => {
    expect(weeklySummaryAt(new Date("2027-01-13T12:00:00Z"), "Europe/London")).toEqual({ isoWeek: "2027-W02", sendAt: new Date("2027-01-11T09:00:00Z") });
  });
  test("sign-up nudges 2 and 5 days after signing up, at 9am local", () => {
    expect(iso(signupNudgeTimes(new Date("2027-01-10T10:00:00Z"), "Europe/London"))).toEqual([
      ["nudge2d", "2027-01-12T09:00:00.000Z"], ["nudge5d", "2027-01-15T09:00:00.000Z"],
    ]);
  });
  test("nudges to finish paying 1 and 3 days later, at 9am local, counting local days", () => {
    expect(iso(finishPaymentTimes(new Date("2027-01-10T18:59:00Z"), "Asia/Karachi"))).toEqual([ // 23:59 on the 10th there
      ["nudge1d", "2027-01-11T04:00:00.000Z"], ["nudge3d", "2027-01-13T04:00:00.000Z"],
    ]);
    expect(iso(finishPaymentTimes(new Date("2027-01-10T19:01:00Z"), "Asia/Karachi"))).toEqual([ // 00:01 on the 11th
      ["nudge1d", "2027-01-12T04:00:00.000Z"], ["nudge3d", "2027-01-14T04:00:00.000Z"],
    ]);
  });
});
