import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { enqueue, readOutbox } from "@/services/outbox";
import { academies } from "@/db/schema";
import type { MessageJob } from "@/domain/messages";

const job = (key: string, academyId: string): MessageJob => ({
  key, kind: "welcome", academyId, sendAt: "2027-01-01T00:00:00.000Z", to: [], channels: ["email"], data: {},
});

describe("outbox", () => {
  test("enqueueing the same key twice keeps one job", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enqueue(db, job("k1", s.academy.id));
    await enqueue(db, job("k1", s.academy.id));
    expect((await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job.key)).toEqual(["k1"]);
  });
  test("reads in order after a cursor", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enqueue(db, job("a", s.academy.id));
    await enqueue(db, job("b", s.academy.id));
    const [first] = await readOutbox(db, 0, 1, { settleMs: 0 });
    expect(first.job.key).toBe("a");
    expect((await readOutbox(db, first.id, 100, { settleMs: 0 })).map((r) => r.job.key)).toEqual(["b"]);
  });
  test("a job is held back for 10 seconds so a slower transaction can't be skipped", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enqueue(db, job("fresh", s.academy.id));
    expect(await readOutbox(db, 0, 100, { now: new Date(Date.now() + 1_000) })).toEqual([]);
    expect((await readOutbox(db, 0, 100, { now: new Date(Date.now() + 11_000) })).map((r) => r.job.key)).toEqual(["fresh"]);
  });
  test("jobs for a switched-off academy are not returned", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await enqueue(db, job("mine", s.academy.id));
    await enqueue(db, job("theirs", s.otherAcademy.id));
    await db.update(academies).set({ active: false }).where(eq(academies.id, s.otherAcademy.id));
    expect((await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job.key)).toEqual(["mine"]);
  });
});
