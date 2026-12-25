import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DateTime } from "luxon";

/** What the bank says about a card without enough money on it. Safepay puts its own words before it. */
export const NO_FUNDS =
  "Your account does not have sufficient funds for this transaction. Please try again when your account has the necessary funds or use a different card.";

export type ChargeStatus = "READY" | "QUEUED" | "COMPLETE" | "RETRY" | "FAILED" | "VOID" | "REFUNDED";

/** `owner` names the account; its keys may be replaced. */
type Account = { owner: string; publicKey: string };
type Payment = { owner: string; client: string; state: string; amount: number; currency: string };
type Plan = {
  owner: string; name: string; product: string; amount: string; currency: string; interval: string; interval_count: number;
  number_of_billing_cycles: number; trial_period_days: number; archived: boolean;
};
type Subscription = {
  owner: string; planId: string; status: string; createdAt: Date; trialEnd: Date | null; periodEnd: Date | null; paidCycles: number; voided: boolean;
  resumed: { at: Date; paidCycles: number } | null;
};
type Charge = { sub: string; status: ChargeStatus; at: Date; failures: Date[]; type: "PAYMENT" | "REFUND" };

const PLAN_FIELDS = [
  "name", "product", "amount", "currency", "type", "interval", "interval_count", "number_of_billing_cycles", "trial_period_days", "active", "description",
];
const FINISHED = ["CANCELED", "PAUSED", "ENDED", "INCOMPLETE_EXPIRED"];
const DAY_MS = 86_400_000;

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, ...errors: string[]) => answer(status, { data: null, status: { errors, message: "fail" } });

/**
 * A stand-in for Safepay, for automated tests only. It answers the calls our client makes the way
 * Safepay's own sandbox does, refusals included, and refuses every other address.
 */
export class FakeSafepay {
  fault: "none" | "unreachable" | number = "none";
  /** Runs before each call is answered: what else happens at that moment, or another answer altogether. */
  intercept: ((method: string, path: string) => Promise<Response | void>) | null = null;
  /** Answers a new plan with this many cycles instead of the number asked for. */
  forceCycles: number | null = null;
  readonly requests: { method: string; path: string; body: unknown }[] = [];
  readonly plans = new Map<string, Plan>();
  private accounts = new Map<string, Account>(); // by secret key
  private payments = new Map<string, Payment>();
  private subscriptions = new Map<string, Subscription>();
  private charges = new Map<string, Charge>();

  /** Set `now` to move the stand-in's clock. */
  constructor(public now: () => Date = () => new Date()) {}

  /** Adds an academy's Safepay account. */
  account(owner?: string): { publicKey: string; secretKey: string } {
    const keys = { publicKey: `sec_${randomUUID()}`, secretKey: randomBytes(32).toString("hex") };
    this.accounts.set(keys.secretKey, { owner: owner ?? keys.publicKey, publicKey: keys.publicKey });
    return keys;
  }

  /** The keys stop working. */
  revoke(publicKey: string): void {
    for (const [secret, account] of this.accounts) if (account.publicKey === publicKey) this.accounts.delete(secret);
  }

  /** The owner replaces an account's keys in Safepay's dashboard. */
  replaceKeys(publicKey: string): { publicKey: string; secretKey: string } {
    const { owner } = [...this.accounts.values()].find((account) => account.publicKey === publicKey)!;
    this.revoke(publicKey);
    return this.account(owner);
  }

  /** The student pays on Safepay's payment page. */
  pay(ref: string): void {
    this.get(this.payments, ref).state = "TRACKER_ENDED";
  }

  setPayment(ref: string, patch: Partial<Payment>): void {
    Object.assign(this.get(this.payments, ref), patch);
  }

