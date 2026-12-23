import { expect, test } from "vitest";

test("no automated test can reach the network by accident", async () => {
  await expect(fetch("https://example.com")).rejects.toThrow("Tests may not use the network");
});
