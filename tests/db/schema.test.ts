import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy } from "../helpers/fixtures";
import { enrollments, instalments, outbox } from "@/db/schema";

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
      .values({ academyId: s.academy.id, courseId: s.course.id, state: "confirmed", source: "manual", leadName: "Ali" })
      .returning();
    const row = { academyId: s.academy.id, enrollmentId: e.id, number: 1, amountMinor: 100, dueDate: "2027-01-10", status: "due" as const };
    await db.insert(instalments).values(row);
    await expect(db.insert(instalments).values(row)).rejects.toThrow();
  });

  test("outbox key is unique", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const job = { key: "k1", kind: "welcome" as const, academyId: s.academy.id, sendAt: "2027-01-01T00:00:00Z", to: [], channels: ["email" as const], data: {} };
    await db.insert(outbox).values({ academyId: s.academy.id, key: "k1", job });
    await expect(db.insert(outbox).values({ academyId: s.academy.id, key: "k1", job })).rejects.toThrow();
  });
});
