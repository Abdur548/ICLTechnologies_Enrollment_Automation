import { afterEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, setPassword } from "../helpers/fixtures";
import {
  getActor, issueLink, requestPasswordReset, resendVerification, setPasswordWithToken, signIn, signUpStudent, verifyEmail,
} from "@/services/auth";
import { setAcademyActive } from "@/services/academies";
import { inviteTeacher } from "@/services/courses";
import { readOutbox } from "@/services/outbox";
import { NotFoundError } from "@/services/errors";
import { students, users } from "@/db/schema";
import type { Db } from "@/db/client";

const T0 = new Date("2027-01-10T10:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;
const zara = { name: "Zara Ahmed", email: " Zara@Example.com ", phone: "07911 123456", password: "password123" };

/** The ValidationError code (or error name) a promise rejects with; null if it resolves. */
async function failure(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).name;
  }
}

const jobs = async (db: Db) => (await readOutbox(db, 0, 100, { settleMs: 0 })).map((r) => r.job);
const userByEmail = async (db: Db, email: string) => (await db.select().from(users).where(eq(users.email, email)))[0];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("signing in with a password", () => {
  test("the right password signs in, whatever the email's case and spacing", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    const { sessionToken, actor } = await signIn(db, "owner@bright.test", "owner-pass-1", T0);
    expect(actor).toEqual({ userId: s.owner.userId, role: "owner", academyId: s.academy.id, studentId: null });
    expect(await getActor(db, sessionToken, minutes(1))).toEqual(actor);
    expect((await signIn(db, " OWNER@Bright.TEST ", "owner-pass-1", T0)).actor.userId).toBe(s.owner.userId);
  });

  test("a wrong password, an unknown email and an account with no password are refused alike", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-2", T0))).toBe("bad_credentials");
    expect(await failure(signIn(db, "nobody@bright.test", "owner-pass-1", T0))).toBe("bad_credentials");
    expect(await failure(signIn(db, "tom@bright.test", "", T0))).toBe("bad_credentials");
  });

  test("five wrong passwords in a row lock the account for 15 minutes", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    for (let i = 0; i < 5; i++) expect(await failure(signIn(db, "owner@bright.test", "wrong", T0))).toBe("bad_credentials");
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", minutes(1)))).toBe("locked");
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", minutes(14)))).toBe("locked");
    await signIn(db, "owner@bright.test", "owner-pass-1", minutes(16));
    expect((await userByEmail(db, "owner@bright.test")).failedLogins).toBe(0);
  });

  test("a successful sign-in clears earlier mistakes", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    for (let i = 0; i < 4; i++) await failure(signIn(db, "owner@bright.test", "wrong", T0));
    await signIn(db, "owner@bright.test", "owner-pass-1", T0);
    for (let i = 0; i < 4; i++) await failure(signIn(db, "owner@bright.test", "wrong", T0));
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", T0))).toBeNull();
  });

  test("after a lock runs out, one more mistake does not lock again at once", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    for (let i = 0; i < 5; i++) await failure(signIn(db, "owner@bright.test", "wrong", T0));
    expect(await failure(signIn(db, "owner@bright.test", "wrong", minutes(16)))).toBe("bad_credentials");
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", minutes(17)))).toBeNull();
  });

  test("wrong passwords sent all at once still lock the account after five", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    const tries = await Promise.all(Array.from({ length: 10 }, () => failure(signIn(db, "owner@bright.test", "wrong", T0))));
    expect(tries.filter((t) => t === "bad_credentials")).toHaveLength(5);
    expect(tries.filter((t) => t === "locked")).toHaveLength(5);
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", minutes(1)))).toBe("locked");
  });

  test("a switched-off academy's people cannot sign in; the admin still can", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    await setPassword(db, s.admin, "admin-pass-1");
    const before = await signIn(db, "owner@bright.test", "owner-pass-1", T0);
    await setAcademyActive(db, s.admin, s.academy.id, false);
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", T0))).toBe("academy_off");
    expect(await failure(signIn(db, "owner@bright.test", "wrong", T0))).toBe("bad_credentials");
    expect(await getActor(db, before.sessionToken, minutes(1))).toBeNull();
    expect((await signIn(db, "admin@icl.test", "admin-pass-1", T0)).actor).toMatchObject({ role: "admin", academyId: null });
  });

  test("an expired or made-up session gives no actor", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    const { sessionToken } = await signIn(db, "owner@bright.test", "owner-pass-1", T0);
    expect(await getActor(db, sessionToken, minutes(60 * 24 * 31))).toBeNull();
    expect(await getActor(db, "not-a-token", T0)).toBeNull();
  });
});

