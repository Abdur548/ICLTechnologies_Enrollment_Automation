import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { ValidationError } from "./errors";

export const MIN_PASSWORD = 8;

const N = 16384;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function scrypt(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCallback(password, salt, keyLength, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** A salted scrypt hash: `scrypt$N$r$p$salt$hash` (base64). The password itself is never stored. */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(plain, salt, KEY_BYTES, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/** True only when `plain` matches the stored hash. No password, or a damaged hash, never matches. */
export async function verifyPassword(plain: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  // Refuse parameters a damaged or hostile value could use to burn memory or CPU.
  const sane = Number.isInteger(n) && n >= 1024 && n <= 1 << 20 && (n & (n - 1)) === 0
    && Number.isInteger(r) && r >= 1 && r <= 32 && Number.isInteger(p) && p >= 1 && p <= 16;
  if (!sane) return false;
  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (salt.length === 0 || expected.length === 0) return false;
  try {
    const key = await scrypt(plain, salt, expected.length, { N: n, r, p, maxmem: 256 * n * r });
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

/** Rules for a password someone chooses (sign-up, reset, invite). */
export function checkNewPassword(plain: string): void {
  if (plain.length < MIN_PASSWORD) throw new ValidationError("weak_password", `Use at least ${MIN_PASSWORD} characters`);
}
