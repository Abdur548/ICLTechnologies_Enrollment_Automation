import { describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { autopays, enrollments, instalments, outbox, safepayPayments } from "@/db/schema";

describe("schema", () => {
  test("migrations apply and seedAcademy creates two separate academies", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    expect(s.academy.slug).toBe("bright");
    expect(s.otherAcademy.id).not.toBe(s.academy.id);
    expect(s.admin.academyId).toBeNull();
    expect(s.owner.academyId).toBe(s.academy.id);
    expect(s.course.academyId).toBe(s.academy.id);
  });

  test("an instalment number is unique within an enrollment", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const [e] = await db
      .insert(enrollments)
      .values({ academyId: s.academy.id, courseId: s.course.id, state: "confirmed" })
      .returning();
    const row = { academyId: s.academy.id, enrollmentId: e.id, number: 1, amountMinor: 100, dueDate: "2027-01-10", status: "due" as const };
    await db.insert(instalments).values(row);
    await expect(db.insert(instalments).values(row)).rejects.toThrow();
  });

  test("the old parent-details table and class-reminder setting are gone", async () => {
    const db = await createTestDb();
    const found = await db.execute(sql`
      select table_name as name from information_schema.tables where table_schema = 'public' and table_name = 'guardians'
      union all
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'academies' and column_name = 'class_reminders_to'`);
    expect((found as unknown as { rows: unknown[] }).rows).toEqual([]);
  });

  test("an enrollment has at most one live approval of automatic payments, and one open payment per instalment", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const [e] = await db.insert(enrollments).values({ academyId: s.academy.id, courseId: s.course.id, state: "confirmed" }).returning();
    const at = new Date("2027-01-10T10:00:00Z");
    const mine = { academyId: s.academy.id, enrollmentId: e.id };
    const autopay = (planId: string, status: "awaiting_approval" | "active" | "ended") =>
      db.insert(autopays).values({ ...mine, planId, firstNumber: 1, count: 3, amountMinor: 10000, trialDays: 0, status, openedAt: at });
    await autopay("plan_1", "ended");
    await autopay("plan_2", "ended");
    await autopay("plan_3", "awaiting_approval");
    await expect(autopay("plan_4", "active")).rejects.toThrow();

    const payment = (ref: string, status: "open" | "abandoned") =>
      db.insert(safepayPayments).values({ ...mine, ref, number: 1, amountMinor: 10000, status, openedAt: at });
    await payment("track_1", "abandoned");
    await payment("track_2", "open");
    await expect(payment("track_3", "open")).rejects.toThrow();
  });

  test("outbox key is unique", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const job = { key: "k1", kind: "welcome" as const, academyId: s.academy.id, sendAt: "2027-01-01T00:00:00Z", to: [], channels: ["email" as const], data: {} };
    await db.insert(outbox).values({ academyId: s.academy.id, key: "k1", job });
    await expect(db.insert(outbox).values({ academyId: s.academy.id, key: "k1", job })).rejects.toThrow();
  });
});
