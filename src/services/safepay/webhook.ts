import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { autopays, safepayAccounts, safepayPayments } from "@/db/schema";
import { waitAtMost } from "../wait";
import { safepayAccountOf } from "./accounts";
import { checkPayments } from "./sync";

/** Safepay gives up on us after 10 seconds, and sends the notification again later. */
const ANSWER_WITHIN_MS = 8_000;

/**
 * Safepay's guide signs the body as it is sent. Its older pages and its own library sign the body,
 * or only its data, written out again. Without the academy's secret, nobody can make any of them.
 */
export function signatureMatches(rawBody: string, signature: string | null, secret: string): boolean {
  const given = Buffer.from(signature ?? "", "hex");
  const body = parsed(rawBody) as { data?: unknown } | null;
  return [rawBody, JSON.stringify(body), JSON.stringify(body?.data)].some((text) => {
    if (text === undefined) return false;
    const expected = createHmac("sha512", secret).update(text).digest();
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const name = z.string().nullish().catch(null);
const about = z.object({ tracker: name, plan_id: name, id: name, reference: z.uuid().nullish().catch(null) });
const notification = z.object({ merchant_api_key: z.string(), data: about.nullish().catch(null) });

/**
 * Safepay says that something happened. That is only ever a hint: we then ask Safepay itself, the
 * same way as everywhere else. The answer is the HTTP status; anything but 200 makes Safepay try again.
 */
export async function handleNotification(db: Db, rawBody: string, signature: string | null, now: Date = new Date()): Promise<200 | 400 | 401 | 503> {
  const body = notification.safeParse(parsed(rawBody));
  if (!body.success) return 400;
  const { merchant_api_key, data } = body.data;
  const [owner] = await db.select({ academyId: safepayAccounts.academyId }).from(safepayAccounts).where(eq(safepayAccounts.publicKey, merchant_api_key));
  const account = owner && (await safepayAccountOf(db, owner.academyId));
  if (!account?.webhookSecret || !signatureMatches(rawBody, signature, account.webhookSecret)) return 401;

  const ours = data && (await whatItIsAbout(db, owner.academyId, data));
  if (!ours) return 200; // the academy may use its Safepay account for other things too
  try {
    const checked = await waitAtMost(ANSWER_WITHIN_MS, checkPayments(db, ours.enrollmentId, now, { include: ours.id }).then(() => true));
    return checked ? 200 : 503;
  } catch (e) {
    console.error(`Safepay's notification about enrollment ${ours.enrollmentId} could not be checked`, e);
    return 503;
  }
}

/** The payment or automatic payments it is about, looked for only among this academy's own. */
async function whatItIsAbout(db: Db, academyId: string, data: z.infer<typeof about>): Promise<{ enrollmentId: string; id: string } | undefined> {
  const { tracker, plan_id, id, reference } = data;
  if (tracker) {
    const [payment] = await db.select({ enrollmentId: safepayPayments.enrollmentId, id: safepayPayments.ref })
      .from(safepayPayments).where(and(eq(safepayPayments.academyId, academyId), eq(safepayPayments.ref, tracker)));
    if (payment) return payment;
  }
  const named = [
    plan_id ? eq(autopays.planId, plan_id) : undefined,
    id ? eq(autopays.subscriptionId, id) : undefined,
    reference ? eq(autopays.id, reference) : undefined,
  ].filter((x) => x !== undefined);
  if (named.length === 0) return undefined; // without this, or() would match every row
  const [autopay] = await db.select({ enrollmentId: autopays.enrollmentId, id: autopays.id })
    .from(autopays).where(and(eq(autopays.academyId, academyId), or(...named)));
  return autopay;
}
