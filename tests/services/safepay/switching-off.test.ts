import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/db/client";
import { academies, autopays, instalments, safepayAccounts, safepayPayments } from "@/db/schema";
import type { PaymentPlan } from "@/domain/instalments";
import type { Actor } from "@/domain/permissions";
import { setAcademyActive } from "@/services/academies";
import { ValidationError } from "@/services/errors";
import { safepayAccountOf } from "@/services/safepay/accounts";
import { getPaymentView, startCheckout } from "@/services/safepay/checkout";
import { connectSafepay, disconnectSafepay } from "@/services/safepay/connection";
import { stopAutopay } from "@/services/safepay/controls";
import { checkPayments } from "@/services/safepay/sync";
import type { FakeSafepay } from "../../helpers/fake-safepay";
import type { Seed } from "../../helpers/fixtures";
import { confirmedEnrollment } from "../../helpers/flows";
import { safepayEnrollment, WEBHOOK_SECRET } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const NOW = new Date("2027-01-10T10:00:00Z");
const FEB = new Date("2027-02-10T10:00:00Z");
const after = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
/** Two hours on, Safepay's pages that were opened at NOW no longer work. */
const LATER = after(2);
const DEPOSIT: PaymentPlan = { kind: "deposit_monthly", depositMinor: 5000, monthlyCount: 3 };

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

const press = (now = NOW, who = { actor, enrollmentId }) => startCheckout(db, who.actor, who.enrollmentId, now).then(({ url }) => new URL(url).searchParams);
const openApproval = async (now = NOW, who?: { actor: Actor; enrollmentId: string }) => (await press(now, who)).get("plan_id")!;
/** Automatic payments on, with instalment 1 charged. */
async function running(who = { actor, enrollmentId }): Promise<string> {
  const sub = fake.approve(await openApproval(NOW, who));
  await checkPayments(db, who.enrollmentId, NOW);
  return sub;
}
const keysOf = (keys: { publicKey: string; secretKey: string }) => ({ ...keys, webhookSecret: null });
const failure = (work: Promise<unknown>) =>
  work.then(() => "no error", (e: unknown) => (e instanceof ValidationError ? e.code : (e as Error).name));
const savedAccount = async () => (await db.select().from(safepayAccounts).where(eq(safepayAccounts.academyId, s.academy.id))).at(0);
const isOn = async () => (await db.select().from(academies).where(eq(academies.id, s.academy.id)))[0].active;
const statuses = async () =>
  (await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(asc(instalments.number))).map((l) => l.status);

/** What somebody else does at the very last moment: just before the next change is saved. */
function justBeforeSaving(act: () => Promise<unknown>) {
  const transaction = db.transaction.bind(db);
  db.transaction = (async (work, config) => {
    db.transaction = transaction;
    await act();
    return transaction(work, config);
  }) as typeof db.transaction;
}

const switchOff = (now: Date) => setAcademyActive(db, s.admin, s.academy.id, false, now);
const disconnect = (now: Date) => disconnectSafepay(db, s.owner, now);
const moveAway = (now: Date) => connectSafepay(db, s.owner, keysOf(fake.account()), now);

