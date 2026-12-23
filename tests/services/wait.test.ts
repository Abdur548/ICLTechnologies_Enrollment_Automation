import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { waitAtMost } from "@/services/wait";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test("gives the answer, or null once it has waited long enough", async () => {
  const quick = waitAtMost(4000, after(3999, "paid"));
  const slow = waitAtMost(4000, after(4001, "paid"));
  await vi.advanceTimersByTimeAsync(4001);
  expect([await quick, await slow]).toEqual(["paid", null]);
  expect(vi.getTimerCount()).toBe(0);
});

test("a failure is passed on", async () => {
  await expect(waitAtMost(4000, Promise.reject(new Error("no answer")))).rejects.toThrow("no answer");
  expect(vi.getTimerCount()).toBe(0);
});
