import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { messageFor } from "@/lib/actions";
import { safepayApi, SafepayError, type SafepayApi } from "@/services/safepay/client";
import { safepayEnv, safepayHosts, testIntervalMinutes } from "@/services/safepay/config";
import { FakeSafepay, NO_FUNDS } from "../../helpers/fake-safepay";

const NOW = new Date("2027-01-10T10:00:00Z");
let fake: FakeSafepay;
let keys: { publicKey: string; secretKey: string };
let api: SafepayApi;

beforeEach(() => {
  fake = new FakeSafepay(() => NOW);
  keys = fake.account();
  api = safepayApi(keys, "sandbox");
  vi.stubGlobal("fetch", fake.fetch);
});

const plan = (over: Partial<Parameters<SafepayApi["createPlan"]>[0]> = {}) =>
  api.createPlan({ name: "O Level Chemistry, 3 payments", product: "icl-1", amountMinor: 10000, cycles: 3, trialDays: 0, ...over });
const errorOf = async (work: Promise<unknown>): Promise<SafepayError> => {
  const e = await work.then(() => null, (e: unknown) => e);
  expect(e).toBeInstanceOf(SafepayError);
  return e as SafepayError;
};

describe("one-off payments", () => {
  test("opens a payment, then reads back that it was paid", async () => {
    const opened = await api.createPayment({ amountMinor: 10000, orderId: "enr:1" });
    expect(fake.requests).toEqual([{
      method: "POST", path: "/order/payments/v3/",
      body: {
        merchant_api_key: keys.publicKey, intent: "CYBERSOURCE", mode: "payment", currency: "PKR", amount: 10000,
        metadata: { source: "hosted", order_id: "enr:1" }, include_fees: false,
      },
    }]);
    expect(opened).toEqual({ ref: expect.stringMatching(/^track_/), publicKey: keys.publicKey, state: "TRACKER_STARTED", amountMinor: 10000, currency: "PKR" });
    fake.pay(opened.ref);
    expect((await api.getPayment(opened.ref)).state).toBe("TRACKER_ENDED");
  });
  test("the address to send the student to", async () => {
    const url = new URL(api.paymentUrl({ ref: "track_1", token: "t+/=", returnUrl: "https://a.test/done", cancelUrl: "https://a.test/pay" }));
    expect(url.origin + url.pathname).toBe("https://sandbox.api.getsafepay.com/embedded/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      environment: "sandbox", tbt: "t+/=", tracker: "track_1", source: "hosted", redirect_url: "https://a.test/done", cancel_url: "https://a.test/pay",
    });
  });
});

describe("plans for automatic payments", () => {
  test("a monthly plan with a fixed number of payments and a name Safepay accepts", async () => {
    const id = await plan({ name: "GCSE Maths & Physics (évening): 3 payments", trialDays: 31 });
    expect(fake.plans.get(id)).toMatchObject({
      name: "GCSE Maths Physics evening 3 payments", product: "icl-1", amount: "10000", currency: "PKR",
      interval: "MONTH", interval_count: 1, number_of_billing_cycles: 3, trial_period_days: 31, archived: false,
    });
    expect(fake.plans.get(await plan({ name: "کیمسٹری, 3 payments" }))?.name).toBe("3 payments");
  });
  test("a plan that came out wrong is archived, never used: 0 payments would mean charging forever", async () => {
    fake.forceCycles = 0;
    await errorOf(plan());
    expect([...fake.plans.values()].map((p) => p.archived)).toEqual([true]);
  });
  test("the sandbox can charge every few minutes instead of monthly, with no trial", async () => {
    vi.stubEnv("SAFEPAY_TEST_INTERVAL_MINUTES", "3");
    expect(fake.plans.get(await plan({ trialDays: 31 }))).toMatchObject({ interval: "MINUTE_TEST_INTERVAL", interval_count: 3, trial_period_days: 0 });
  });
  test("archiving twice, or a plan that is gone, is fine", async () => {
    const id = await plan();
    await api.archivePlan(id);
    await api.archivePlan(id);
    await api.archivePlan("plan_gone");
    expect(fake.plans.get(id)?.archived).toBe(true);
  });
  test("the address to approve automatic payments at", () => {
    const url = new URL(api.approvalUrl({ planId: "plan_1", reference: "ref-1", token: "tok", returnUrl: "https://a.test/done", cancelUrl: "https://a.test/pay" }));
    expect(url.origin + url.pathname).toBe("https://sandbox.api.getsafepay.com/checkout/auth/login");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      plan_id: "plan_1", auth_token: "tok", env: "sandbox", redirect_url: "https://a.test/done", cancel_url: "https://a.test/pay", reference: "ref-1",
    });
  });
});

