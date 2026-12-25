import { z } from "zod";
import { chargeFailed, phaseOf } from "@/domain/autopay";
import { safepayHosts, testIntervalMinutes, type SafepayEnv } from "./config";

/**
 * The only code that talks to Safepay. Safepay's API is the one source of truth about money: what
 * a student's browser or a notification says is never enough.
 */

export type SafepayPayment = { ref: string; publicKey: string; state: string; amountMinor: number; currency: string };
export type SafepaySubscription = { id: string; planId: string; status: string; createdAt: Date; nextChargeAt: Date | null };
export type SafepayCharge = { ref: string; status: string; amountMinor: number; currency: string; at: Date; failure: string | null };
/** `open`: students can still approve it. */
export type SafepayPlan = { amountMinor: number; currency: string; cycles: number; open: boolean };
export type SafepayApi = ReturnType<typeof safepayApi>;

const ANSWER_WITHIN_MS = 8_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/** Says which call failed and how, never what was sent: the keys must not reach a log or a page. */
export class SafepayError extends Error {
  constructor(
    method: string,
    path: string,
    /** Null when Safepay didn't answer. */
    public readonly status: number | null,
    problem = status === null ? "no answer" : `answered ${status}`,
  ) {
    super(`Safepay ${method} ${path}: ${problem}`);
    this.name = "SafepayError";
  }
  get keysRejected(): boolean {
    return this.status === 401 || this.status === 403;
  }
  /** Safepay understood us and said no. Asking the same again won't help. */
  get refused(): boolean {
    return this.status !== null && this.status >= 400 && this.status < 500 && !this.keysRejected;
  }
}

/** Safepay sends amounts and counts as numbers in some answers and as text in others. */
const whole = z.union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)]);
const moment = z.string().transform((text, ctx) => {
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) ctx.addIssue({ code: "custom", message: "not a date" });
  return date;
});
const maybeMoment = moment.nullish();

/** Its two ways of saying why it refused. */
const refusal = z.object({ error: z.string().nullish().catch(null), status: z.object({ errors: z.array(z.string()) }).nullish().catch(null) });

const paymentAnswer = z.object({
  data: z.object({
    tracker: z.object({
      token: z.string(),
      client: z.string(),
      state: z.string(),
      purchase_totals: z.object({ quote_amount: z.object({ amount: whole, currency: z.string() }) }),
    }),
  }),
});
const planAnswer = z.object({
  data: z.object({
    plan: z.object({
      amount: whole, currency: z.string(), number_of_billing_cycles: whole, active: z.boolean().nullish(), archived: z.boolean().nullish(),
    }),
  }),
});
const subscription = z
  .object({ token: z.string(), plan_id: z.string(), status: z.string(), created_at: moment, trial_end_date: maybeMoment, current_period_end_date: maybeMoment })
  .transform((s): SafepaySubscription => ({
    id: s.token,
    planId: s.plan_id,
    status: s.status,
    createdAt: s.created_at,
    nextChargeAt: (s.status === "TRAILING" || s.status === "TRIALING" ? s.trial_end_date : s.current_period_end_date) ?? null,
  }));
const charge = z
  .object({
    token: z.string(), status: z.string(), amount: whole, currency: z.string(), charged: maybeMoment, charge_at: moment, transaction_type: z.string().nullish(),
  })
  .transform((c): Omit<SafepayCharge, "failure"> & { refund: boolean } => ({
    ref: c.token, status: c.status, amountMinor: c.amount, currency: c.currency, at: c.charged ?? c.charge_at,
    refund: (c.transaction_type ?? "PAYMENT") !== "PAYMENT",
  }));
const failuresAnswer = z.object({
  data: z.object({ transaction: z.object({ failures: z.array(z.object({ error: z.string().nullish(), created_at: maybeMoment })).nullish() }) }),
});

/** Safepay accepts only plain letters, digits and single spaces in a plan's name, and shows it to the student. */
const planName = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();

