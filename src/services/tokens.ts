import { createHash, createHmac, randomBytes } from "node:crypto";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A random 32-byte token; only its hash is ever stored. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function appUrl(path: string): string {
  return new URL(path, process.env.APP_URL ?? "http://localhost:3000").toString();
}

function appSecret(): string {
  const secret = process.env.APP_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") throw new Error("APP_SECRET is not set");
  return "development-only-secret";
}

/**
 * A details-form token, derived from the enrollment and a version number so the app can
 * rebuild the link for reminders without storing it. Bumping the version retires old links.
 */
export function formToken(enrollmentId: string, version: number): { token: string; hash: string } {
  const token = createHmac("sha256", appSecret()).update(`form:${enrollmentId}:${version}`).digest("base64url");
  return { token, hash: hashToken(token) };
}

export const formUrl = (token: string) => appUrl(`/f/${token}`);