describe.each([
  ["switching the academy off", switchOff], ["disconnecting Safepay", disconnect], ["moving to another Safepay account", moveAway],
])("%s", (_, leave) => {
  test("is refused while automatic payments run, and works once they are stopped", async () => {
    await enrolledWith();
    await running();
    const before = await savedAccount();
    expect(await failure(leave(LATER))).toBe("autopays_running");
    expect(await savedAccount()).toEqual(before);
    expect(await isOn()).toBe(true);
    await stopAutopay(db, s.owner, enrollmentId, LATER);
    expect(await failure(leave(LATER))).toBe("no error");
  });

  test("is refused for an hour after a student opened Safepay's page", async () => {
    await enrolledWith(DEPOSIT);
    await press();
    expect(await failure(leave(after(1)))).toBe("payment_in_progress");
    expect(await failure(leave(after(1.1)))).toBe("no error");
  });

  test("is refused while the bank is still working on a first charge, however long that takes", async () => {
    await enrolledWith();
    fake.approve(await openApproval(), "QUEUED");
    expect(await failure(leave(LATER))).toBe("payment_in_progress");
    expect(await isOn()).toBe(true);
  });

  test("first records what a student did there that nobody had noticed yet", async () => {
    await enrolledWith();
    fake.approve(await openApproval());
    expect(await failure(leave(LATER))).toBe("autopays_running");
    expect(await statuses()).toEqual(["paid", "due", "due"]);
  });

  test.each([2, 71])("closes an approval whose first charge was declined %i hours ago, so Safepay can't try it again", async (hours) => {
    await enrolledWith();
    const planId = await openApproval();
    const sub = fake.approve(planId, "RETRY");
    await leave(after(hours));
    expect(fake.subscription(sub).status).toBe("CANCELED");
    expect(fake.plans.get(planId)).toMatchObject({ archived: true });
    expect(await db.select().from(autopays)).toMatchObject([{ status: "ended", endReason: "abandoned" }]);
  });

  test("while Safepay is still answering a student who pressed Pay: they aren't sent there", async () => {
    await enrolledWith();
    let left = "";
    fake.intercept = async (method, path) => {
      if (method !== "POST" || path !== "/client/plans/v1/") return;
      fake.intercept = null;
      left = await failure(leave(after(0.01)));
    };
    expect(await failure(press())).toBe("payment_changed");
    expect(left).toBe("no error");
    expect([...fake.plans.values()].map((p) => p.archived)).toEqual([true]);
    expect(await db.select().from(autopays)).toEqual([]);
  });

  test("the same for a student who goes back to an approval they left open", async () => {
    await enrolledWith();
    const planId = await openApproval();
    let left = "";
    fake.intercept = async (method, path) => {
      if (method !== "GET" || !path.startsWith("/client/plans/")) return;
      fake.intercept = null;
      left = await failure(leave(LATER));
    };
    expect(await failure(press(LATER))).toBe("payment_changed");
    expect(left).toBe("no error");
    expect(fake.plans.get(planId)).toMatchObject({ archived: true });
    expect(await db.select().from(autopays)).toMatchObject([{ status: "ended", endReason: "abandoned" }]);
  });

  test("is refused when a student is sent to Safepay's page at the last moment", async () => {
    await enrolledWith(DEPOSIT);
    const before = await savedAccount();
    justBeforeSaving(() => press());
    expect(await failure(leave(NOW))).toBe("payment_in_progress");
    expect(await savedAccount()).toEqual(before);
    expect(await isOn()).toBe(true);
    expect(await db.select().from(safepayPayments)).toMatchObject([{ status: "open" }]);
  });
});

describe("leaving Safepay", () => {
  test("says how many students are still being charged", async () => {
    await enrolledWith();
    await running();
    await running(await confirmedEnrollment(db, s, NOW, { studentName: "Zara Ahmed" }));
    await expect(disconnect(LATER)).rejects.toThrow(
      "Automatic payments are still running for 2 of this academy's students. Stop them first: they would be charged without notice.",
    );
  });

  test.each([["switching off", switchOff], ["disconnecting", disconnect]])("%s with Safepay down waits only for payments that may still go through", async (_, leave) => {
    await enrolledWith();
    await openApproval();
    fake.fault = "unreachable";
    expect(await failure(leave(LATER))).toBe("SafepayError");
    expect(await isOn()).toBe(true);
    expect(await savedAccount()).toBeDefined();
    expect(await failure(leave(after(24 * 5)))).toBe("no error"); // its page is long gone, and so is any retry
  });

  test("keys that no longer work don't keep the owner tied to them", async () => {
    await enrolledWith();
    await openApproval();
    fake.revoke((await savedAccount())!.publicKey);
    expect(await failure(disconnect(LATER))).toBe("no error");
    expect(await savedAccount()).toBeUndefined();
  });

  test("ends what was left open, and a student starts again with the new account", async () => {
    await enrolledWith();
    const oldPlan = await openApproval();
    const next = fake.account();
    await connectSafepay(db, s.owner, keysOf(next), LATER);
    fake.requests.length = 0;
    await checkPayments(db, enrollmentId, LATER);
    expect(fake.requests).toEqual([]); // the new account knows nothing about the old plan
    const newPlan = await openApproval(LATER);
    expect(newPlan).not.toBe(oldPlan);
    expect(fake.plans.get(newPlan)).toMatchObject({ owner: next.publicKey });
    expect((await db.select().from(autopays).orderBy(autopays.createdAt)).map((a) => [a.status, a.endReason])).toEqual([
      ["ended", "abandoned"], ["awaiting_approval", null],
    ]);
  });

  test("the same for a single payment", async () => {
    await enrolledWith(DEPOSIT);
    const old = (await press()).get("tracker");
    await moveAway(LATER);
    expect(await db.select().from(safepayPayments)).toMatchObject([{ ref: old, status: "abandoned" }]);
    expect((await press(LATER)).get("tracker")).not.toBe(old);
  });

  describe("while automatic payments run in an account whose keys Safepay no longer accepts", () => {
    const said = { cancelledThere: true };
    const leaving = [
      ["disconnecting", (opts: { cancelledThere?: boolean }) => disconnectSafepay(db, s.owner, LATER, opts)],
      ["moving to another account", (opts: { cancelledThere?: boolean }) => connectSafepay(db, s.owner, { ...keysOf(fake.account()), ...opts }, LATER)],
    ] as const;

    test.each(leaving)("%s takes the owner's word that they are over, and students pay the rest themselves", async (_, leave) => {
      await enrolledWith();
      await running();
      const before = await savedAccount();
      fake.revoke(before!.publicKey);
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await stopAutopay(db, s.owner, enrollmentId, LATER)).toEqual({ stopped: false });
      expect(await failure(leave({}))).toBe("account_lost");
      expect(await savedAccount()).toEqual(before);
      expect(await failure(leave(said))).toBe("no error");
      expect(await db.select().from(autopays)).toMatchObject([{ status: "ended", endReason: "stopped", endedAt: LATER, nextChargeOn: null }]);
      expect((await getPaymentView(db, actor, enrollmentId, LATER)).step).toEqual({ kind: "pay", number: 2, amountMinor: 10000 });
    });

    test.each(leaving)("%s doesn't take it while the keys still work", async (_, leave) => {
      await enrolledWith();
      await running();
      expect(await failure(leave(said))).toBe("autopays_running");
      expect(await db.select().from(autopays)).toMatchObject([{ status: "active" }]);
    });

    test("nor does it while Safepay isn't answering, which proves nothing", async () => {
      await enrolledWith();
      await running();
      fake.fault = "unreachable";
      expect(await failure(disconnectSafepay(db, s.owner, LATER, said))).toBe("autopays_running");
      expect(await db.select().from(autopays)).toMatchObject([{ status: "active" }]);
    });
  });

  test("an owner with nothing running can leave even when this site's own key is lost", async () => {
    await enrolledWith();
    vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 9).toString("base64"));
    await disconnect(LATER);
    expect(await savedAccount()).toBeUndefined();
  });

  test("switching an academy back on is never held up", async () => {
    await enrolledWith();
    await running();
    expect(await failure(setAcademyActive(db, s.admin, s.academy.id, true, LATER))).toBe("no error");
  });
});

