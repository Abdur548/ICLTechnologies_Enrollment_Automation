import { and, asc, eq, gt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, outbox } from "@/db/schema";
import type { MessageJob } from "@/domain/messages";

/** Queue a message job for n8n. A job whose key is already queued is ignored. */
export async function enqueue(tx: Db, job: MessageJob): Promise<void> {
  await tx.insert(outbox).values({ academyId: job.academyId, key: job.key, job }).onConflictDoNothing({ target: outbox.key });
}

export async function readOutbox(db: Db, afterId: number, limit: number): Promise<{ id: number; job: MessageJob }[]> {
  return db
    .select({ id: outbox.id, job: outbox.job })
    .from(outbox)
    .innerJoin(academies, eq(academies.id, outbox.academyId))
    .where(and(gt(outbox.id, afterId), eq(academies.active, true)))
    .orderBy(asc(outbox.id))
    .limit(limit);
}
