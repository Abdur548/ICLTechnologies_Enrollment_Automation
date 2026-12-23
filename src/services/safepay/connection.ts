import { and, countDistinct, eq, gte, inArray, isNotNull, ne } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isUniqueViolation } from "@/db/errors";
import { autopays, enrollments, safepayAccounts, safepayPayments } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { academyOf, loadAcademy } from "../access";
import { ForbiddenError, ValidationError } from "../errors";
import { sealSecret } from "../secrets";
import { appUrl } from "../tokens";
import { isSafepayConnected, savedAccount, siteEnv } from "./accounts";
import { closeCheckout } from "./checkout";
import { safepayApi, SafepayError, type SafepayApi } from "./client";
import { safepayEnv, type SafepayEnv } from "./config";

/** An academy's connection with its own Safepay account: made, changed and ended by the owner. */

/** Rs 100: Safepay's smallest sensible payment, used to prove a pair of keys. Nobody is ever sent to pay it. */
const KEY_CHECK_MINOR = 100_00;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How many students to ask Safepay about at the same time. */
const AT_ONCE = 5;

const MAY_CHARGE = inArray(autopays.status, ["active", "failing", "stopping"]);

function requireOwner(actor: Actor): string {
  if (actor.role !== "owner") throw new ForbiddenError("Only the owner can do this");
  return academyOf(actor);
}

const refused = (e: unknown) => e instanceof SafepayError && e.status !== null && e.status >= 400 && e.status < 500;
const looksLikeAKey = (text: string) => /^[\x21-\x7e]+$/.test(text);

/** Ask Safepay whether it knows these keys, and that both belong to the same account. */
async function checkKeys(keys: { publicKey: string; secretKey: string }, env: SafepayEnv): Promise<SafepayApi> {
  const wrongSecret = new ValidationError("safepay_keys", "Safepay didn't accept the secret key. Copy it again from Developers in your Safepay dashboard.");
  const wrongPublic = new ValidationError("safepay_public_key", "Safepay didn't accept the public key. It must come from the same Safepay account.");
  if (!looksLikeAKey(keys.secretKey)) throw wrongSecret;
  if (!looksLikeAKey(keys.publicKey)) throw wrongPublic;
  const api = safepayApi(keys, env);
  await api.token().catch((e) => { throw refused(e) ? wrongSecret : e; });
  const made = await api.createPayment({ amountMinor: KEY_CHECK_MINOR, orderId: "key-check" }).catch((e) => { throw refused(e) ? wrongPublic : e; });
  const read = await api.getPayment(made.ref);
  if (made.publicKey !== keys.publicKey || read.publicKey !== keys.publicKey) throw wrongPublic;
  return api;
}

/** Whether these keys open the account where this academy's automatic payments run. */
async function opensOurAccount(db: Db, academyId: string, api: SafepayApi): Promise<boolean> {
  const [running] = await db.select({ id: autopays.subscriptionId }).from(autopays)
    .where(and(eq(autopays.academyId, academyId), MAY_CHARGE, isNotNull(autopays.subscriptionId))).limit(1);
  if (!running) return false;
  try {
    await api.getSubscription(running.id!);
    return true;
  } catch (e) {
    if (refused(e)) return false;
    throw e;
  }
}

/**
 * Save an academy's Safepay keys, once Safepay itself has accepted them. New keys for the same
 * account change nothing else. Moving to a different account is refused while students are paying
 * through the old one.
 */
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
  const api = await checkKeys(keys, env);
  const current = await savedAccount(db, academy.id);
  const same = current && (current.publicKey === keys.publicKey || (await opensOurAccount(db, academy.id, api))) ? current : null;

  const given = input.webhookSecret?.trim();
  const webhookSecret = given ? sealSecret(given, academy.id) : (same?.webhookSecret ?? null);
  if (env === "production" && !webhookSecret) {
    throw new ValidationError("webhook_secret_required", "Add the shared secret from Developers > Endpoints. The live site needs it.");
  }
  if (!same) await stopTakingPayments(db, academy.id, now);

  const account = {
    environment: env, publicKey: keys.publicKey, secretKey: sealSecret(keys.secretKey, academy.id), webhookSecret, connectedAt: same?.connectedAt ?? now,
  };
  try {
    await db.transaction(async (tx) => {
      if (!same) await forgetUnfinished(tx, academy.id, now);
      await tx.insert(safepayAccounts).values({ academyId: academy.id, ...account }).onConflictDoUpdate({ target: safepayAccounts.academyId, set: account });
    });
  } catch (e) {
    if (!isUniqueViolation(e, "safepay_accounts_public_key")) throw e;
    throw new ValidationError("safepay_in_use", "This Safepay account is already connected to another academy.");
  }
}

