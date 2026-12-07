import { describe, expect, test } from "vitest";
import { formatMoney, localInputToUtc, parseMinutesList, parseMoney, summariseSchedule, utcToLocalInput } from "@/domain/format";

describe("money", () => {
  test("parses typed amounts into minor units", () => {
    expect(parseMoney("300")).toBe(30000);
    expect(parseMoney("1,250.5")).toBe(125050);
    expect(parseMoney("0.07")).toBe(7);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("-5")).toBeNull();
    expect(parseMoney("1.234")).toBeNull();
  });
  test("formats minor units in the academy's currency", () => {
    expect(formatMoney(30000, "GBP")).toBe("£300.00");
    expect(formatMoney(125050, "PKR")).toMatch(/1,250\.50/);
  });
});

describe("local date-time inputs", () => {
  test("a London 7pm in summer is 6pm UTC", () => {
    expect(localInputToUtc("2027-06-01T19:00", "Europe/London")?.toISOString()).toBe("2027-06-01T18:00:00.000Z");
  });
  test("round-trips back to the input format", () => {
    expect(utcToLocalInput(new Date("2027-06-01T18:00:00Z"), "Europe/London")).toBe("2027-06-01T19:00");
  });
  test("rubbish is null", () => {
    expect(localInputToUtc("", "Europe/London")).toBeNull();
  });
});

describe("parseMinutesList", () => {
  test("reads a comma list of minutes, largest first", () => {
    expect(parseMinutesList("60, 1440")).toEqual([1440, 60]);
    expect(parseMinutesList("")).toEqual([]);
    expect(parseMinutesList("60, soon")).toBeNull();
    expect(parseMinutesList("50000")).toBeNull();
  });
});

describe("summariseSchedule", () => {
  const at = (...isos: string[]) => isos.map((iso) => new Date(iso));
  test("the same time on two days", () => {
    expect(summariseSchedule(at("2027-01-12T19:00:00Z", "2027-01-14T19:00:00Z", "2027-01-19T19:00:00Z"), "Europe/London")).toBe("Tue & Thu, 7pm");
  });
  test("one day, with minutes", () => {
    expect(summariseSchedule(at("2027-01-11T17:30:00Z"), "Europe/London")).toBe("Mon, 5:30pm");
  });
  test("different times on different days", () => {
    expect(summariseSchedule(at("2027-01-12T19:00:00Z", "2027-01-14T17:00:00Z"), "Europe/London")).toBe("Tue 7pm, Thu 5pm");
  });
  test("three days at one time", () => {
    expect(summariseSchedule(at("2027-01-15T19:00:00Z", "2027-01-11T19:00:00Z", "2027-01-13T19:00:00Z"), "Europe/London")).toBe("Mon, Wed & Fri, 7pm");
  });
  test("local time holds across summer time, and noon reads 12pm", () => {
    expect(summariseSchedule(at("2027-06-01T18:00:00Z", "2027-01-12T19:00:00Z"), "Europe/London")).toBe("Tue, 7pm");
    expect(summariseSchedule(at("2027-01-16T12:00:00Z"), "Europe/London")).toBe("Sat, 12pm");
  });
  test("no classes", () => {
    expect(summariseSchedule([], "Europe/London")).toBe("");
  });
});
