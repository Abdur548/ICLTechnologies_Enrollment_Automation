import { afterEach, beforeEach, vi } from "vitest";

/** No automated test may reach the network. Tests that talk to Safepay swap in the stand-in's fetch. */
beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("Tests may not use the network");
  });
});
afterEach(() => vi.unstubAllEnvs());