describe("student sign-up", () => {
  test("a student signs up, is signed in, and is sent a link to confirm their email", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { sessionToken, devLinks } = await signUpStudent(db, "bright", zara, T0);
    const actor = await getActor(db, sessionToken, minutes(1));
    expect(actor).toMatchObject({ role: "student", academyId: s.academy.id });
    expect(actor?.studentId).toBeTruthy();

    const user = await userByEmail(db, "zara@example.com");
    expect(user).toMatchObject({ role: "student", name: "Zara Ahmed", emailVerifiedAt: null, studentId: actor!.studentId });
    expect(user.passwordHash).not.toContain("password123");
    const [student] = await db.select().from(students).where(eq(students.id, actor!.studentId!));
    expect(student).toMatchObject({ academyId: s.academy.id, name: "Zara Ahmed", email: "zara@example.com", phone: "+447911123456" });

    const [job] = await jobs(db);
    expect(job).toMatchObject({ kind: "verify_email", academyId: s.academy.id, to: [{ email: "zara@example.com" }], channels: ["email"] });
    expect(job.data.url).toContain("/verify-email?token=");
    expect(devLinks).toEqual([job.data.url]);
    expect((await signIn(db, "zara@example.com", "password123", minutes(2))).actor.userId).toBe(user.id);
  });

  test("an email can have only one account, across every academy", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    await signUpStudent(db, "bright", zara, T0);
    expect(await failure(signUpStudent(db, "other", { ...zara, email: "ZARA@example.com", phone: "0300 1234567" }, T0))).toBe("email_taken");
    expect(await failure(signUpStudent(db, "bright", { ...zara, email: "owner@bright.test" }, T0))).toBe("email_taken");
    expect(await db.select().from(students)).toHaveLength(1);
  });

  test("sign-up checks the name, email, WhatsApp number, password and academy", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    expect(await failure(signUpStudent(db, "bright", { ...zara, name: "  " }, T0))).toBe("name_required");
    expect(await failure(signUpStudent(db, "bright", { ...zara, email: "not-an-email" }, T0))).toBe("invalid_email");
    expect(await failure(signUpStudent(db, "bright", { ...zara, phone: "123" }, T0))).toBe("invalid_phone");
    expect(await failure(signUpStudent(db, "bright", { ...zara, password: "short" }, T0))).toBe("weak_password");
    await expect(signUpStudent(db, "nope", zara, T0)).rejects.toThrow(NotFoundError);
    await setAcademyActive(db, s.admin, s.otherAcademy.id, false);
    await expect(signUpStudent(db, "other", { ...zara, phone: "0300 1234567" }, T0)).rejects.toThrow(NotFoundError);
    expect(await db.select().from(users).where(eq(users.role, "student"))).toHaveLength(0);
  });
});