  /**
   * The student approves automatic payments. Safepay charges within a minute, unless the plan starts
   * with a trial; null means it doesn't list a charge yet.
   */
  approve(planId: string, firstCharge: ChargeStatus | null = "COMPLETE"): string {
    const plan = this.get(this.plans, planId);
    if (plan.archived) throw new Error("Safepay takes no new approvals for an archived plan");
    const id = `sub_${randomUUID()}`;
    const createdAt = this.now();
    const trialEnd = plan.trial_period_days > 0 ? DateTime.fromJSDate(createdAt).plus({ days: plan.trial_period_days }).toJSDate() : null;
    this.subscriptions.set(id, {
      owner: plan.owner, planId, status: trialEnd ? "TRIALING" : "INCOMPLETE", createdAt, trialEnd, periodEnd: null, paidCycles: 0, voided: false, resumed: null,
    });
    this.startPeriod(id, 1);
    if (trialEnd) this.planCharge(id, trialEnd);
    else if (firstCharge) this.charge(id, firstCharge);
    return id;
  }

  /** Safepay charges the card by itself: the charge it has planned, if there is one. */
  charge(sub: string, status: ChargeStatus = "COMPLETE", at: Date = this.now()): string {
    this.get(this.subscriptions, sub);
    const ref = this.planned(sub)[0] ?? this.planCharge(sub, at);
    this.get(this.charges, ref).at = at;
    this.setCharge(ref, status);
    return ref;
  }

  /**
   * The nth period runs until a second before the next charge. It is counted from the first charge's
   * date, so a charge that came late doesn't move the ones after it. Only resuming late starts the
   * count afresh. The answer is that next charge.
   */
  private startPeriod(sub: string, n: number): Date {
    const s = this.get(this.subscriptions, sub);
    const { interval, interval_count } = this.get(this.plans, s.planId);
    const periods = (n - (s.resumed?.paidCycles ?? 0)) * interval_count;
    const step = interval === "MONTH" ? { months: periods } : { minutes: periods };
    const next = DateTime.fromJSDate(s.resumed?.at ?? s.trialEnd ?? s.createdAt, { zone: "UTC" }).plus(step).toJSDate();
    s.periodEnd = new Date(next.getTime() - 1000);
    return next;
  }

  /** Safepay lists the next charge as soon as the one before it went through, with its date. */
  private planCharge(sub: string, at: Date): string {
    const ref = `txn_${randomUUID()}`;
    this.charges.set(ref, { sub, status: "READY", at, failures: [], type: "PAYMENT" });
    return ref;
  }

  private planned(sub: string, ...statuses: ChargeStatus[]): string[] {
    const open = statuses.length > 0 ? statuses : ["READY"];
    return [...this.charges].filter(([, c]) => c.sub === sub && open.includes(c.status)).map(([ref]) => ref);
  }

  /** The owner refunds a charge in Safepay's dashboard. Safepay lists the refund beside the charges. */
  refund(txn: string, at: Date = this.now()): void {
    this.charges.set(`txn_${randomUUID()}`, { ...this.get(this.charges, txn), at, type: "REFUND" });
  }

  /**
   * What becomes of a charge. As in the sandbox, one that fails leaves the subscription's status
   * alone: the PAST_DUE and UNPAID of Safepay's documentation never showed. Set those by hand.
   */
  setCharge(txn: string, status: ChargeStatus): void {
    const charge = this.get(this.charges, txn);
    const s = this.get(this.subscriptions, charge.sub);
    const plan = this.get(this.plans, s.planId);
    charge.status = status;
    if (status === "RETRY" || status === "FAILED") charge.failures.push(charge.at);
    if (status === "RETRY") charge.at = new Date(charge.at.getTime() + DAY_MS); // the same charge, tried again a day later
    if (FINISHED.includes(s.status)) return;
    if (status === "COMPLETE") {
      s.paidCycles += 1;
      s.status = s.paidCycles >= plan.number_of_billing_cycles ? "ENDED" : "ACTIVE";
      const next = this.startPeriod(charge.sub, s.paidCycles);
      if (s.status === "ACTIVE") this.planCharge(charge.sub, next);
    }
  }