function read<T>(answer: z.ZodType<T>, value: unknown, method: string, path: string): T {
  const parsed = answer.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new SafepayError(method, path, 200, `answer without ${parsed.error.issues.map((i) => i.path.join(".") || "JSON").join(", ")}`);
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function safepayApi(keys: { publicKey: string; secretKey: string }, env: SafepayEnv) {
  const hosts = safepayHosts(env);

  /** Safepay's own words, for our log or a page. Never with a key in them, should Safepay repeat one. */
  const quoted = (words: string) => words.replaceAll(keys.secretKey, "…").replaceAll(keys.publicKey, "…").trim();

  /** Why Safepay refused. */
  function reasonIn(text: string): string {
    const said = refusal.safeParse(parsed(text)).data;
    const reason = quoted(said?.error ?? said?.status?.errors.join("; ") ?? "");
    return reason && ` (${reason.slice(0, 200)})`;
  }

  async function call<T>(answer: z.ZodType<T>, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    const shown = path.split("?")[0];
    let status: number | null = null;
    let text: string;
    try {
      const res = await fetch(hosts.api + path, {
        method,
        headers: { "content-type": "application/json", "X-SFPY-MERCHANT-SECRET": keys.secretKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
      });
      text = await res.text();
      status = res.status;
    } catch {
      throw new SafepayError(method, shown, null);
    }
    if (status < 200 || status > 299) throw new SafepayError(method, shown, status, `answered ${status}${reasonIn(text)}`);
    // Not JSON: null fails the check, unless this call needs nothing from the answer.
    return read(answer, parsed(text), method, shown);
  }

  /**
   * The results of a search that belong to one plan or subscription. Safepay documents neither how
   * pages are numbered nor every filter, so this asks for pages until it has seen as many different
   * results as Safepay counts, and picks out the ones we want itself. Giving up before that is an
   * error: "nothing found" would mean that the student hasn't paid.
   */
  async function searchFor<T>(kind: "subscriptions" | "transactions", field: "plan_id" | "subscription_id", id: string, item: z.ZodType<T>): Promise<T[]> {
    const path = `/client/${kind}/v1/search`;
    const answer = z.object({ data: z.object({ results: z.array(z.object({ token: z.string() }).loose()), count: whole }) });
    const page = z.object({ data: z.record(z.string(), z.unknown()) }).transform(({ data }) => ({ data: { results: data[kind] ?? [], count: data.count } })).pipe(answer);
    const seen = new Map<string, Record<string, unknown>>();
    for (let n = 0; n <= MAX_PAGES; n++) {
      const { data } = await call(page, "GET", `${path}?${field}s=${encodeURIComponent(id)}&limit=${PAGE_SIZE}${n ? `&page=${n}` : ""}`);
      for (const one of data.results) seen.set(one.token, one);
      if (data.results.length === 0 || seen.size >= data.count) {
        return read(z.array(item), [...seen.values()].filter((one) => one[field] === id), "GET", path);
      }
    }
    throw new SafepayError("GET", path, 200, `more than ${MAX_PAGES * PAGE_SIZE} results`);
  }

  const planPath = (id: string) => `/client/plans/v1/${encodeURIComponent(id)}/`;
  const subscriptionPath = (id: string) => `/client/subscriptions/v1/${encodeURIComponent(id)}`;
  const anything = z.unknown();
  const toPayment = ({ data: { tracker: t } }: z.infer<typeof paymentAnswer>): SafepayPayment => ({
    ref: t.token, publicKey: t.client, state: t.state, amountMinor: t.purchase_totals.quote_amount.amount, currency: t.purchase_totals.quote_amount.currency,
  });

  async function getPlan(planId: string): Promise<SafepayPlan> {
    const { plan } = (await call(planAnswer, "GET", planPath(planId))).data;
    return {
      amountMinor: plan.amount, currency: plan.currency, cycles: plan.number_of_billing_cycles, open: plan.active !== false && plan.archived !== true,
    };
  }

  async function archivePlan(planId: string): Promise<void> {
    try {
      await call(anything, "DELETE", planPath(planId));
    } catch (e) {
      if (!(e instanceof SafepayError) || e.status !== 404) throw e; // already gone
    }
  }

  async function getSubscription(id: string): Promise<SafepaySubscription> {
    return (await call(z.object({ data: z.object({ subscription }) }), "GET", subscriptionPath(id))).data.subscription;
  }

  /**
   * What Safepay told the card's holder when a charge last failed. Its list of charges leaves that
   * out, so this asks for the one. Not knowing why mustn't hide that it failed, so then it is null.
   */
  async function whyItFailed(ref: string): Promise<string | null> {
    try {
      const { failures } = (await call(failuresAnswer, "GET", `/client/transactions/v1/${encodeURIComponent(ref)}`)).data.transaction;
      const [latest] = (failures ?? []).toSorted((a, b) => (b.created_at?.getTime() ?? 0) - (a.created_at?.getTime() ?? 0));
      // "error performing action 'AUTHORIZATION': Your account does not have…"
      return quoted(latest?.error ?? "").replace(/^error performing action '[^']*':\s*/i, "").slice(0, 300) || null;
    } catch (e) {
      console.error(`Why ${ref} failed could not be read`, e);
      return null;
    }
  }

  return {
    /** Lets a student into Safepay's pages. It lasts 15 minutes, and so do the pages. A new one doesn't end the ones before it. */
    async token(): Promise<string> {
      return (await call(z.object({ data: z.string().min(1) }), "POST", "/client/passport/v1/token", {})).data;
    },

    async createPayment(input: { amountMinor: number; orderId: string }): Promise<SafepayPayment> {
      return toPayment(await call(paymentAnswer, "POST", "/order/payments/v3/", {
        merchant_api_key: keys.publicKey, intent: "CYBERSOURCE", mode: "payment", currency: "PKR", amount: input.amountMinor,
        metadata: { source: "hosted", order_id: input.orderId }, include_fees: false,
      }));
    },

    async getPayment(ref: string): Promise<SafepayPayment> {
      return toPayment(await call(paymentAnswer, "GET", `/order/payments/v3/${encodeURIComponent(ref)}/status`));
    },

    /** One student's automatic payments: this amount, this many times, a month apart, then never again. */
    async createPlan(input: { name: string; product: string; amountMinor: number; cycles: number; trialDays: number }): Promise<string> {
      const minutes = testIntervalMinutes();
      const { data } = await call(z.object({ data: z.object({ plan_id: z.string().min(1) }) }), "POST", "/client/plans/v1/", {
        name: planName(input.name), product: input.product, amount: String(input.amountMinor), currency: "PKR", type: "RECURRING",
        interval: minutes ? "MINUTE_TEST_INTERVAL" : "MONTH", interval_count: minutes ?? 1,
        number_of_billing_cycles: input.cycles, trial_period_days: minutes ? 0 : input.trialDays, active: true,
      });
      // To Safepay, 0 cycles means "charge forever". Never use a plan that isn't exactly what we asked for.
      const plan = await getPlan(data.plan_id);
      if (plan.amountMinor !== input.amountMinor || plan.currency !== "PKR" || plan.cycles !== input.cycles) {
        await archivePlan(data.plan_id);
        throw new SafepayError("POST", "/client/plans/v1/", 200, "made a different plan from the one we asked for");
      }
      return data.plan_id;
    },

    getPlan,

    /** Stops new approvals of a plan. Subscriptions it already has go on. */
    archivePlan,

    async subscriptionsOf(planId: string): Promise<SafepaySubscription[]> {
      return searchFor("subscriptions", "plan_id", planId, subscription);
    },

    getSubscription,

    /**
     * No more charges. Safepay won't cancel a subscription whose charge has failed, or a paused one,
     * so those are paused with their charges voided. A pause somebody made in Safepay's dashboard may
     * be holding charges back for later, so it gets the same.
     */
    async stopSubscription(id: string): Promise<SafepaySubscription> {
      try {
        await call(anything, "POST", `${subscriptionPath(id)}/cancel`, {});
      } catch (e) {
        if (!(e instanceof SafepayError) || e.status !== 406) throw e;
        const current = await getSubscription(id);
        const phase = phaseOf(current.status);
        if (phase === "over") return current;
        try {
          await call(anything, "PUT", subscriptionPath(id), { pause_collection: { payment_collection_behavior: "MARK_VOID" } });
        } catch (e) {
          if (phase === "paused" && e instanceof SafepayError && e.refused) return current; // it won't change the pause it has
          throw e;
        }
      }
      return getSubscription(id);
    },

    /** Every automatic charge of a subscription, oldest first. Safepay lists refunds beside them, and those aren't charges, nor is an entry for nothing. */
    async chargesOf(subscriptionId: string): Promise<SafepayCharge[]> {
      const found = await searchFor("transactions", "subscription_id", subscriptionId, charge);
      const charges = found.filter((c) => !c.refund && c.amountMinor > 0).sort((a, b) => a.at.getTime() - b.at.getTime());
      return Promise.all(charges.map(async ({ refund: _, ...c }) => ({ ...c, failure: chargeFailed(c) ? await whyItFailed(c.ref) : null })));
    },

    /** Safepay's page for one payment. */
    paymentUrl(input: { ref: string; token: string; returnUrl: string; cancelUrl: string }): string {
      return `${hosts.checkout}/embedded/?${new URLSearchParams({
        environment: env, tbt: input.token, tracker: input.ref, source: "hosted", redirect_url: input.returnUrl, cancel_url: input.cancelUrl,
      })}`;
    },

    /** Safepay's page for approving automatic payments. */
    approvalUrl(input: { planId: string; reference: string; token: string; returnUrl: string; cancelUrl: string }): string {
      return `${hosts.checkout}/checkout/auth/login?${new URLSearchParams({
        plan_id: input.planId, auth_token: input.token, env, redirect_url: input.returnUrl, cancel_url: input.cancelUrl, reference: input.reference,
      })}`;
    },
  };
}
