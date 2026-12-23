import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Secrets the app has to read back, such as an academy's Safepay keys, encrypted with SECRETS_KEY.
 * `context` ties a secret to its owner: moved to another academy's row, it won't open.
 */
const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const siteKey = () => Buffer.from(process.env.SECRETS_KEY ?? "", "base64");

/** False until SECRETS_KEY holds 32 random bytes in base64. */
export const canKeepSecrets = () => siteKey().length === 32;

function requiredKey(): Buffer {
  if (!canKeepSecrets()) throw new Error("SECRETS_KEY must be 32 random bytes in base64");
  return siteKey();
}

export function sealSecret(plain: string, context: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, requiredKey(), nonce, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(context));
  const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString("base64");
}

/** False for a secret sealed with a SECRETS_KEY this site no longer has. */
export function opens(sealed: string, context: string): boolean {
  try {
    openSecret(sealed, context);
    return true;
  } catch {
    return false;
  }
}

/** Throws unless the secret was sealed with this site's key, for this context, and hasn't been changed since. */
export function openSecret(sealed: string, context: string): string {
  const bytes = Buffer.from(sealed, "base64");
  const [nonce, tag, secret] = [bytes.subarray(0, NONCE_BYTES), bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES), bytes.subarray(NONCE_BYTES + TAG_BYTES)];
  const decipher = createDecipheriv(ALGORITHM, requiredKey(), nonce, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(context)).setAuthTag(tag);
  return Buffer.concat([decipher.update(secret), decipher.final()]).toString("utf8");
}