  setSubscription(sub: string, patch: { status?: string; nextChargeAt?: Date }): void {
    const s = this.get(this.subscriptions, sub);
    if (patch.status) s.status = patch.status;
    if (patch.nextChargeAt) {
      if (s.status === "TRIALING") s.trialEnd = patch.nextChargeAt;
      else s.periodEnd = patch.nextChargeAt;
      for (const ref of this.planned(sub)) this.get(this.charges, ref).at = patch.nextChargeAt;
    }
  }

  /**
   * Somebody resumes a paused subscription in Safepay's dashboard. If the day of the payment it held
   * back has passed, the sandbox adds one that is due at once, and counts the months from there.
   * The answer is that added charge.
   */
  resume(sub: string): string | null {
    const s = this.get(this.subscriptions, sub);
    s.status = "ACTIVE";
    if (!this.planned(sub).some((ref) => this.get(this.charges, ref).at <= this.now())) return null;
    s.resumed = { at: this.now(), paidCycles: s.paidCycles };
    return this.planCharge(sub, this.now());
  }

  subscription(sub: string): { status: string; voided: boolean } {
    const { status, voided } = this.get(this.subscriptions, sub);
    return { status, voided };
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (!url.hostname.endsWith("getsafepay.com")) throw new Error(`Tests may not use the network: ${url.origin}`);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    this.requests.push({ method, path: url.pathname + url.search, body });
    if (this.fault === "unreachable") throw new TypeError("fetch failed");
    if (typeof this.fault === "number") return answer(this.fault, { error: "something went wrong" });
    const instead = await this.intercept?.(method, url.pathname);
    if (instead) return instead;
    const account = this.accounts.get(new Headers(init?.headers).get("x-sfpy-merchant-secret") ?? "");
    if (!account) return refused(401, "unauthorized", "strategies/secret: could not fetch client, error: Resource with this identifier not found");
    return this.route(method, url, body, account);
  };

