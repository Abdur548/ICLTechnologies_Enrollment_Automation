import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, outbox } from "@/db/schema";
import type { MessageJob } from "@/domain/messages";

/** Queue a message job for n8n. A job whose key is already queued is ignored. */
export async function enqueue(tx: Db, job: MessageJob): Promise<void> {
  await tx.insert(outbox).values({ academyId: job.academyId, key: job.key, job }).onConflictDoNothing({ target: outbox.key });
}

/** Default hold-back before a job is readable. See readOutbox. */
export const OUTBOX_SETTLE_MS = 10_000;

/**
 * Jobs after a cursor, oldest first. Ids are handed out when a row is inserted, not when its
 * transaction commits, so a slow transaction can commit a lower id after a reader has moved past
 * it. Jobs are therefore readable only once they are OUTBOX_SETTLE_MS old (by the database clock).
 */
export async function readOutbox(
  db: Db, afterId: number, limit: number, opts: { now?: Date; settleMs?: number } = {},
): Promise<{ id: number; job: MessageJob }[]> {
  const settleMs = opts.settleMs ?? OUTBOX_SETTLE_MS;
  const cutoff = opts.now
    ? new Date(opts.now.getTime() - settleMs)
    : sql`now() - (${settleMs} * interval '1 millisecond')`;
  return db
    .select({ id: outbox.id, job: outbox.job })
    .from(outbox)
    .innerJoin(academies, eq(academies.id, outbox.academyId))
    .where(and(gt(outbox.id, afterId), eq(academies.active, true), lte(outbox.createdAt, cutoff)))
    .orderBy(asc(outbox.id))
    .limit(limit);
}
