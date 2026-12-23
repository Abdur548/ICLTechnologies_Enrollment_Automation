import { defineConfig } from "@playwright/test";

const PORT = 3100;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 180_000,
  workers: 1,
  // Uses the installed Chrome (set PW_CHANNEL=msedge for Edge, or "" for Playwright's own browser).
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", channel: process.env.PW_CHANNEL ?? "chrome" },
  webServer: {
    command: "npx tsx scripts/e2e-server.ts",
    env: { E2E_FAKE_SAFEPAY: "1" }, // a stand-in plays Safepay: no automated test ever calls the real one
    url: `http://localhost:${PORT}/login`,
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