  private route(method: string, url: URL, body: Record<string, unknown> | null, { owner, publicKey }: Account): Response {
    const path = url.pathname;
    const mine = <T extends { owner: string }>(all: Map<string, T>, id: string) => (all.get(id)?.owner === owner ? all.get(id)! : null);
    const called = (m: string, pattern: RegExp) => (method === m ? path.match(pattern) : null);
    let found: RegExpMatchArray | null;

    if (called("POST", /^\/client\/passport\/v1\/token$/)) {
      return answer(200, { data: randomBytes(57).toString("base64"), status: { errors: [], message: "success" } });
    }
    if (called("POST", /^\/order\/payments\/v3\/$/)) {
      if (body?.merchant_api_key !== publicKey) return refused(403, "client does not conform to required type");
      if (!(body.metadata as { source?: string } | undefined)?.source) return refused(400, "metadata.source is required");
      const ref = `track_${randomUUID()}`;
      this.payments.set(ref, { owner, client: publicKey, state: "TRACKER_STARTED", amount: Number(body.amount), currency: String(body.currency) });
      return this.tracker(201, ref);
    }
    if ((found = called("GET", /^\/order\/payments\/v3\/([^/]+)\/status$/))) {
      return mine(this.payments, found[1]) ? this.tracker(200, found[1]) : refused(404, "tracker not found");
    }
    if (called("POST", /^\/client\/plans\/v1\/$/)) return this.createPlan(body ?? {}, owner);
    if ((found = called("GET", /^\/client\/plans\/v1\/([^/]+)\/$/)) || (found = called("DELETE", /^\/client\/plans\/v1\/([^/]+)\/$/))) {
      const plan = mine(this.plans, found[1]);
      if (!plan) return answer(404, { error: "plan not found" });
      if (method === "DELETE") {
        plan.archived = true;
        return answer(200, { data: { request_id: "" } });
      }
      const { owner: merchant_api_key, ...fields } = plan;
      return answer(200, { data: { plan: { token: found[1], merchant_api_key, ...fields, active: !plan.archived }, request_id: "" } });
    }
    if (called("GET", /^\/client\/subscriptions\/v1\/search$/)) {
      const all = [...this.subscriptions].filter(([, s]) => s.owner === owner).map(([id]) => this.subscriptionBody(id)); // plan_ids is ignored
      return answer(200, { data: { subscriptions: pageOf(all, url), count: String(all.length), direction: "", sort_by: "" } });
    }
    if ((found = called("GET", /^\/client\/subscriptions\/v1\/([^/]+)$/))) {
      if (!mine(this.subscriptions, found[1])) return answer(404, { error: "subscription not found" });
      return answer(200, { data: { subscription: this.subscriptionBody(found[1]), request_id: "" } });
    }
    if ((found = called("POST", /^\/client\/subscriptions\/v1\/([^/]+)\/cancel$/))) {
      const s = mine(this.subscriptions, found[1]);
      if (!s) return answer(404, { error: "subscription not found" });
      if (!["TRIALING", "INCOMPLETE", "ACTIVE"].includes(s.status)) return answer(406, { error: `cannot cancel subscription having status '${s.status}'` });
      s.status = "CANCELED";
      this.voidCharges(found[1]);
      return answer(200, { data: { request_id: "" } });
    }
    if ((found = called("PUT", /^\/client\/subscriptions\/v1\/([^/]+)$/))) {
      const s = mine(this.subscriptions, found[1]);
      if (!s) return answer(404, { error: "subscription not found" });
      const behaviour = (body?.pause_collection as { payment_collection_behavior?: string } | undefined)?.payment_collection_behavior;
      if (s.status === "PAUSED") return answer(409, { error: "subscription is already paused" });
      if (behaviour !== "MARK_VOID" || FINISHED.includes(s.status)) return answer(406, { error: "cannot update subscription" });
      s.status = "PAUSED";
      s.voided = true;
      this.voidCharges(found[1]);
      return answer(200, { data: { request_id: "" } });
    }
    if (called("GET", /^\/client\/transactions\/v1\/search$/)) {
      const wanted = url.searchParams.get("subscription_ids");
      const all = [...this.charges]
        .filter(([, c]) => this.subscriptions.get(c.sub)?.owner === owner && (!wanted || c.sub === wanted))
        .map(([ref]) => this.chargeBody(ref))
        .reverse(); // newest first
      return answer(200, { data: { transactions: pageOf(all, url), count: all.length, direction: "", sort_by: "" } });
    }
    if ((found = called("GET", /^\/client\/transactions\/v1\/([^/]+)$/))) {
      const c = this.charges.get(found[1]);
      if (!c || this.subscriptions.get(c.sub)?.owner !== owner) return answer(404, { error: "transaction not found" });
      const failures = c.failures.map((at) => ({
        token: `failure_${randomUUID()}`, transaction_id: found![1], error: `error performing action 'AUTHORIZATION': ${NO_FUNDS}`, failure_code: "NONE_TRANSACTION_FAILURE_CODE",
        created_at: at.toISOString(), updated_at: at.toISOString(),
      }));
      return answer(200, { data: { transaction: { ...this.chargeBody(found[1]), failures, subscription: this.subscriptionBody(c.sub) } } });
    }
    throw new Error(`The Safepay stand-in doesn't know ${method} ${path}`);
  }

  private createPlan(body: Record<string, unknown>, owner: string): Response {
    const unknown = Object.keys(body).find((key) => !PLAN_FIELDS.includes(key));
    if (unknown) return answer(500, { error: `proto: (line 1:223): unknown field "${unknown}"` });
    if (!/^([A-Za-z0-9]+([ _-][A-Za-z0-9]+)*)?$/.test(String(body.name))) return answer(400, { error: "name: must be in a valid format." });
    const id = `plan_${randomUUID()}`;
    this.plans.set(id, {
      owner,
      name: String(body.name), product: String(body.product), amount: String(body.amount), currency: String(body.currency),
      interval: String(body.interval), interval_count: Number(body.interval_count),
      number_of_billing_cycles: this.forceCycles ?? Number(body.number_of_billing_cycles ?? 0),
      trial_period_days: Number(body.trial_period_days ?? 0), archived: false,
    });
    return answer(200, { data: { request_id: "", plan_id: id } });
  }

