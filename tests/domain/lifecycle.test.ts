import { describe, expect, test } from "vitest";
import { InvalidTransitionError, nextState } from "@/domain/lifecycle";

describe("nextState", () => {
  test("the happy path", () => {
    expect(nextState("lead", "submit_details")).toBe("details_submitted");
    expect(nextState("details_submitted", "submit_details")).toBe("details_submitted");
    expect(nextState("details_submitted", "confirm")).toBe("confirmed");
    expect(nextState("confirmed", "first_payment")).toBe("paid");
    expect(nextState("paid", "enroll")).toBe("enrolled");
  });
  test("cannot confirm a lead", () => {
    expect(() => nextState("lead", "confirm")).toThrow(InvalidTransitionError);
  });
  test("cannot pay again once enrolled", () => {
    expect(() => nextState("enrolled", "first_payment")).toThrow(InvalidTransitionError);
  });
  test("cannot resubmit details after confirming", () => {
    expect(() => nextState("confirmed", "submit_details")).toThrow(InvalidTransitionError);
  });
});
