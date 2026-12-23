import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { academies, safepayAccounts } from "@/db/schema";
import { isSafepayConnected, safepayAccountOf } from "@/services/safepay/accounts";
import { SafepayError } from "@/services/safepay/client";
import { connectSafepay, disconnectSafepay, safepayConnection } from "@/services/safepay/connection";
import { ValidationError } from "@/services/errors";
import type { FakeSafepay } from "../../helpers/fake-safepay";
import { seedAcademy, type Seed } from "../../helpers/fixtures";
import { standInForSafepay } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
let db: Db;
let s: Seed;
let fake: FakeSafepay;

beforeEach(async () => {
  db = await createTestDb();
  fake = standInForSafepay(NOW);
  s = await seedAcademy(db, { country: "PK", currency: "PKR", timeZone: "Asia/Karachi" });
});

const failure = (work: Promise<unknown>) =>
  work.then(() => "no error", (e: unknown) => (e instanceof ValidationError ? e.code : (e as Error).name));
const saved = () => db.select().from(safepayAccounts);
const keysOf = (keys: { publicKey: string; secretKey: string }) => ({ ...keys, webhookSecret: null });

describe("connecting an academy's Safepay account", () => {
  test("the owner connects, and the secrets are stored encrypted", async () => {
    vi.stubEnv("APP_URL", "https://app.test");
    expect(await safepayConnection(db, s.owner)).toEqual({
      state: "not_connected", env: "sandbox", publicKeyEnd: null, notificationUrl: "https://app.test/api/safepay/webhook",
    });
    const keys = fake.account();
    await connectSafepay(db, s.owner, { publicKey: ` ${keys.publicKey} `, secretKey: `${keys.secretKey}\n`, webhookSecret: "hook" }, NOW);

    expect(await safepayConnection(db, s.owner)).toMatchObject({ state: "connected", env: "sandbox", publicKeyEnd: keys.publicKey.slice(-4) });
    const [row] = await saved();
    expect(row).toMatchObject({ academyId: s.academy.id, environment: "sandbox", publicKey: keys.publicKey, connectedAt: NOW });
    expect(JSON.stringify(row)).not.toContain(keys.secretKey);
    expect(row.webhookSecret).not.toContain("hook");

    expect(await isSafepayConnected(db, s.academy.id)).toBe(true);
    const account = (await safepayAccountOf(db, s.academy.id))!;
    expect(account).toMatchObject({ publicKey: keys.publicKey, webhookSecret: "hook", connectedAt: NOW });
    expect(await account.api.token()).toEqual(expect.any(String));
  });

  test("keys Safepay doesn't accept are never saved", async () => {
    const [mine, someoneElses] = [fake.account(), fake.account()];
    expect(await failure(connectSafepay(db, s.owner, keysOf({ ...mine, secretKey: "0".repeat(64) }), NOW))).toBe("safepay_keys");
    expect(await failure(connectSafepay(db, s.owner, keysOf({ ...mine, secretKey: "" }), NOW))).toBe("safepay_keys");
    expect(await failure(connectSafepay(db, s.owner, keysOf({ ...mine, secretKey: "کلید" }), NOW))).toBe("safepay_keys");
    expect(await failure(connectSafepay(db, s.owner, keysOf({ ...mine, publicKey: someoneElses.publicKey }), NOW))).toBe("safepay_public_key");
    fake.fault = "unreachable";
    await expect(connectSafepay(db, s.owner, keysOf(mine), NOW)).rejects.toBeInstanceOf(SafepayError);
    expect(await saved()).toEqual([]);
  });

  test("only the academy's owner, not a teacher or ICL", async () => {
    for (const actor of [s.teacher, s.admin]) {
      expect(await failure(connectSafepay(db, actor, keysOf(fake.account()), NOW))).toBe("ForbiddenError");
      expect(await failure(disconnectSafepay(db, actor, NOW))).toBe("ForbiddenError");
      expect(await failure(safepayConnection(db, actor))).toBe("ForbiddenError");
    }
  });

  test("only academies in Pakistan that charge in rupees", async () => {
    await db.update(academies).set({ country: "GB", currency: "GBP" }).where(eq(academies.id, s.academy.id));
    expect(await failure(connectSafepay(db, s.owner, keysOf(fake.account()), NOW))).toBe("safepay_pk_only");
  });

  test("one Safepay account belongs to one academy", async () => {
    const keys = fake.account();
    await connectSafepay(db, s.otherOwner, keysOf(keys), NOW);
    expect(await failure(connectSafepay(db, s.owner, keysOf(keys), NOW))).toBe("safepay_in_use");
    expect(await isSafepayConnected(db, s.academy.id)).toBe(false);
  });

  test("entering the same keys again only changes the shared secret, and only when one is given", async () => {
    const keys = fake.account();
    const later = new Date(NOW.getTime() + 86_400_000);
    await connectSafepay(db, s.owner, { ...keys, webhookSecret: "first" }, NOW);
    await connectSafepay(db, s.owner, keysOf(keys), later);
    expect(await safepayAccountOf(db, s.academy.id)).toMatchObject({ connectedAt: NOW, webhookSecret: "first" });
    await connectSafepay(db, s.owner, { ...keys, webhookSecret: "second" }, later);
    expect(await safepayAccountOf(db, s.academy.id)).toMatchObject({ connectedAt: NOW, webhookSecret: "second" });
  });

  test("once this site's own key is lost, entering the same keys again is enough", async () => {
    const keys = fake.account();
    await connectSafepay(db, s.owner, { ...keys, webhookSecret: "first" }, NOW);
    vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 9).toString("base64"));
    await connectSafepay(db, s.owner, keysOf(keys), NOW);
    expect(await safepayAccountOf(db, s.academy.id)).toMatchObject({ publicKey: keys.publicKey, webhookSecret: null }); // nobody can read that one any more
  });

  test("new keys replace the old ones, and disconnecting removes them", async () => {
    await connectSafepay(db, s.owner, keysOf(fake.account()), NOW);
    const next = fake.account();
    await connectSafepay(db, s.owner, keysOf(next), NOW);
    expect(await saved()).toMatchObject([{ publicKey: next.publicKey }]);
    await disconnectSafepay(db, s.owner, NOW);
    expect(await safepayConnection(db, s.owner)).toMatchObject({ state: "not_connected", publicKeyEnd: null });
    expect(await safepayAccountOf(db, s.academy.id)).toBeNull();
  });
});