  private tracker(status: number, ref: string): Response {
    const p = this.get(this.payments, ref);
    const money = { currency: p.currency, amount: p.amount };
    return answer(status, {
      data: {
        tracker: { token: ref, client: p.client, environment: "sandbox", state: p.state, purchase_totals: { quote_amount: money, base_amount: money }, metadata: {} },
      },
      status: { errors: [], message: "success" },
    });
  }

  private subscriptionBody(id: string) {
    const s = this.get(this.subscriptions, id);
    const plan = this.get(this.plans, s.planId);
    return {
      token: id, plan_id: s.planId, status: s.status, merchant_api_key: s.owner, price_amount: plan.amount, price_currency: plan.currency,
      created_at: s.createdAt.toISOString(), trial_end_date: s.trialEnd?.toISOString() ?? null, current_period_end_date: s.periodEnd?.toISOString() ?? null,
      number_of_billing_cycles: plan.number_of_billing_cycles, current_billing_cycle: s.paidCycles,
    };
  }

  /** What happens to its open charges once a subscription is cancelled. */
  voidCharges(sub: string): void {
    for (const ref of this.planned(sub, "READY", "RETRY")) this.get(this.charges, ref).status = "VOID";
  }

  /** As it is in a list, which never says why a charge failed. */
  private chargeBody(ref: string) {
    const c = this.get(this.charges, ref);
    const s = this.get(this.subscriptions, c.sub);
    const plan = this.get(this.plans, s.planId);
    return {
      token: ref, charge_at: c.at.toISOString(), charged: c.status === "COMPLETE" ? c.at.toISOString() : null, status: c.status,
      amount: plan.amount, currency: plan.currency, subscription_id: c.sub, failures: [], merchant_api_key: s.owner, transaction_type: c.type,
    };
  }

  private get<T>(all: Map<string, T>, id: string): T {
    const found = all.get(id);
    if (!found) throw new Error(`The Safepay stand-in has no ${id}`);
    return found;
  }
}

/**
 * The stand-in as a small web server, for the browser test: Safepay's calls, and the two pages a
 * student is sent to, with a button for each thing they could do there.
 */
export function serveFakeSafepay(fake: FakeSafepay, port: number): Promise<void> {
  const server = createServer((req, res) => {
    serve(fake, req, res).catch((e: unknown) => res.writeHead(500).end(String(e)));
  });
  return new Promise((resolve, reject) => server.on("error", reject).listen(port, "127.0.0.1", resolve));
}

async function serve(fake: FakeSafepay, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url!, "https://sandbox.api.getsafepay.com");
  const given = (name: string) => url.searchParams.get(name)!;
  const button = ({ "/embedded/": "Pay", "/checkout/auth/login": "Approve" } as Record<string, string>)[url.pathname];
  if (button && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html>
      <title>Safepay stand-in</title>
      <h1>Safepay stand-in</h1>
      <p>For automated tests only.</p>
      <form method="post"><button>${button}</button></form>
      <form action="${given("cancel_url")}"><button>Cancel</button></form>`);
  } else if (button) {
    const back = new URL(given("redirect_url"));
    if (button === "Pay") {
      fake.pay(given("tracker"));
      back.searchParams.set("tracker", given("tracker"));
    } else {
      fake.approve(given("plan_id"));
    }
    res.writeHead(303, { location: back.href }).end();
  } else {
    let body = "";
    for await (const chunk of req) body += chunk;
    const answered = await fake.fetch(url, { method: req.method, headers: req.headers as Record<string, string>, body: body || null });
    res.writeHead(answered.status, { "content-type": "application/json" }).end(await answered.text());
  }
}

/** Pages count from 1; no page means the first. */
function pageOf<T>(all: T[], url: URL): T[] {
  const limit = Number(url.searchParams.get("limit") ?? 10);
  const page = Number(url.searchParams.get("page") ?? 1);
  return all.slice((page - 1) * limit, page * limit);
}
