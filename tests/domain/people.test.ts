import { describe, expect, test } from "vitest";
import { ageOn, normalizePhone, todayIn } from "@/domain/people";

describe("people", () => {
  test("age turns over on the birthday", () => {
    expect(ageOn("2009-03-10", "2027-03-09")).toBe(17);
    expect(ageOn("2009-03-10", "2027-03-10")).toBe(18);
  });
  test("phones become E.164 using the academy's country", () => {
    expect(normalizePhone("0300 1234567", "PK")).toBe("+923001234567");
    expect(normalizePhone("07911 123456", "GB")).toBe("+447911123456");
    expect(normalizePhone("12", "AE")).toBeNull();
  });
  test("today is the local date in the given zone", () => {
    expect(todayIn("Asia/Karachi", new Date("2027-01-01T20:00:00Z"))).toBe("2027-01-02");
  });
});
