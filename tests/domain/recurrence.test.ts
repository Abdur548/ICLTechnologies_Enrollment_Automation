import { describe, expect, test } from "vitest";
import { expandRecurrence, InvalidRecurrenceError } from "@/domain/recurrence";

describe("expandRecurrence", () => {
  test("7pm London stays 7pm local across the March 2027 clock change", () => {
    expect(
      expandRecurrence({ weekdays: [2, 4], localTime: "19:00", timeZone: "Europe/London", fromDate: "2027-03-23", toDate: "2027-04-01" }).map((d) => d.toISOString()),
    ).toEqual(["2027-03-23T19:00:00.000Z", "2027-03-25T19:00:00.000Z", "2027-03-30T18:00:00.000Z", "2027-04-01T18:00:00.000Z"]);
  });
  test("end before start is invalid", () => {
    expect(() => expandRecurrence({ weekdays: [1], localTime: "10:00", timeZone: "Asia/Karachi", fromDate: "2027-02-01", toDate: "2027-01-01" })).toThrow(InvalidRecurrenceError);
  });
  test("no weekdays is invalid", () => {
    expect(() => expandRecurrence({ weekdays: [], localTime: "10:00", timeZone: "Asia/Karachi", fromDate: "2027-01-01", toDate: "2027-02-01" })).toThrow(InvalidRecurrenceError);
  });
  test("more than 200 sessions is invalid", () => {
    expect(() => expandRecurrence({ weekdays: [1, 2, 3, 4, 5, 6, 7], localTime: "10:00", timeZone: "Asia/Karachi", fromDate: "2027-01-01", toDate: "2027-12-31" })).toThrow(InvalidRecurrenceError);
  });
});
