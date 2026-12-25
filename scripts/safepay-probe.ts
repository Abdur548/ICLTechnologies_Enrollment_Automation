/**
 * Asks Safepay's real sandbox the questions its documentation leaves open, with the two sandbox
 * keys in .env.local. Prints the page to open, then whatever Safepay says whenever it changes.
 *
 *   npx tsx scripts/safepay-probe.ts pay                 one payment of Rs 100
 *   npx tsx scripts/safepay-probe.ts equal               3 automatic payments of Rs 100, 3 minutes apart
 *   npx tsx scripts/safepay-probe.ts delayed             2 monthly payments of Rs 100, starting in 31 days
 *   npx tsx scripts/safepay-probe.ts failing             2 of Rs 4,051 (the sandbox declines that amount), starting tomorrow
 *   npx tsx scripts/safepay-probe.ts end-trial <sub_…>   makes the first automatic charge happen now
 *   npx tsx scripts/safepay-probe.ts stop <sub_…>        stops a subscription the way the app does
 *   npx tsx scripts/safepay-probe.ts watch <plan_…>      goes on watching a plan opened earlier
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { safepayApi, SafepayError } from "../src/services/safepay/client";

const PORT = 54331;
const WATCH_MINUTES = Number(process.env.WATCH_MINUTES ?? 20);

process.loadEnvFile(".env.local");
const publicKey = process.env.SAFEPAY_SANDBOX_PUBLIC_KEY;
const secretKey = process.env.SAFEPAY_SANDBOX_SECRET_KEY;
if (!publicKey || !secretKey) throw new Error("Put SAFEPAY_SANDBOX_PUBLIC_KEY and SAFEPAY_SANDBOX_SECRET_KEY in .env.local first");
const api = safepayApi({ publicKey, secretKey }, "sandbox");

const say = (text: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);
const hide = (text: string) => text.replaceAll(publicKey, "<public key>").replaceAll(secretKey, "<secret key>").replace(/"phone":"[^"]*"/g, '"phone":"<hidden>"');

/** Safepay's own words, for fields the client doesn't read. */
async function raw(method: string, path: string, body?: unknown): Promise<string> {
  const res = await fetch(`https://sandbox.api.getsafepay.com${path}`, {
    method, headers: { "content-type": "application/json", "X-SFPY-MERCHANT-SECRET": secretKey! }, body: body ? JSON.stringify(body) : undefined,
  });
  return `${res.status} ${hide(await res.text())}`;
}

/** Where Safepay sends the shopper back to. Shows what it adds to the address. */
function listenForReturn() {
  const server = createServer((req, res) => {
    if (req.url !== "/favicon.ico") say(`the shopper came back to ${req.url}`);
    res.end("Back from Safepay. You can close this page.");
  });
  server.on("error", () => say("another probe is already listening for the shopper's return"));
  server.listen(PORT).unref();
  return { returnUrl: `http://localhost:${PORT}/done`, cancelUrl: `http://localhost:${PORT}/cancelled` };
}

async function watch(look: () => Promise<{ lines: string[]; finished: boolean }>) {
  let last = "";
  const until = Date.now() + WATCH_MINUTES * 60_000;
  while (Date.now() < until) {
    try {
      const { lines, finished } = await look();
      const text = lines.join("\n    ");
      if (text !== last) say(text);
      last = text;
      if (finished) return;
    } catch (e) {
      say(e instanceof SafepayError ? e.message : String(e));
    }
    await new Promise((done) => setTimeout(done, 5_000));
  }
  say(`stopped watching after ${WATCH_MINUTES} minutes`);
}

const at = (date: Date | null) => date?.toISOString() ?? "none";

const watchPlan = (planId: string, payments: number) =>
  watch(async () => {
    const subs = await api.subscriptionsOf(planId);
    const lines = [`${subs.length} subscription(s) of ${planId}`];
    let ended = false;
    for (const s of subs) {
      const charges = await api.chargesOf(s.id);
      lines.push(`${s.id} ${s.status}, created ${at(s.createdAt)}, next charge ${at(s.nextChargeAt)}`);
      for (const c of charges) lines.push(`  ${c.ref} ${c.status} ${c.amountMinor} ${c.currency} at ${at(c.at)}${c.failure ? ` (${c.failure})` : ""}`);
      if (charges.some((c) => c.status === "RETRY" || c.status === "FAILED")) lines.push(await raw("GET", `/client/transactions/v1/search?subscription_ids=${s.id}&limit=100`));
      ended ||= s.status === "ENDED" && charges.filter((c) => c.status === "COMPLETE").length >= payments;
    }
    return { lines, finished: ended };
  });

async function approve(name: string, amountMinor: number, cycles: number, trialDays: number) {
  const reference = randomUUID();
  const planId = await api.createPlan({ name, product: `icl-${reference}`, amountMinor, cycles, trialDays });
  say(`plan ${planId}, reference ${reference}`);
  say(`open: ${api.approvalUrl({ planId, reference, token: await api.token(), ...listenForReturn() })}`);
  await watchPlan(planId, cycles);
}

async function main() {
  const [what, id] = process.argv.slice(2);
  if (what === "pay") {
    const payment = await api.createPayment({ amountMinor: 10_000, orderId: `probe:${randomUUID()}` });
    say(`open: ${api.paymentUrl({ ref: payment.ref, token: await api.token(), ...listenForReturn() })}`);
    await watch(async () => {
      const p = await api.getPayment(payment.ref);
      return { lines: [`${p.ref} ${p.state} ${p.amountMinor} ${p.currency}`], finished: p.state === "TRACKER_ENDED" };
    });
  } else if (what === "equal") {
    process.env.SAFEPAY_TEST_INTERVAL_MINUTES = "3";
    await approve("Probe equal 3 payments", 10_000, 3, 0);
  } else if (what === "delayed") {
    await approve("Probe delayed 2 payments", 10_000, 2, 31);
  } else if (what === "failing") {
    await approve("Probe failing 2 payments", 405_100, 2, 1);
  } else if (what === "end-trial" && id) {
    // Ending the trial leaves the charge on its old date. Moving the billing date as well plans a new one for now.
    for (const change of [{ trial_end: "now" }, { billing_cycle_anchor: "now", proration_behavior: "NONE_PRORATION_BEHAVIOR" }]) {
      say(await raw("PUT", `/client/subscriptions/v1/${id}`, change));
    }
  } else if (what === "stop" && id) {
    say(JSON.stringify(await api.stopSubscription(id)));
  } else if (what === "watch" && id) {
    await watchPlan(id, Infinity);
  } else {
    throw new Error("Say what to try: pay, equal, delayed, failing, end-trial <sub_…>, stop <sub_…> or watch <plan_…>");
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? hide(e.message) : e);
    process.exit(1);
  },
);
