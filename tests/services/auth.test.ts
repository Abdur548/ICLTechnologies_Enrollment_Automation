import { describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { consumeLoginLink, getActor, requestLoginLink } from "@/services/auth";
import { setAcademyActive } from "@/services/academies";
import { readOutbox } from "@/services/outbox";
import { guardians, students, users } from "@/db/schema";
import type { Db } from "@/db/client";

const T0 = new Date("2027-01-10T10:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;

async function addChild(db: Db, s: Seed, name: string) {
  const [st] = await db.insert(students).values({ academyId: s.academy.id, name, dateOfBirth: "2014-01-01" }).returning();
  await db.insert(guardians).values({ academyId: s.academy.id, studentId: st.id, name: "Sara", email: "sara@example.com", relationship: "mother" });
  await db.insert(users).values({ academyId: s.academy.id, role: "student", name, studentId: st.id });
  return st;
}

describe("sign-in links", () => {
  test("a link signs in once", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { devLinks } = await requestLoginLink(db, "bright", "owner@bright.test", T0);
    expect(devLinks).toHaveLength(1);
    const first = await consumeLoginLink(db, tokenOf(devLinks[0]), minutes(1));
    expect(first).not.toBeNull();
    expect(await getActor(db, first!.sessionToken, minutes(2))).toMatchObject({ userId: s.owner.userId, role: "owner", academyId: s.academy.id });
    expect(await consumeLoginLink(db, tokenOf(devLinks[0]), minutes(2))).toBeNull();
  });
  test("a link expires after 15 minutes", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    const { devLinks } = await requestLoginLink(db, "bright", "owner@bright.test", T0);
    expect(await consumeLoginLink(db, tokenOf(devLinks[0]), minutes(16))).toBeNull();
  });
  test("email matching ignores case", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    expect((await requestLoginLink(db, "bright", "OWNER@Bright.test", T0)).devLinks).toHaveLength(1);
  });
  test("switching an academy off signs its users out, but not the admin", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const owner = await consumeLoginLink(db, tokenOf((await requestLoginLink(db, "bright", "owner@bright.test", T0)).devLinks[0]), T0);
    const admin = await consumeLoginLink(db, tokenOf((await requestLoginLink(db, null, "admin@icl.test", T0)).devLinks[0]), T0);
    await setAcademyActive(db, s.admin, s.academy.id, false);
    expect(await getActor(db, owner!.sessionToken, minutes(1))).toBeNull();
    expect(await getActor(db, admin!.sessionToken, minutes(1))).toMatchObject({ role: "admin", academyId: null });
    expect((await requestLoginLink(db, "bright", "owner@bright.test", T0)).devLinks).toEqual([]);
  });
  test("a guardian's email signs in each of their children", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const ali = await addChild(db, s, "Ali");
    const zara = await addChild(db, s, "Zara");
    const { devLinks } = await requestLoginLink(db, "bright", "sara@example.com", T0);
    expect(devLinks).toHaveLength(2);
    const session = await consumeLoginLink(db, tokenOf(devLinks[0]), T0);
    const actor = await getActor(db, session!.sessionToken, T0);
    expect(actor?.role).toBe("student");
    expect([ali.id, zara.id]).toContain(actor?.studentId);
  });
  test("an unknown email gets no link and queues nothing", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    expect(await requestLoginLink(db, "bright", "nobody@example.com", T0)).toEqual({ devLinks: [] });
    expect(await readOutbox(db, 0, 100, { settleMs: 0 })).toEqual([]);
  });
  test("a link request queues a login_link message to the email given", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    await requestLoginLink(db, "bright", "tom@bright.test", T0);
    const [row] = await readOutbox(db, 0, 100, { settleMs: 0 });
    expect(row.job).toMatchObject({ kind: "login_link", to: [{ email: "tom@bright.test" }], channels: ["email"] });
    expect(row.job.key).toMatch(/^login:/);
  });
  test("an expired session gives no actor", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    const session = await consumeLoginLink(db, tokenOf((await requestLoginLink(db, "bright", "owner@bright.test", T0)).devLinks[0]), T0);
    expect(await getActor(db, session!.sessionToken, minutes(60 * 24 * 31))).toBeNull();
    expect(await getActor(db, "not-a-token", T0)).toBeNull();
  });
});