describe("test cards never count on the live site", () => {
  test("off until this site is told which Safepay to use, or without a key to protect secrets", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await safepayConnection(db, s.owner)).toMatchObject({ state: "off", env: null });
    expect(await failure(connectSafepay(db, s.owner, keysOf(fake.account()), NOW))).toBe("safepay_off");
    vi.stubEnv("SAFEPAY_ENV", "sandbox");
    vi.stubEnv("SECRETS_KEY", "");
    expect(await safepayConnection(db, s.owner)).toMatchObject({ state: "off" });
    expect(await failure(connectSafepay(db, s.owner, keysOf(fake.account()), NOW))).toBe("safepay_off");
  });
  test("a sandbox account isn't used with real money, and live needs the shared secret", async () => {
    const keys = fake.account();
    await connectSafepay(db, s.owner, keysOf(keys), NOW);
    vi.stubEnv("SAFEPAY_ENV", "production");
    expect(await isSafepayConnected(db, s.academy.id)).toBe(false);
    expect(await safepayAccountOf(db, s.academy.id)).toBeNull();
    expect(await safepayConnection(db, s.owner)).toMatchObject({ state: "not_connected", env: "production" });
    expect(await failure(connectSafepay(db, s.owner, keysOf(keys), NOW))).toBe("webhook_secret_required");
    await connectSafepay(db, s.owner, { ...keys, webhookSecret: "live-hook" }, NOW);
    expect(await isSafepayConnected(db, s.academy.id)).toBe(true);
  });
});
