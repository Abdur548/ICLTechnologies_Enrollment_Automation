import { createHmac } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { academies, autopays, courses, instalments, safepayAccounts, safepayPayments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { Actor } from "@/domain/permissions";
import { connectSafepay } from "@/services/safepay/connection";
import { startCheckout } from "@/services/safepay/checkout";
import { stopAutopay } from "@/services/safepay/controls";
import { checkDuePayments, checkMyPayments, checkPayments } from "@/services/safepay/sync";
import { handleNotification, signatureMatches } from "@/services/safepay/webhook";
import type { FakeSafepay } from "../../helpers/fake-safepay";
import type { Seed } from "../../helpers/fixtures";
import { confirmedEnrollment } from "../../helpers/flows";
import { safepayEnrollment, WEBHOOK_SECRET } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
const HOUR = 3_600_000;
const after = (from: Date, hours: number) => new Date(from.getTime() + hours * HOUR);
/** Rs 300 with Rs 50 down: the first instalment is a payment on its own. */
const DEPOSIT: PaymentPlan = { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 };
const OTHER_SECRET = "the other academy's shared secret";

const sign = (text: string, secret = WEBHOOK_SECRET) => createHmac("sha512", secret).update(text).digest("hex");

describe("Safepay's signature", () => {
  const body = { token: "evt_1", type: "payment.succeeded", merchant_api_key: "sec_1", data: { tracker: "track_1" } };
  const raw = JSON.stringify(body, null, 2);
  test.each([
    ["the body exactly as sent", raw],
    ["the body written out again", JSON.stringify(body)],
    ["only its data", JSON.stringify(body.data)],
  ])("is accepted when made from %s", (_, signed) => {
    expect(signatureMatches(raw, sign(signed), WEBHOOK_SECRET)).toBe(true);
  });
  test.each([
    ["made with another secret", sign(raw, OTHER_SECRET)],
    ["made for another body", sign(raw.replace("track_1", "track_2"))],
    ["cut short", sign(raw).slice(0, 64)],
    ["not hexadecimal", "z".repeat(128)],
    ["empty", ""],
    ["missing", null],
  ])("is refused when %s", (_, signature) => {
    expect(signatureMatches(raw, signature, WEBHOOK_SECRET)).toBe(false);
  });
});

describe("with an academy that has connected Safepay", () => {
  let db: Db;
  let s: Seed;
  let fake: FakeSafepay;
  let actor: Actor;
  let enrollmentId: string;

  async function enrolledWith(paymentPlan?: PaymentPlan) {
    ({ s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW, { paymentPlan }));
  }

  beforeEach(async () => {
    vi.stubEnv("APP_URL", "https://app.test");
    db = await createTestDb();
  });
  afterEach(() => vi.restoreAllMocks());

  /** What we expect to be logged, kept out of the test output. */
  const quietly = () => vi.spyOn(console, "error").mockImplementation(() => {});
  const press = (who = { actor, enrollmentId }, now = NOW) => startCheckout(db, who.actor, who.enrollmentId, now).then(({ url }) => new URL(url).searchParams);
  const openPayment = async (who?: { actor: Actor; enrollmentId: string }) => (await press(who)).get("tracker")!;
  const openApproval = async () => (await press()).get("plan_id")!;
  const check = (now = NOW) => checkPayments(db, enrollmentId, now);
  /** Automatic payments on, with instalment 1 charged. */
  async function running(): Promise<string> {
    const sub = fake.approve(await openApproval());
    await check();
    return sub;
  }
  const statuses = async (id = enrollmentId) =>
    (await db.select().from(instalments).where(eq(instalments.enrollmentId, id)).orderBy(asc(instalments.number))).map((l) => l.status);

  /** Safepay takes a call and doesn't answer it. `passes(ms)` waits for that call, then lets this much time go by. */
  async function whileStuck(work: (passes: (ms: number) => Promise<void>) => Promise<void>) {
    let letGo = () => {};
    const stuck = new Promise<void>((resolve) => { letGo = resolve; });
    const reached = new Promise<void>((resolve) => {
      fake.intercept = async () => { resolve(); await stuck; };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await work(async (ms) => {
        await reached;
        await vi.advanceTimersByTimeAsync(ms);
      });
    } finally {
      vi.useRealTimers();
      letGo();
    }
  }

  /** A second academy with its own Safepay account and a student who has enrolled there. */
  async function anotherAcademy() {
    const keys = fake.account();
    await connectSafepay(db, s.otherOwner, { ...keys, webhookSecret: OTHER_SECRET }, NOW);
    const [course] = await db.insert(courses).values({ ...s.course, id: undefined, academyId: s.otherAcademy.id }).returning();
    const seed = { ...s, academy: s.otherAcademy, owner: s.otherOwner, course };
    return { publicKey: keys.publicKey, ...(await confirmedEnrollment(db, seed, NOW, { studentName: "Zara Ahmed" })) };
  }

  describe("a notification from Safepay", () => {
    const publicKeyOf = async (academyId: string) =>
      (await db.select().from(safepayAccounts).where(eq(safepayAccounts.academyId, academyId)))[0].publicKey;
    async function notify(data: unknown, over: { key?: string; secret?: string; now?: Date } = {}) {
      const raw = JSON.stringify({
        token: "evt_1", version: "2.0.0", merchant_api_key: over.key ?? (await publicKeyOf(s.academy.id)), type: "subscription.payment.succeeded",
        endpoint: "https://app.test/api/safepay/webhook", data, created_at: NOW.toISOString(),
      });
      return handleNotification(db, raw, sign(raw, over.secret), over.now ?? NOW);
    }

    test("a charge Safepay confirms is recorded, however long ago these automatic payments ended", async () => {
      await enrolledWith();
      const sub = await running();
      await stopAutopay(db, s.owner, enrollmentId, NOW);
      const later = after(NOW, 24 * 30);
      fake.charge(sub, "COMPLETE", later);
      await check(later);
      expect(await statuses()).toEqual(["paid", "due", "due"]); // nobody looks at them any more
      expect(await notify({ id: sub }, { now: later })).toBe(200);
      expect(await statuses()).toEqual(["paid", "paid", "due"]);
    });

    test("what it claims counts for nothing while Safepay's API says otherwise", async () => {
      await enrolledWith();
      const sub = await running();
      fake.charge(sub, "QUEUED", FEB);
      expect(await notify({ id: sub, status: "ACTIVE", amount: "10000" }, { now: FEB })).toBe(200);
      expect(await statuses()).toEqual(["paid", "due", "due"]);
    });

    test("a payment is recorded even after we had given up on it", async () => {
      await enrolledWith(DEPOSIT);
      const ref = await openPayment();
      const nextDay = after(NOW, 25);
      await check(nextDay);
      fake.pay(ref);
      await check(nextDay);
      expect((await statuses())[0]).toBe("due");
      expect(await notify({ tracker: ref }, { now: nextDay })).toBe(200);
      expect((await statuses())[0]).toBe("paid");
    });

    test.each(["plan_id", "reference"])("an approval we haven't seen yet is found by its %s", async (field) => {
      await enrolledWith();
      fake.approve(await openApproval());
      const [autopay] = await db.select().from(autopays);
      expect(await notify({ id: "sub_new", [field]: { plan_id: autopay.planId, reference: autopay.id }[field] })).toBe(200);
      expect(await statuses()).toEqual(["paid", "due", "due"]);
    });

    test("one that isn't Safepay's is refused, and nobody is asked anything", async () => {
      await enrolledWith();
      const sub = await running();
      const asked = fake.requests.length;
      expect(await notify({ id: sub }, { key: "sec_unknown" })).toBe(401);
      expect(await notify({ id: sub }, { secret: OTHER_SECRET })).toBe(401);
      expect(await handleNotification(db, JSON.stringify({ merchant_api_key: await publicKeyOf(s.academy.id), data: { id: sub } }), null, NOW)).toBe(401);
      expect(await handleNotification(db, "not JSON", sign("not JSON"), NOW)).toBe(400);
      expect(await handleNotification(db, '{"data":{}}', sign('{"data":{}}'), NOW)).toBe(400);
      expect(fake.requests).toHaveLength(asked);
    });

    test("without a shared secret nothing can be believed", async () => {
      await enrolledWith();
      const sub = await running();
      await db.update(safepayAccounts).set({ webhookSecret: null });
      expect(await notify({ id: sub }, { secret: "" })).toBe(401);
    });

    test("another academy's notification can't reach this one's payments", async () => {
      await enrolledWith();
      const sub = await running();
      const [autopay] = await db.select().from(autopays);
      const other = await anotherAcademy();
      fake.charge(sub, "COMPLETE", FEB);
      const asked = fake.requests.length;
      const data = { id: sub, plan_id: autopay.planId, reference: autopay.id };
      expect(await notify(data, { key: other.publicKey, secret: OTHER_SECRET, now: FEB })).toBe(200);
      expect(fake.requests).toHaveLength(asked);
      expect(await statuses()).toEqual(["paid", "due", "due"]);
    });

    test.each([
      ["something else sold with the same Safepay account", { tracker: "track_unknown", plan_id: "plan_unknown", id: "sub_unknown", reference: "order 12" }],
      ["odd values", { tracker: 5, plan_id: null, id: ["sub"], reference: {} }],
      ["no data", null],
    ])("%s: thank you, and nothing happens", async (_, data) => {
      await enrolledWith();
      await running();
      const asked = fake.requests.length;
      expect(await notify(data)).toBe(200);
      expect(fake.requests).toHaveLength(asked);
    });

    test("while Safepay can't be asked, it has to send the notification again", async () => {
      await enrolledWith();
      const sub = await running();
      fake.charge(sub, "COMPLETE", FEB);
      const log = quietly();
      fake.fault = "unreachable";
      expect(await notify({ id: sub }, { now: FEB })).toBe(503);
      expect(log).toHaveBeenCalledOnce();
      fake.fault = "none";
      expect(await notify({ id: sub }, { now: FEB })).toBe(200);
      expect(await statuses()).toEqual(["paid", "paid", "due"]);
    });

    test("Safepay waits 10 seconds for an answer, so it gets one after 8", async () => {
      await enrolledWith();
      const sub = await running();
      await whileStuck(async (passes) => {
        const answer = notify({ id: sub });
        await passes(8_000);
        expect(await answer).toBe(503);
      });
    });
  });

  describe("a student opens their dashboard", () => {
    const seconds = (n: number) => new Date(NOW.getTime() + n * 1000);
    const open = (now: Date) => checkMyPayments(db, actor, now);

    test("a payment they have just made is recorded", async () => {
      await enrolledWith(DEPOSIT);
      fake.pay(await openPayment());
      await open(seconds(60));
      expect((await statuses())[0]).toBe("paid");
    });

    test("only their own payments are asked about, and not again within 30 seconds", async () => {
      await enrolledWith(DEPOSIT);
      const mine = await openPayment();
      await openPayment(await confirmedEnrollment(db, s, NOW, { studentName: "Zara Ahmed" }));
      fake.requests.length = 0;
      await open(seconds(29));
      expect(fake.requests).toEqual([]);
      await open(seconds(30));
      expect(fake.requests.map((r) => r.path)).toEqual([`/order/payments/v3/${mine}/status`]);
    });

    test("nothing is asked while the next charge is weeks away", async () => {
      await enrolledWith();
      await running();
      fake.requests.length = 0;
      await open(after(NOW, 48));
      expect(fake.requests).toEqual([]);
    });

    test("with Safepay down, the dashboard opens all the same", async () => {
      await enrolledWith(DEPOSIT);
      await openPayment();
      fake.fault = "unreachable";
      const log = quietly();
      await open(seconds(60));
      expect(log).toHaveBeenCalledOnce();
    });

    test("with Safepay slow, it waits no longer than 4 seconds", async () => {
      await enrolledWith(DEPOSIT);
      await openPayment();
      await whileStuck(async (passes) => {
        const opened = open(seconds(60));
        await passes(4_000);
        await opened;
      });
    });
  });

  describe("the regular check", () => {
    const run = (now = NOW, budgetMs?: number) => checkDuePayments(db, now, budgetMs);

    test("a charge nobody was looking at is recorded", async () => {
      await enrolledWith();
      const sub = await running();
      fake.charge(sub, "COMPLETE", FEB);
      expect(await run(FEB)).toEqual({ checked: 1, failed: 0 });
      expect(await statuses()).toEqual(["paid", "paid", "due"]);
    });

    test("weeks before the next charge, once a day is enough", async () => {
      await enrolledWith();
      await running();
      expect(await run(after(NOW, 1))).toEqual({ checked: 0, failed: 0 });
      expect(await run(after(NOW, 24))).toEqual({ checked: 1, failed: 0 });
      expect(await run(after(NOW, 25))).toEqual({ checked: 0, failed: 0 });
    });

    test("somebody who may be paying right now is checked every time", async () => {
      await enrolledWith(DEPOSIT);
      const ref = await openPayment();
      expect(await run()).toEqual({ checked: 1, failed: 0 });
      fake.pay(ref);
      expect(await run()).toEqual({ checked: 1, failed: 0 });
      expect((await statuses())[0]).toBe("paid");
      expect(await run()).toEqual({ checked: 0, failed: 0 });
    });

    test("an academy that is switched off still hears about its payments", async () => {
      await enrolledWith();
      const sub = await running();
      await db.update(academies).set({ active: false }).where(eq(academies.id, s.academy.id));
      fake.charge(sub, "COMPLETE", FEB);
      expect(await run(FEB)).toEqual({ checked: 1, failed: 0 });
      expect(await statuses()).toEqual(["paid", "paid", "due"]);
    });

    test("what was started with a Safepay account we can no longer ask isn't tried over and over", async () => {
      await enrolledWith();
      await running();
      await db.update(safepayAccounts).set({ connectedAt: after(NOW, 1) }); // another account since
      expect(await run(FEB)).toEqual({ checked: 0, failed: 0 });
      await db.update(safepayAccounts).set({ connectedAt: NOW, environment: "production" }); // not the Safepay this site uses
      expect(await run(FEB)).toEqual({ checked: 0, failed: 0 });
      await db.delete(safepayAccounts);
      expect(await run(FEB)).toEqual({ checked: 0, failed: 0 });
    });

    test("one academy whose keys are refused doesn't hold up another", async () => {
      await enrolledWith(DEPOSIT);
      await openPayment();
      const other = await anotherAcademy();
      fake.pay(await openPayment(other));
      fake.revoke((await db.select().from(safepayAccounts).where(eq(safepayAccounts.academyId, s.academy.id)))[0].publicKey);
      const log = quietly();
      expect(await run()).toEqual({ checked: 1, failed: 1 });
      expect(log).toHaveBeenCalledOnce();
      expect((await statuses())[0]).toBe("due");
      expect((await statuses(other.enrollmentId))[0]).toBe("paid");
    });

    test("with Safepay slow, it waits no longer than twice its time, so the reminders still go out", async () => {
      await enrolledWith(DEPOSIT);
      await openPayment();
      await whileStuck(async (passes) => {
        const checked = run(after(NOW, 1));
        await passes(40_000);
        expect(await checked).toEqual({ checked: 0, failed: 0 });
      });
    });

    test("whoever has waited longest goes first, and nothing new starts once the time is up", async () => {
      await enrolledWith(DEPOSIT);
      const first = await openPayment();
      const zara = await confirmedEnrollment(db, s, NOW, { studentName: "Zara Ahmed" });
      const second = await openPayment(zara);
      await checkPayments(db, zara.enrollmentId, after(NOW, 1));
      await checkPayments(db, enrollmentId, after(NOW, 2));
      fake.requests.length = 0;
      expect(await run(after(NOW, 3), 0)).toEqual({ checked: 0, failed: 0 });
      expect(fake.requests).toEqual([]);
      expect(await run(after(NOW, 3))).toEqual({ checked: 2, failed: 0 });
      expect(fake.requests.map((r) => r.path.split("/")[4])).toEqual([second, first]);
      expect((await db.select().from(safepayPayments)).map((p) => p.status)).toEqual(["open", "open"]);
    });
  });
});
