import { eq } from "drizzle-orm";
import { vi } from "vitest";
import type { Db } from "@/db/client";
import { courses } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import { connectSafepay } from "@/services/safepay/accounts";
import { FakeSafepay } from "./fake-safepay";
import { seedAcademy, type Seed } from "./fixtures";

export const WEBHOOK_SECRET = "whsec-for-tests";

/** The settings Safepay needs, with a stand-in answering instead of Safepay. */
export function standInForSafepay(now: Date): FakeSafepay {
  vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 7).toString("base64"));
  const fake = new FakeSafepay(() => now);
  vi.stubGlobal("fetch", fake.fetch);
  return fake;
}

/** seedAcademy as a Pakistani academy whose owner has connected Safepay. */
export async function safepayAcademy(db: Db, now: Date, opts: { paymentPlan?: PaymentPlan } = {}): Promise<{ s: Seed; fake: FakeSafepay }> {
  const fake = standInForSafepay(now);
  const s = await seedAcademy(db, { country: "PK", currency: "PKR", timeZone: "Asia/Karachi" });
  if (opts.paymentPlan) {
    [s.course] = await db.update(courses).set({ paymentPlan: opts.paymentPlan }).where(eq(courses.id, s.course.id)).returning();
  }
  await connectSafepay(db, s.owner, { ...fake.account(), webhookSecret: WEBHOOK_SECRET }, now);
  return { s, fake };
}
