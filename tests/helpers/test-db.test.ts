import { expect, test } from "vitest";
import { academies, outbox } from "@/db/schema";
import type { MessageJob } from "@/domain/messages";
import { createTestDb } from "./test-db";

const academy = { name: "A", slug: "a", timeZone: "Europe/London", currency: "GBP", country: "GB" } as const;

test("each test starts with an empty database, and an earlier test's handle stops working", async () => {
  const first = await createTestDb();
  const [a] = await first.insert(academies).values(academy).returning();
  const row = (academyId: string) => ({ academyId, key: "k", job: { key: "k" } as MessageJob });
  await first.insert(outbox).values(row(a.id));

  const second = await createTestDb();
  expect(await second.select().from(academies)).toEqual([]);
  const [b] = await second.insert(academies).values(academy).returning();
  const [job] = await second.insert(outbox).values(row(b.id)).returning();
  expect(job.id).toBe(1); // the counter starts again too
  await expect((async () => first.select().from(academies))()).rejects.toThrow();
});
