import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isUniqueViolation } from "@/db/errors";
import { safepayAccounts } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { academyOf, loadAcademy } from "../access";
import { ForbiddenError, ValidationError } from "../errors";
import { canKeepSecrets, openSecret, sealSecret } from "../secrets";
import { appUrl } from "../tokens";
import { safepayApi, SafepayError, type SafepayApi } from "./client";
import { safepayEnv, type SafepayEnv } from "./config";

/** Rs 100: Safepay's smallest sensible payment, used to prove a pair of keys. Nobody is ever sent to pay it. */
const KEY_CHECK_MINOR = 100_00;

export type SafepayAccount = { publicKey: string; webhookSecret: string | null; connectedAt: Date; api: SafepayApi };

/** What was opened with an earlier Safepay account means nothing to this one. */
export const openedWith = (account: SafepayAccount, row: { openedAt: Date }) => row.openedAt >= account.connectedAt;

/** The Safepay this site uses. Null when card payments are off here, or there is no key to protect secrets with. */
export const siteEnv = (): SafepayEnv | null => (canKeepSecrets() ? safepayEnv() : null);

function requireOwner(actor: Actor): string {
  if (actor.role !== "owner") throw new ForbiddenError("Only the owner can do this");
  return academyOf(actor);
}

/** An account from the other environment doesn't count: test cards must never enroll anyone on the live site. */
async function accountRow(db: Db, academyId: string) {
  const env = siteEnv();
  if (!env) return null;
  const [row] = await db.select().from(safepayAccounts).where(and(eq(safepayAccounts.academyId, academyId), eq(safepayAccounts.environment, env)));
  return row ?? null;
}

const refused = (e: unknown) => e instanceof SafepayError && e.status !== null && e.status >= 400 && e.status < 500;
const looksLikeAKey = (text: string) => /^[\x21-\x7e]+$/.test(text);

/** Ask Safepay whether it knows these keys, and that both belong to the same account. */
async function checkKeys(keys: { publicKey: string; secretKey: string }, env: SafepayEnv): Promise<void> {
  const wrongSecret = new ValidationError("safepay_keys", "Safepay didn't accept the secret key. Copy it again from Developers in your Safepay dashboard.");
  const wrongPublic = new ValidationError("safepay_public_key", "Safepay didn't accept the public key. It must come from the same Safepay account.");
  if (!looksLikeAKey(keys.secretKey)) throw wrongSecret;
  if (!looksLikeAKey(keys.publicKey)) throw wrongPublic;
  const api = safepayApi(keys, env);
  await api.token().catch((e) => { throw refused(e) ? wrongSecret : e; });
  const made = await api.createPayment({ amountMinor: KEY_CHECK_MINOR, orderId: "key-check" }).catch((e) => { throw refused(e) ? wrongPublic : e; });
  const read = await api.getPayment(made.ref);
  if (made.publicKey !== keys.publicKey || read.publicKey !== keys.publicKey) throw wrongPublic;
}

/** Save an academy's Safepay keys, once Safepay itself has accepted them. */
export async function connectSafepay(
  db: Db, actor: Actor, input: { publicKey: string; secretKey: string; webhookSecret: string | null }, now: Date = new Date(),
): Promise<void> {
  const academy = await loadAcademy(db, requireOwner(actor));
  const env = siteEnv();
  if (!env) throw new ValidationError("safepay_off", "Safepay isn't switched on for this site yet. Contact ICL.");
  if (academy.country !== "PK" || academy.currency !== "PKR") {
    throw new ValidationError("safepay_pk_only", "Safepay is for academies in Pakistan that charge in rupees.");
  }
  const keys = { publicKey: input.publicKey.trim(), secretKey: input.secretKey.trim() };
  const webhookSecret = input.webhookSecret?.trim() || null;
  if (env === "production" && !webhookSecret) {
    throw new ValidationError("webhook_secret_required", "Add the shared secret from Developers > Endpoints. The live site needs it.");
  }
  await checkKeys(keys, env);

  const account = {
    environment: env,
    publicKey: keys.publicKey,
    secretKey: sealSecret(keys.secretKey, academy.id),
    webhookSecret: webhookSecret && sealSecret(webhookSecret, academy.id),
    connectedAt: now,
  };
  try {
    await db.insert(safepayAccounts).values({ academyId: academy.id, ...account }).onConflictDoUpdate({ target: safepayAccounts.academyId, set: account });
  } catch (e) {
    if (!isUniqueViolation(e, "safepay_accounts_public_key")) throw e;
    throw new ValidationError("safepay_in_use", "This Safepay account is already connected to another academy.");
  }
}

export async function disconnectSafepay(db: Db, actor: Actor, now: Date = new Date()): Promise<void> {
  await db.delete(safepayAccounts).where(eq(safepayAccounts.academyId, requireOwner(actor)));
}

/** What the owner's Settings page shows. It never includes a secret. */
export async function safepayConnection(
  db: Db, actor: Actor,
): Promise<{ state: "off" | "not_connected" | "connected"; env: SafepayEnv | null; publicKeyEnd: string | null; notificationUrl: string }> {
  const row = await accountRow(db, requireOwner(actor));
  const env = siteEnv();
  return {
    state: !env ? "off" : row ? "connected" : "not_connected",
    env,
    publicKeyEnd: row?.publicKey.slice(-4) ?? null,
    notificationUrl: appUrl("/api/safepay/webhook"),
  };
}

export async function isSafepayConnected(db: Db, academyId: string): Promise<boolean> {
  return (await accountRow(db, academyId)) !== null;
}

/** An academy's own way to talk to Safepay, or null when it has none on this site. */
export async function safepayAccountOf(db: Db, academyId: string): Promise<SafepayAccount | null> {
  const row = await accountRow(db, academyId);
  if (!row) return null;
  return {
    publicKey: row.publicKey,
    webhookSecret: row.webhookSecret && openSecret(row.webhookSecret, academyId),
    connectedAt: row.connectedAt,
    api: safepayApi({ publicKey: row.publicKey, secretKey: openSecret(row.secretKey, academyId) }, row.environment),
  };
}