describe("one-time links", () => {
  test("a confirm-email link works once, within 24 hours", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    const { devLinks } = await signUpStudent(db, "bright", zara, T0);
    expect(await verifyEmail(db, tokenOf(devLinks[0]), minutes(5))).toBe(true);
    expect((await userByEmail(db, "zara@example.com")).emailVerifiedAt).toEqual(minutes(5));
    expect(await verifyEmail(db, tokenOf(devLinks[0]), minutes(6))).toBe(false);

    const late = await signUpStudent(db, "bright", { ...zara, email: "late@example.com" }, T0);
    expect(await verifyEmail(db, tokenOf(late.devLinks[0]), minutes(25 * 60))).toBe(false);
    expect((await userByEmail(db, "late@example.com")).emailVerifiedAt).toBeNull();
  });

  test("resending the confirm email gives a fresh link until the email is confirmed", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    const { sessionToken } = await signUpStudent(db, "bright", zara, T0);
    const actor = (await getActor(db, sessionToken, T0))!;
    const again = await resendVerification(db, actor, minutes(1));
    expect(again.devLinks).toHaveLength(1);
    expect((await jobs(db)).filter((j) => j.kind === "verify_email")).toHaveLength(2);
    expect(await verifyEmail(db, tokenOf(again.devLinks[0]), minutes(2))).toBe(true);
    expect(await resendVerification(db, actor, minutes(3))).toEqual({ devLinks: [] });
    expect((await jobs(db)).filter((j) => j.kind === "verify_email")).toHaveLength(2);
  });

  test("password reset answers the same for unknown emails and queues nothing", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    expect(await requestPasswordReset(db, "nobody@x.test", T0)).toEqual({ devLinks: [] });
    expect(await jobs(db)).toEqual([]);
  });

  test("a reset link sets a new password once, signs out other sessions and clears a lock", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    await setPassword(db, s.owner, "owner-pass-1");
    const old = await signIn(db, "owner@bright.test", "owner-pass-1", T0);
    for (let i = 0; i < 5; i++) await failure(signIn(db, "owner@bright.test", "wrong", T0));

    const { devLinks } = await requestPasswordReset(db, "Owner@Bright.test", T0);
    expect(devLinks).toHaveLength(1);
    expect(await jobs(db)).toMatchObject([{ kind: "password_reset", to: [{ email: "owner@bright.test" }] }]);
    const token = tokenOf(devLinks[0]);
    expect(devLinks[0]).toContain("/reset-password?token=");

    expect(await failure(setPasswordWithToken(db, token, "short", minutes(5)))).toBe("weak_password");
    const done = await setPasswordWithToken(db, token, "newpassword1", minutes(5));
    expect(done?.actor).toMatchObject({ userId: s.owner.userId, role: "owner" });
    expect(await getActor(db, old.sessionToken, minutes(6))).toBeNull();
    expect(await getActor(db, done!.sessionToken, minutes(6))).toMatchObject({ role: "owner" });
    expect(await failure(signIn(db, "owner@bright.test", "newpassword1", minutes(6)))).toBeNull();
    expect(await failure(signIn(db, "owner@bright.test", "owner-pass-1", minutes(6)))).toBe("bad_credentials");
    expect(await setPasswordWithToken(db, token, "another-pass-1", minutes(7))).toBeNull();
  });

  test("setting a password retires the account's other set-password and reset links", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const invite = tokenOf(await issueLink(db, s.teacher.userId, "set_password", T0));
    const firstReset = tokenOf(await issueLink(db, s.teacher.userId, "password_reset", minutes(1)));
    const secondReset = tokenOf(await issueLink(db, s.teacher.userId, "password_reset", minutes(2)));
    expect(await setPasswordWithToken(db, secondReset, "newpassword1", minutes(3))).not.toBeNull();
    expect(await setPasswordWithToken(db, invite, "takeover-pass-1", minutes(4))).toBeNull();
    expect(await setPasswordWithToken(db, firstReset, "takeover-pass-2", minutes(4))).toBeNull();
    expect(await failure(signIn(db, "tom@bright.test", "newpassword1", minutes(5)))).toBeNull();
  });

  test("a reset link expires after 30 minutes, and other kinds of link cannot set a password", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { devLinks } = await requestPasswordReset(db, "owner@bright.test", T0);
    expect(await setPasswordWithToken(db, tokenOf(devLinks[0]), "newpassword1", minutes(31))).toBeNull();
    const verify = await issueLink(db, s.owner.userId, "verify_email", T0);
    expect(await setPasswordWithToken(db, tokenOf(verify), "newpassword1", minutes(1))).toBeNull();
    const reset = await issueLink(db, s.owner.userId, "password_reset", T0);
    expect(await verifyEmail(db, tokenOf(reset), minutes(1))).toBe(false);
  });

  test("reset links are only shown on screen outside production; the email still goes", async () => {
    const db = await createTestDb();
    await seedAcademy(db);
    vi.stubEnv("NODE_ENV", "production");
    expect(await requestPasswordReset(db, "owner@bright.test", T0)).toEqual({ devLinks: [] });
    expect(await jobs(db)).toHaveLength(1);
  });

  test("a set-password link lasts 7 days; an admin's link is never queued", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const link = await issueLink(db, s.teacher.userId, "set_password", T0);
    expect(await setPasswordWithToken(db, tokenOf(link), "teacherpass1", minutes(8 * 24 * 60))).toBeNull();
    const fresh = await issueLink(db, s.teacher.userId, "set_password", T0);
    expect(await setPasswordWithToken(db, tokenOf(fresh), "teacherpass1", minutes(6 * 24 * 60))).not.toBeNull();
    await issueLink(db, s.admin.userId, "password_reset", T0);
    expect((await jobs(db)).map((j) => j.to[0].email)).toEqual(["tom@bright.test", "tom@bright.test"]);
  });

  test("an invited teacher sets a password from the emailed link and can then sign in", async () => {
    const db = await createTestDb();
    const s = await seedAcademy(db);
    const { userId, setPasswordUrl } = await inviteTeacher(db, s.owner, { name: "Hana", email: "Hana@bright.test" }, T0);
    expect(await jobs(db)).toMatchObject([{ kind: "set_password", to: [{ email: "hana@bright.test" }], data: { url: setPasswordUrl, academyName: "Bright Tutors" } }]);
    const done = await setPasswordWithToken(db, tokenOf(setPasswordUrl), "teacherpass1", T0);
    expect(done?.actor).toMatchObject({ userId, role: "teacher", academyId: s.academy.id });
    expect((await userByEmail(db, "hana@bright.test")).emailVerifiedAt).toEqual(T0);
    expect((await signIn(db, "hana@bright.test", "teacherpass1", T0)).actor.userId).toBe(userId);
  });
});
