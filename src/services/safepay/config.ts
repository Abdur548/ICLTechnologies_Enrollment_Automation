/** Which Safepay this site talks to. Read every time, so a change of settings needs no code. */
export type SafepayEnv = "sandbox" | "production";

const HOSTS: Record<SafepayEnv, { api: string; checkout: string }> = {
  sandbox: { api: "https://sandbox.api.getsafepay.com", checkout: "https://sandbox.api.getsafepay.com" },
  production: { api: "https://api.getsafepay.com", checkout: "https://getsafepay.com" },
};

/**
 * Null means card payments are off. A live site has to name the one it uses: left unset or
 * misspelt there, nothing is charged, so Safepay's test cards can never enroll anyone.
 */
export function safepayEnv(): SafepayEnv | null {
  const chosen = process.env.SAFEPAY_ENV;
  if (!chosen) return process.env.NODE_ENV === "production" ? null : "sandbox";
  return chosen === "sandbox" || chosen === "production" ? chosen : null;
}

/** SAFEPAY_URL points automated browser tests at a stand-in. It never works with real money or on a live site. */
export function safepayHosts(env: SafepayEnv): { api: string; checkout: string } {
  const standIn = process.env.SAFEPAY_URL;
  if (standIn && env === "sandbox" && process.env.NODE_ENV !== "production") return { api: standIn, checkout: standIn };
  return HOSTS[env];
}

/** Sandbox only: charge every few minutes instead of every month, to watch a whole course in one sitting. */
export function testIntervalMinutes(): number | null {
  if (safepayEnv() !== "sandbox") return null;
  const minutes = Number(process.env.SAFEPAY_TEST_INTERVAL_MINUTES);
  return Number.isInteger(minutes) && minutes > 0 ? minutes : null;
}