/** Forget the academy's keys. Refused while students are paying through that account. */
export async function disconnectSafepay(db: Db, actor: Actor, now: Date = new Date()): Promise<void> {
  const academyId = requireOwner(actor);
  await stopTakingPayments(db, academyId, now);
  await db.transaction(async (tx) => {
    await forgetUnfinished(tx, academyId, now);
    await tx.delete(safepayAccounts).where(eq(safepayAccounts.academyId, academyId));
  });
}

/** What the owner's Settings page shows. It never includes a secret. */
export async function safepayConnection(
  db: Db, actor: Actor,
): Promise<{ state: "off" | "not_connected" | "connected"; env: SafepayEnv | null; publicKeyEnd: string | null; notificationUrl: string }> {
  const row = await savedAccount(db, requireOwner(actor));
  const env = siteEnv();
  return {
    state: !env ? "off" : row ? "connected" : "not_connected",
    env,
    publicKeyEnd: row?.publicKey.slice(-4) ?? null,
    notificationUrl: appUrl("/api/safepay/webhook"),
  };
}

/** Refuse while Safepay may still take money for this academy: there would be nobody left to notice it. */
export async function assertNoPaymentsRunning(db: Db, academyId: string, now: Date): Promise<void> {
  const [account] = await db.select().from(safepayAccounts).where(eq(safepayAccounts.academyId, academyId));
  // Safepay's test mode charges nobody, so what was tried out there doesn't hold up a live site.
  if (!account || (account.environment === "sandbox" && safepayEnv() === "production")) return;

  const [running] = await db.select({ students: countDistinct(enrollments.studentId) }).from(autopays)
    .innerJoin(enrollments, eq(enrollments.id, autopays.enrollmentId))
    .where(and(eq(autopays.academyId, academyId), MAY_CHARGE));
  if (running.students > 0) {
    throw new ValidationError("autopays_running",
      `Automatic payments are still running for ${running.students} of this academy's students. Stop them first: they would be charged without notice.`);
  }
  // Safepay's pages stop working an hour after we send somebody there.
  if ((await unfinishedSince(db, academyId, new Date(now.getTime() - HOUR_MS))).length > 0) throw inProgress();
}

const inProgress = () => new ValidationError("payment_in_progress", "A student is paying right now. Try again in an hour.");

/** Enrollments with a payment or an approval that was opened since then and hasn't come to anything yet. */
async function unfinishedSince(db: Db, academyId: string, since: Date): Promise<string[]> {
  const payments = await db.select({ id: safepayPayments.enrollmentId }).from(safepayPayments)
    .where(and(eq(safepayPayments.academyId, academyId), eq(safepayPayments.status, "open"), gte(safepayPayments.openedAt, since)));
  const approvals = await db.select({ id: autopays.enrollmentId }).from(autopays)
    .where(and(eq(autopays.academyId, academyId), eq(autopays.status, "awaiting_approval"), gte(autopays.openedAt, since)));
  return [...new Set([...payments, ...approvals].map((x) => x.id))];
}

/**
 * Before an academy leaves its Safepay account, or is switched off. Nothing may be running. What
 * students started lately and didn't finish is looked at once more, and closed at Safepay: it
 * tries a declined first charge again the next day, and nobody would be here to notice.
 */
export async function stopTakingPayments(db: Db, academyId: string, now: Date): Promise<void> {
  await assertNoPaymentsRunning(db, academyId, now);
  if (!(await isSafepayConnected(db, academyId))) return;
  const unfinished = await unfinishedSince(db, academyId, new Date(now.getTime() - 2 * DAY_MS)); // nothing comes of older ones
  if (unfinished.length === 0) return;
  try {
    for (let i = 0; i < unfinished.length; i += AT_ONCE) {
      const closed = await Promise.all(unfinished.slice(i, i + AT_ONCE).map((id) => closeCheckout(db, id, now)));
      if (closed.includes(false)) throw inProgress();
    }
  } catch (e) {
    if (!(e instanceof SafepayError && e.keysRejected)) throw e; // with keys that no longer work, there is nobody to ask
  }
  await assertNoPaymentsRunning(db, academyId, now); // one of them may have gone through after all
}

/** The next account knows nothing about what was started with this one, so students start again. */
async function forgetUnfinished(tx: Db, academyId: string, now: Date): Promise<void> {
  await tx.update(autopays).set({ status: "ended", endReason: "abandoned", endedAt: now })
    .where(and(eq(autopays.academyId, academyId), ne(autopays.status, "ended")));
  await tx.update(safepayPayments).set({ status: "abandoned" }).where(and(eq(safepayPayments.academyId, academyId), eq(safepayPayments.status, "open")));
}