test("going back to an account that was used before is a move like any other: a student who is paying holds it up", async () => {
  await enrolledWith(DEPOSIT);
  const { publicKey } = (await savedAccount())!;
  fake.pay((await press()).get("tracker")!);
  await checkPayments(db, enrollmentId, NOW);
  await openApproval(); // never finished
  await moveAway(LATER);
  await press(after(3), await confirmedEnrollment(db, s, LATER, { studentName: "Zara Ahmed" }));
  expect(await failure(connectSafepay(db, s.owner, keysOf(fake.replaceKeys(publicKey)), after(3.1)))).toBe("payment_in_progress");
});

describe("new keys for the same Safepay account", () => {
  test("are saved while automatic payments run, and the payments go on", async () => {
    await enrolledWith();
    const sub = await running();
    const next = fake.replaceKeys((await savedAccount())!.publicKey);
    await connectSafepay(db, s.owner, keysOf(next), LATER);
    expect(await savedAccount()).toMatchObject({ publicKey: next.publicKey, connectedAt: NOW });
    expect((await safepayAccountOf(db, s.academy.id))!.webhookSecret).toBe(WEBHOOK_SECRET); // kept, because the form was left empty
    fake.charge(sub, "COMPLETE", FEB);
    await checkPayments(db, enrollmentId, FEB);
    expect(await statuses()).toEqual(["paid", "paid", "due"]);
  });

  test("don't lose a student who is on Safepay's page: a payment made there counts", async () => {
    await enrolledWith(DEPOSIT);
    const ref = (await press()).get("tracker")!;
    const next = fake.replaceKeys((await savedAccount())!.publicKey);
    fake.pay(ref);
    await connectSafepay(db, s.owner, keysOf(next), after(0.1));
    expect(await savedAccount()).toMatchObject({ publicKey: next.publicKey, connectedAt: NOW });
    await checkPayments(db, enrollmentId, after(0.1));
    expect(await statuses()).toEqual(["paid", "due", "due", "due"]);
  });

  test("nor one who is approving automatic payments there", async () => {
    await enrolledWith();
    const planId = await openApproval();
    const next = fake.replaceKeys((await savedAccount())!.publicKey);
    fake.approve(planId);
    await connectSafepay(db, s.owner, keysOf(next), after(0.1));
    await checkPayments(db, enrollmentId, after(0.1));
    expect(await statuses()).toEqual(["paid", "due", "due"]);
  });
});

describe("from Safepay's test mode to the live site", () => {
  test("payments that were only tried out don't hold it up", async () => {
    await enrolledWith();
    await running();
    vi.stubEnv("SAFEPAY_ENV", "production");
    const live = fake.account();
    await connectSafepay(db, s.owner, { ...live, webhookSecret: "live secret" }, LATER);
    expect((await getPaymentView(db, actor, enrollmentId, LATER)).step).toMatchObject({ kind: "approve", firstNumber: 2, count: 2 });
    expect(fake.plans.get(await openApproval(LATER))).toMatchObject({ owner: live.publicKey });
  });

  test("but real payments can't be left behind for test ones", async () => {
    await enrolledWith();
    await running();
    await db.update(safepayAccounts).set({ environment: "production" });
    expect(await failure(moveAway(LATER))).toBe("autopays_running");
  });
});