describe("subscriptions", () => {
  test("finds a plan's subscriptions among hundreds of others, several pages in", async () => {
    const others = await plan();
    const mine = await plan({ product: "icl-2" });
    for (let i = 0; i < 250; i++) fake.approve(others);
    const sub = fake.approve(mine);
    expect(await api.subscriptionsOf(mine)).toEqual([
      { id: sub, planId: mine, status: "ACTIVE", createdAt: NOW, nextChargeAt: new Date("2027-02-10T09:59:59Z") },
    ]);
  });
  test.each(["TRIALING", "TRAILING"])("in a trial (%s), the next charge is the day the trial ends", async (status) => {
    const sub = fake.approve(await plan({ trialDays: 31 }));
    fake.setSubscription(sub, { status }); // the sandbox says TRIALING, its documentation TRAILING
    expect(await api.getSubscription(sub)).toMatchObject({ status, nextChargeAt: new Date("2027-02-10T10:00:00Z") });
  });
  test("stopping cancels, or pauses with charges voided once Safepay refuses to cancel", async () => {
    const running = fake.approve(await plan());
    expect((await api.stopSubscription(running)).status).toBe("CANCELED");
    const failing = fake.approve(await plan());
    const charge = fake.charge(failing, "RETRY");
    expect((await api.stopSubscription(failing)).status).toBe("CANCELED");
    expect(await api.chargesOf(failing)).toMatchObject([{ status: "COMPLETE" }, { ref: charge, status: "VOID" }]); // no more tries
    const gaveUp = fake.approve(await plan());
    fake.setSubscription(gaveUp, { status: "UNPAID" }); // which its documentation says it won't cancel
    expect((await api.stopSubscription(gaveUp)).status).toBe("PAUSED");
    expect((await api.stopSubscription(running)).status).toBe("CANCELED"); // stopped already, which is what we want
    expect((await api.stopSubscription(gaveUp)).status).toBe("PAUSED");
    expect(fake.subscription(gaveUp)).toEqual({ status: "PAUSED", voided: true });
    expect(fake.requests.filter((r) => r.method === "PUT")).toHaveLength(1); // Safepay refuses to change a pause it already has
  });
  test("an entry for nothing, such as the start of a trial, isn't a charge", async () => {
    const entry = { token: "txn_0", status: "COMPLETE", amount: "0", currency: "PKR", charge_at: NOW.toISOString(), subscription_id: "sub_1", failures: [] };
    vi.stubGlobal("fetch", async () => Response.json({ data: { transactions: [entry], count: 1 } }));
    expect(await api.chargesOf("sub_1")).toEqual([]);
  });
  test("its charges, oldest first, with why one failed", async () => {
    const id = await plan();
    const sub = fake.approve(id);
    fake.approve(id);
    fake.charge(sub, "RETRY", new Date("2027-02-10T10:00:00Z"));
    expect(await api.chargesOf(sub)).toEqual([
      { ref: expect.stringMatching(/^txn_/), status: "COMPLETE", amountMinor: 10000, currency: "PKR", at: NOW, failure: null },
      { ref: expect.stringMatching(/^txn_/), status: "RETRY", amountMinor: 10000, currency: "PKR", at: new Date("2027-02-11T10:00:00Z"), failure: NO_FUNDS },
    ]);
  });
  test.each([["oldest first", [1, 2]], ["newest first", [2, 1]]])("of several failures, listed %s, the latest one's reason", async (_, days) => {
    const sub = fake.approve(await plan(), "RETRY");
    const failures = days.map((day) => ({ error: `error performing action 'SALE': reason ${day} ${keys.publicKey}`, created_at: `2027-01-1${day}T10:00:00Z` }));
    fake.intercept = async (_, path) => (path.includes("/v1/txn_") ? Response.json({ data: { transaction: { failures } } }) : undefined);
    expect(await api.chargesOf(sub)).toMatchObject([{ failure: "reason 2 …" }]); // and never with a key in it
  });
  test("a charge that failed is reported even when Safepay won't say why", async () => {
    const sub = fake.approve(await plan(), "RETRY");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.intercept = async (_, path) => (path.includes("/v1/txn_") ? Response.json({ error: "out of order" }, { status: 500 }) : undefined);
    expect(await api.chargesOf(sub)).toMatchObject([{ status: "RETRY", failure: null }]);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^Why txn_\S+ failed could not be read$/), expect.objectContaining({ status: 500 }));
    log.mockRestore();
  });
});

