import { describe, expect, test } from "vitest";
import {
  countdownText, describeApproval, describeAutopay, describePlan, formatMoney, localInputToUtc, parseMinutesList, parseMoney, summariseSchedule, utcToLocalInput,
} from "@/domain/format";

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
    expect(formatMoney(125050, "AED")).toBe("AED\u00a01,250.50");
    expect(formatMoney(1000000, "PKR")).toBe("Rs\u00a010,000.00");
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

const plan = (...amounts: number[]) => amounts.map((amountMinor, i) => ({ number: i + 1, amountMinor, dueDate: `2027-0${i + 1}-10` }));

describe("describePlan", () => {
  test("one payment", () => {
    expect(describePlan(plan(30000), "GBP")).toBe("£300.00 today");
  });
  test("equal monthly payments", () => {
    expect(describePlan(plan(10000, 10000, 10000), "GBP")).toBe("£100.00 today, then £100.00 a month for 2 months");
    expect(describePlan(plan(15000, 15000), "GBP")).toBe("£150.00 today, then £150.00 a month for 1 month");
  });
  test("a deposit, then monthly payments", () => {
    expect(describePlan(plan(5001, 8333, 8333, 8333), "GBP")).toBe("£50.01 today, then £83.33 a month for 3 months");
  });
});

describe("describeApproval", () => {
  const TODAY = "2027-01-10";
  test("starting now, it reads like the agreement", () => {
    for (const firstDueDate of [TODAY, "2027-01-05"]) {
      expect(describeApproval({ amountMinor: 10000, count: 3, firstDueDate }, TODAY, "PKR"))
        .toBe("Rs\u00a0100.00 now, then Rs\u00a0100.00 charged automatically on the same date each month, 2 times, through Safepay.");
    }
    expect(describeApproval({ amountMinor: 10000, count: 1, firstDueDate: TODAY }, TODAY, "PKR")).toBe("Rs\u00a0100.00 now, through Safepay.");
  });
  test("starting later, it names the date", () => {
    expect(describeApproval({ amountMinor: 8333, count: 3, firstDueDate: "2027-02-10" }, TODAY, "PKR"))
      .toBe("Rs\u00a083.33 on 10 Feb 2027, then the same on that date each month, 3 times in all, through Safepay.");
    expect(describeApproval({ amountMinor: 8333, count: 1, firstDueDate: "2027-02-10" }, TODAY, "PKR"))
      .toBe("Rs\u00a083.33 on 10 Feb 2027, through Safepay.");
  });
});

describe("describeAutopay", () => {
  const sentence = (...amounts: number[]) => describeAutopay(plan(...amounts), "PKR")?.replaceAll("\u00a0", " ") ?? null;
  test("spells out what is taken now, how much later, how often and by whom", () => {
    expect(sentence(1000000, 1000000, 1000000)).toBe(
      "Rs 10,000.00 now, then Rs 10,000.00 charged automatically on the same date each month, 2 times, through Safepay.",
    );
    expect(sentence(500100, 833300, 833300, 833300)).toBe(
      "Rs 5,001.00 now, then Rs 8,333.00 charged automatically on the same date each month, 3 times, through Safepay.",
    );
  });
  test("one later payment", () => {
    expect(sentence(1000000, 1000000)).toBe("Rs 10,000.00 now, then Rs 10,000.00 charged automatically one month later, through Safepay.");
  });
  test("a single payment has nothing automatic to agree to", () => {
    expect(sentence(3000000)).toBeNull();
  });
});

describe("countdownText", () => {
  const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h;
  test("days and hours when more than a day away", () => {
    expect(countdownText(2 * d + 4 * h + 59 * m)).toBe("Starts in 2d 4h");
  });
  test("hours and minutes on the day", () => {
    expect(countdownText(3 * h + 20 * m + 30 * s)).toBe("Starts in 3h 20m");
  });
  test("minutes and seconds in the last hour", () => {
    expect(countdownText(12 * m + 5 * s)).toBe("Starts in 12m 05s");
  });
  test("happening now once it has started", () => {
    expect(countdownText(0)).toBe("Happening now");
    expect(countdownText(-5 * m)).toBe("Happening now");
  });
});
