import { describe, expect, test } from "vitest";
import { InvalidTransitionError, nextState } from "@/domain/lifecycle";

describe("nextState", () => {
  test("the happy path", () => {
    expect(nextState("confirmed", "first_payment")).toBe("paid");
    expect(nextState("paid", "enroll")).toBe("enrolled");
  });
  test("cannot enroll before the first payment", () => {
    expect(() => nextState("confirmed", "enroll")).toThrow(InvalidTransitionError);
  });
  test("cannot pay again once enrolled", () => {
    expect(() => nextState("enrolled", "first_payment")).toThrow(InvalidTransitionError);
  });
});