describe("when Safepay refuses or can't be reached", () => {
  test("rejected keys are told apart from no answer, and no error shows a key", async () => {
    const wrong = "f".repeat(64);
    const rejected = await errorOf(safepayApi({ ...keys, secretKey: wrong }, "sandbox").token());
    expect(rejected).toMatchObject({ status: 401, keysRejected: true });
    fake.fault = "unreachable";
    const silent = await errorOf(api.token());
    expect(silent).toMatchObject({ status: null, keysRejected: false });
    for (const e of [rejected, silent]) {
      const shown = `${e.message} ${e.stack} ${JSON.stringify(e)}`;
      expect(shown).not.toContain(wrong);
      expect(shown).not.toContain(keys.secretKey);
    }
  });
  test.each([
    [{ error: "amount: must be at least 10000" }, " (amount: must be at least 10000)"],
    [{ data: null, status: { errors: ["metadata.source is required", "intent is required"], message: "fail" } }, " (metadata.source is required; intent is required)"],
    [{ error: "x".repeat(500) }, ` (${"x".repeat(200)})`],
    [{ error: { code: 7 } }, ""],
    ["<html>Bad Request</html>", ""],
  ])("a refusal keeps Safepay's own reason: %j", async (said, reason) => {
    vi.stubGlobal("fetch", async () => new Response(typeof said === "string" ? said : JSON.stringify(said), { status: 400 }));
    expect((await errorOf(api.token())).message).toBe(`Safepay POST /client/passport/v1/token: answered 400${reason}`);
  });
  test("but never a key that Safepay repeats in it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: `no client ${keys.publicKey} with ${keys.secretKey}` }, { status: 401 }));
    expect((await errorOf(api.token())).message).toBe("Safepay POST /client/passport/v1/token: answered 401 (no client … with …)");
  });
  test.each([
    [401, "Card payments aren't working at this academy right now, because Safepay no longer accepts its keys. The owner can enter them again in Settings."],
    [400, "Safepay didn't accept that, and trying again won't help. The academy can ask ICL to look into it."],
    [503, "Safepay isn't answering right now. Try again in a few minutes."],
    [null, "Safepay isn't answering right now. Try again in a few minutes."],
  ])("what a person reads after %s, with the reason in the log", (status, words) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = new SafepayError("POST", "/client/plans/v1/", status);
    expect(messageFor(e)).toBe(words);
    expect(log).toHaveBeenCalledWith(e);
    log.mockRestore();
  });
  test("more results than it can go through is an error, not 'nothing found'", async () => {
    const others = () => Array.from({ length: 100 }, () => ({ token: `sub_${randomUUID()}`, plan_id: "plan_other" }));
    vi.stubGlobal("fetch", async () => Response.json({ data: { subscriptions: others(), count: "100000" } }));
    expect((await errorOf(api.subscriptionsOf("plan_1"))).message).toBe("Safepay GET /client/subscriptions/v1/search: more than 2000 results");
  });
  test("an answer without the fields we need is an error, not a guess", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: { tracker: { token: "track_1" } } })));
    expect(await errorOf(api.getPayment("track_1"))).toMatchObject({ status: 200, keysRejected: false });
    vi.stubGlobal("fetch", async () => new Response("<html>busy</html>"));
    await errorOf(api.token());
  });
});

describe("which Safepay this site uses", () => {
  test("the sandbox in development; on the live site nothing until it is chosen", () => {
    vi.stubEnv("SAFEPAY_ENV", undefined);
    expect(safepayEnv()).toBe("sandbox");
    vi.stubEnv("NODE_ENV", "production");
    expect(safepayEnv()).toBeNull();
    vi.stubEnv("SAFEPAY_ENV", "live"); // a typo switches card payments off, never to test cards
    expect(safepayEnv()).toBeNull();
    vi.stubEnv("SAFEPAY_ENV", "production");
    expect(safepayEnv()).toBe("production");
  });
  test("the test-only settings do nothing with real money", () => {
    vi.stubEnv("SAFEPAY_TEST_INTERVAL_MINUTES", "3");
    vi.stubEnv("SAFEPAY_URL", "http://localhost:54330");
    expect(testIntervalMinutes()).toBe(3);
    expect(safepayHosts("sandbox")).toEqual({ api: "http://localhost:54330", checkout: "http://localhost:54330" });
    vi.stubEnv("SAFEPAY_ENV", "production");
    expect(testIntervalMinutes()).toBeNull();
    expect(safepayHosts("production")).toEqual({ api: "https://api.getsafepay.com", checkout: "https://getsafepay.com" });
    vi.stubEnv("SAFEPAY_ENV", "sandbox");
    vi.stubEnv("NODE_ENV", "production");
    expect(safepayHosts("sandbox").api).toBe("https://sandbox.api.getsafepay.com");
  });
});
