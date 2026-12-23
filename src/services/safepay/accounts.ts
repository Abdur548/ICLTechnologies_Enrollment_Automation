import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { safepayAccounts } from "@/db/schema";
import { canKeepSecrets, openSecret } from "../secrets";
import { safepayApi, type SafepayApi } from "./client";
import { safepayEnv, type SafepayEnv } from "./config";

export type SafepayAccount = { publicKey: string; webhookSecret: string | null; connectedAt: Date; api: SafepayApi };

/** What was opened with an earlier Safepay account means nothing to this one. */
export const openedWith = (account: SafepayAccount, row: { openedAt: Date }) => row.openedAt >= account.connectedAt;

/** The Safepay this site uses. Null when card payments are off here, or there is no key to protect secrets with. */
export const siteEnv = (): SafepayEnv | null => (canKeepSecrets() ? safepayEnv() : null);

/** An account from the other environment doesn't count: test cards must never enroll anyone on the live site. */
export async function savedAccount(db: Db, academyId: string): Promise<typeof safepayAccounts.$inferSelect | null> {
  const env = siteEnv();
  if (!env) return null;
  const [row] = await db.select().from(safepayAccounts).where(and(eq(safepayAccounts.academyId, academyId), eq(safepayAccounts.environment, env)));
  return row ?? null;
}

export async function isSafepayConnected(db: Db, academyId: string): Promise<boolean> {
  return (await savedAccount(db, academyId)) !== null;
}

/** An academy's own way to talk to Safepay, or null when it has none on this site. */
export async function safepayAccountOf(db: Db, academyId: string): Promise<SafepayAccount | null> {
  const row = await savedAccount(db, academyId);
  if (!row) return null;
  return {
    publicKey: row.publicKey,
    webhookSecret: row.webhookSecret && openSecret(row.webhookSecret, academyId),
    connectedAt: row.connectedAt,
    api: safepayApi({ publicKey: row.publicKey, secretKey: openSecret(row.secretKey, academyId) }, row.environment),
  };
}
