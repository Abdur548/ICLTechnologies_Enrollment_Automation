import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { safepayAccounts } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { Actor } from "@/domain/permissions";
import { startCheckout } from "@/services/safepay/checkout";
import { connectSafepay, disconnectSafepay } from "@/services/safepay/connection";
import { payByHand, stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import type { FakeSafepay } from "../../helpers/fake-safepay";
import type { Seed } from "../../helpers/fixtures";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

/**
 * On a live site two requests can change the same student's payments at once: a check records a
 * charge while the owner presses Stop. The tests' database has a single connection, so that can't
 * happen here. What can be checked is what makes it safe: every change is made while holding the
 * enrollment's lock, for which Postgres makes everybody else wait.
 */
const LOCK = /^select .* from "enrollments" where .* for update$/;
const CHANGE = /^(insert into|update|delete from) "(instalments|autopays|safepay_payments)"/;

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
const after = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
const DEPOSIT: PaymentPlan = { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 };

let db: Db;
let s: Seed;
let fake: FakeSafepay;
let actor: Actor;
let enrollmentId: string;
let asked: string[]; // in order, with "begin" and "end" around each transaction

beforeEach(async () => {
  vi.stubEnv("APP_URL", "https://app.test");
  asked = [];
  db = await createTestDb({ logQuery: (sql) => asked.push(sql) });
  const transaction = db.transaction.bind(db);
  db.transaction = ((work, config) => transaction(async (tx) => {
    asked.push("begin");
    return work(tx).finally(() => asked.push("end"));
  }, config)) as typeof db.transaction;
});

async function enrolledWith(paymentPlan?: PaymentPlan) {
  ({ s, fake, actor, enrollmentId } = await safepayEnrollment(db, NOW, { paymentPlan }));
  asked.length = 0;
}
const press = (now = NOW) => startCheckout(db, actor, enrollmentId, now).then(({ url }) => new URL(url).searchParams);
const check = (now = NOW) => checkPayments(db, enrollmentId, now);

/** Changes to payments made without the lock. */
function unlocked(): string[] {
  let locked = false;
  return asked.filter((sql) => {
    if (sql === "begin" || sql === "end") locked = false;
    else if (LOCK.test(sql)) locked = true;
    return CHANGE.test(sql) && !locked;
  });
}
const changes = () => asked.filter((sql) => CHANGE.test(sql)).length;

describe("every change to a student's payments waits its turn", () => {
  test("approving, being charged, and the owner's Stop", async () => {
    await enrolledWith();
    await press();
    const sub = fake.approve((await press(after(0.1))).get("plan_id")!);
    await check(after(0.1));
    fake.charge(sub, "COMPLETE", FEB);
    await check(FEB);
    await stopAutopay(db, s.owner, enrollmentId, FEB);
    expect(changes()).toBeGreaterThan(5);
    expect(unlocked()).toEqual([]);
  });

  test("a payment made on its own, one that was given up, and cash", async () => {
    await enrolledWith(DEPOSIT);
    fake.setPayment((await press()).get("tracker")!, { state: "TRACKER_CANCELLED" });
    await press(after(0.1));
    fake.pay((await press(after(0.2))).get("tracker")!);
    await check(after(0.2));
    await press(after(0.3)); // to approve the rest
    await payByHand(db, s.owner, { enrollmentId, number: 2, how: "paid" }, after(0.4));
    expect(changes()).toBeGreaterThan(5);
    expect(unlocked()).toEqual([]);
  });

  test("automatic payments that are over because the owner says so", async () => {
    await enrolledWith();
    fake.approve((await press()).get("plan_id")!);
    await check();
    const [{ publicKey }] = await db.select().from(safepayAccounts);
    fake.revoke(publicKey);
    asked.length = 0;
    await disconnectSafepay(db, s.owner, after(2), { cancelledThere: true });
    asked.length = asked.indexOf("end"); // the transaction after it finds nothing left to change
    expect(changes()).toBe(1);
    expect(unlocked()).toEqual([]);
  });
});

test("leaving an account takes the locks before it looks and writes, so nobody can be sent there meanwhile", async () => {
  await enrolledWith(DEPOSIT);
  await press();
  await disconnectSafepay(db, s.owner, after(2));
  expect(changes()).toBeGreaterThan(0);
  expect(unlocked()).toEqual([]);
  const leaving = asked.slice(asked.lastIndexOf("begin"));
  expect(leaving[1]).toMatch(/from "safepay_accounts" where .* for update$/);
  // and whoever sends a student there has to hold the same row, before the enrollment
  asked.length = 0;
  await connectSafepay(db, s.owner, { ...fake.account(), webhookSecret: null }, after(2));
  await press(after(2));
  for (const [i, sql] of asked.entries()) if (/^insert into "safepay_payments"/.test(sql)) {
    const saving = asked.slice(asked.lastIndexOf("begin", i) + 1, i);
    expect(saving[0]).toMatch(/from "safepay_accounts" .* for share$/);
    expect(saving[1]).toMatch(LOCK);
  }
});
