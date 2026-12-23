# Safepay Payments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Students of a Pakistani academy pay on Safepay's own pages when they enroll, later instalments are charged automatically, the app records every payment by asking Safepay, and the pretend demo payment is gone.

**Architecture:** One small client is the only code that talks to Safepay. Checkout code opens a payment, or a plan for automatic payments, and sends the student to Safepay's page. One function, `checkPayments`, reads the truth back from Safepay's API and records it; the return page, the dashboard, Safepay's notifications and the regular n8n check all call that same function. The rules (what automatic payments cover, what the student does next, what a Safepay status means) are pure functions in `src/domain/autopay.ts`.

**Tech Stack:** Next.js 16.5 App Router, Drizzle ORM + Postgres (PGlite in tests), zod 4, Luxon, Vitest, Playwright. No new packages.

**Spec:** `docs/spec-safepay.md` (with `docs/spec.md` and `docs/spec-student-accounts.md` for context).

**Where:** `E:\ICLTechnologies\icl-enroll`, new branch `safepay` cut from `core-app`. Its first commit is the spec and this plan.

## Global Constraints

- Next.js 16.5: read the matching guide in `node_modules/next/dist/docs/` before writing route code. `params` and `searchParams` are Promises; `redirect()` accepts an outside address and must be called outside `try`.
- Safepay is only for academies with country `PK` and currency `PKR`. Money stays in whole paisa.
- A payment counts only when Safepay's API confirms it. Coming back to our page, or what a notification says, never counts by itself.
- Every call uses the keys of the academy that owns the enrollment.
- Never hold a database transaction open during a call to Safepay (the demo has one database connection). Ask first, then record in one short transaction that locks the enrollment row with `.for("update")`.
- Safepay keys never appear in a log, a page or an error. A Safepay error carries method, path and status only.
- Nothing in `src/` pretends a payment happened. The stand-in for Safepay lives in `tests/helpers/`, and only automated tests use it.
- Automated tests never reach the network.
- Migrations come from `npx drizzle-kit generate` after editing `src/db/schema.ts`; convert the generated files to LF.
- Every commit ends with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

| New setting | Meaning |
|---|---|
| `SAFEPAY_ENV` | `sandbox` or `production`. Unset means `sandbox` in development and **off** when `NODE_ENV=production`, so test cards can never enroll anyone on the live site |
| `SECRETS_KEY` | 32 random bytes in base64; encrypts the academies' Safepay keys |
| `SAFEPAY_TEST_INTERVAL_MINUTES` | Sandbox only: charge every N minutes instead of monthly |
| `SAFEPAY_URL` | Automated tests only: send Safepay calls to the stand-in. Ignored when `NODE_ENV=production` or `SAFEPAY_ENV=production` |

## Decided here, beyond the design

The product owner can overturn any of these.

- Disconnecting Safepay, moving to another Safepay account, or switching an academy off is refused while automatic payments run there, or within an hour of a student opening Safepay's page. (Task 10)
- When instalment 1 differs from the rest, the student presses one button between paying it and approving the rest, on a page that says what they are about to approve. (Task 7)
- Receipts go out only for payments made through Safepay, not for ones marked by hand. (Task 7)
- If the price or plan changed while the enroll page was open, the student sees the new amounts and agrees again. (Task 5)
- The owner is also told when Safepay stops accepting the academy's keys, and when Safepay hasn't confirmed a stop after 24 hours. (Task 8)

## Review Focus

1. **Paying twice by accident** (two tabs, a double press, a forgotten old tab): one payment counts, a second subscription is stopped at Safepay, and the owner is told what to refund. (Tasks 6, 7, 8)
2. **A slow bank:** the student is back before the charge settles. They see "Confirming your payment…", not a failure or a second Pay button, and are enrolled as soon as it clears. (Task 7)
3. **Safepay down or slow:** dashboards, owner pages and reminders still work, and nothing is marked paid or stopped by guesswork. (Tasks 7, 9, 10)
4. **The course fills up or closes between enrolling and paying:** the student is told before paying; a payment that already went through still enrolls them. (Tasks 6, 7)
5. **Switching things off mid-course** (the academy, its Safepay connection, its keys) while automatic payments run: refused, with the reason. (Task 10)

---

### Task 1: Rounding on the first instalment, and rupees that read "Rs"

**Files:**
- Modify: `src/domain/instalments.ts`, `src/domain/format.ts`
- Test: `tests/domain/instalments.test.ts`, `tests/domain/format.test.ts`

**Interfaces:**
- Produces:
  - `generateInstalments` keeps its signature. Instalments 2 onwards are always equal; the remainder goes on instalment 1, added to the deposit when there is one. A plan whose monthly amount would be 0 throws `InvalidPlanError("Each payment must be more than zero")`.
  - `formatMoney(minor, "PKR")` reads `Rs 10,000.00` (use `currencyDisplay: "narrowSymbol"`; `Intl` puts a no-break space after `Rs`). GBP and AED read as before.
  - `describeAutopay(plan: { amountMinor: number }[], currency: string): string | null` in `format.ts`: the sentence a student agrees to; null for a single instalment.

- [ ] **Step 1: Write the failing tests**
  - Equal, total 10000 in 3 → `[3334, 3333, 3333]` (replaces "puts the remainder on the last instalment").
  - Deposit 5000, 3 monthly, total 30000 → `[5001, 8333, 8333, 8333]`.
  - Equal, total 2 in 3 → throws `InvalidPlanError`.
  - `formatMoney(1000000, "PKR")` → `"Rs\u00a010,000.00"`.
  - `describeAutopay` for 3 × 1000000 PKR → `"Rs 10,000.00 now, then Rs 10,000.00 charged automatically on the same date each month, 2 times, through Safepay."`; for 2 instalments → `"Rs 10,000.00 now, then Rs 10,000.00 charged automatically one month later, through Safepay."`; for 1 → `null` (compare after replacing `\u00a0` with a space).
  - `describePlan` for 5001, 8333, 8333, 8333 GBP → `"£50.01 today, then £83.33 a month for 3 months"` (replaces the "differ by a penny" test).
- [ ] **Step 2: Run** `npx vitest run tests/domain` — Expected: FAIL on the new cases.
- [ ] **Step 3: Implement.** Later amounts now never differ, so delete `describePlan`'s "differ" branch and `listOf`'s `joiner` parameter.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: put the rounding difference on the first instalment`

### Task 2: Talking to Safepay

**Files:**
- Create: `src/services/safepay/config.ts`, `src/services/safepay/client.ts`, `scripts/safepay-probe.ts`, `tests/helpers/fake-safepay.ts`, `tests/setup.ts`, `tests/services/safepay/client.test.ts`
- Modify: `vitest.config.mts` (`setupFiles`), `src/lib/actions.ts` (`messageFor`)

**Interfaces:**
- Produces, in `config.ts`: `type SafepayEnv = "sandbox" | "production"`; `safepayEnv(): SafepayEnv | null` (null means off); `safepayHosts(env): { api: string; checkout: string }`; `testIntervalMinutes(): number | null`.
- Produces, in `client.ts`:

```ts
export type SafepayPayment = { ref: string; publicKey: string; state: string; amountMinor: number; currency: string };
export type SafepaySubscription = { id: string; planId: string; status: string; createdAt: Date; nextChargeAt: Date | null };
export type SafepayCharge = { ref: string; status: string; amountMinor: number; currency: string; at: Date; failure: string | null };
export class SafepayError extends Error { status: number | null; get keysRejected(): boolean } // status null: no answer; keysRejected: 401 or 403
export type SafepayApi = ReturnType<typeof safepayApi>;
export function safepayApi(keys: { publicKey: string; secretKey: string }, env: SafepayEnv): {
  token(): Promise<string>;
  createPayment(input: { amountMinor: number; orderId: string }): Promise<SafepayPayment>;
  getPayment(ref: string): Promise<SafepayPayment>;
  createPlan(input: { name: string; product: string; amountMinor: number; cycles: number; trialDays: number }): Promise<string>;
  archivePlan(planId: string): Promise<void>;
  subscriptionsOf(planId: string): Promise<SafepaySubscription[]>;
  getSubscription(id: string): Promise<SafepaySubscription>;
  stopSubscription(id: string): Promise<SafepaySubscription>;
  chargesOf(subscriptionId: string): Promise<SafepayCharge[]>;
  paymentUrl(input: { ref: string; token: string; returnUrl: string; cancelUrl: string }): string;
  approvalUrl(input: { planId: string; reference: string; token: string; returnUrl: string; cancelUrl: string }): string;
};
```

- Hosts: sandbox `https://sandbox.api.getsafepay.com` for both; live API `https://api.getsafepay.com`, live checkout `https://getsafepay.com`.
- The exact calls. Every one sends the header `X-SFPY-MERCHANT-SECRET: <secret key>`, JSON, with an 8-second limit. Amounts and counts come back as a string or a number. An answer without the fields we need is a `SafepayError`.

| Method | Request | Read from the answer |
|---|---|---|
| `token` | `POST /client/passport/v1/token` `{}` | `data` (string) |
| `createPayment` | `POST /order/payments/v3/` `{ merchant_api_key, intent: "CYBERSOURCE", mode: "payment", currency: "PKR", amount, metadata: { source: "hosted", order_id }, include_fees: false }` | `data.tracker`: `token`, `client`, `state`, `purchase_totals.quote_amount.{amount, currency}` |
| `getPayment` | `GET /order/payments/v3/{ref}/status` | the same `data.tracker` |
| `createPlan` | `POST /client/plans/v1/` `{ name, product, amount: "<paisa>", currency: "PKR", type: "RECURRING", interval, interval_count, number_of_billing_cycles, billing_cycles, trial_period_days, active: true }`, then `GET /client/plans/v1/{id}/` | id from `data.plan_id` or `data.token`; then `data.plan` (cycles in `number_of_billing_cycles` or `billing_cycles`) |
| `archivePlan` | `DELETE /client/plans/v1/{id}/` | 404 also counts as done |
| `subscriptionsOf` | `GET /client/subscriptions/v1/search?plan_ids={id}&limit=100` | `data.subscriptions[]`, `data.count`; keep only this `plan_id` |
| `getSubscription` | `GET /client/subscriptions/v1/{id}` | `data.subscription`: `token`, `plan_id`, `status`, `created_at`; `nextChargeAt` is `trial_end_date` in a trial, otherwise `current_period_end_date` |
| `stopSubscription` | `POST /client/subscriptions/v1/{id}/cancel` `{}`; if refused with 406, `PUT /client/subscriptions/v1/{id}` `{ pause_collection: { payment_collection_behavior: "MARK_VOID" } }`; then read it again | the re-read subscription |
| `chargesOf` | `GET /client/transactions/v1/search?subscription_ids={id}&limit=100` | `data.transactions[]`: `token`, `status`, `amount`, `currency`, `charged` or `charge_at`, `failures[]`; keep only this `subscription_id`; oldest first |

- `createPlan` reads the plan back and, unless the amount, currency and number of cycles are exactly what we asked for, archives it and throws: to Safepay, 0 cycles means "charge forever". Interval is `MONTH` × 1, or in the sandbox with a test interval `MINUTE_TEST_INTERVAL` × that number and no trial.
- `failure` is the reason for the latest failed try. Safepay doesn't document what `failures[]` holds, so take the first text among `message`, `error_message`, `reason` and `code` of its last entry, otherwise null.
- Safepay documents neither the `plan_ids` filter nor how pages are numbered: ask without `page`, then `page=1`, `2`, … until `count` different results are seen, a page is empty, or 20 pages.
- `paymentUrl`: `{checkout}/embedded/?environment=sandbox|production&tbt=<token>&tracker=<ref>&source=hosted&redirect_url=…&cancel_url=…`. `approvalUrl`: `{checkout}/checkout/auth/login?plan_id=…&auth_token=<token>&env=sandbox|production&redirect_url=…&cancel_url=…&reference=…`.
- `messageFor(SafepayError)`: keys rejected → "Card payments aren't working for this academy right now. Please tell them."; anything else → "Safepay isn't answering right now. Try again in a few minutes."
- Produces, in `tests/helpers/fake-safepay.ts`, a stand-in that answers those calls the way Safepay's reference does (401 without a known secret; another account's record is 404; cancel is 406 outside `TRAILING`, `INCOMPLETE`, `ACTIVE`; an archived plan takes no new approval; the subscription search ignores `plan_ids`) and throws on any other address:

```ts
type ChargeStatus = "READY" | "QUEUED" | "COMPLETE" | "RETRY" | "FAILED";
export class FakeSafepay {
  constructor(now?: () => Date);
  account(name: string): { publicKey: string; secretKey: string }; // adds an academy's Safepay account
  fetch: typeof fetch;
  fault: "none" | "unreachable" | number;                  // every call fails this way
  requests: { method: string; path: string; body: unknown }[];
  plans: Map<string, { amount: string; interval: string; interval_count: number; number_of_billing_cycles: number; trial_period_days: number; archived: boolean }>;
  forceCycles: number | null;                              // answers a new plan with this many cycles instead
  pay(ref: string): void;                                  // the student pays on the payment page
  approve(planId: string, firstCharge?: ChargeStatus | null): string; // the student approves; returns sub_…; null: in trial
  charge(sub: string, status?: ChargeStatus, at?: Date): string;      // an automatic charge; returns txn_…
  setCharge(txn: string, status: ChargeStatus): void;
  setSubscription(sub: string, patch: { status?: string; nextChargeAt?: Date }): void;
  subscription(sub: string): { status: string; voided: boolean };
}
```

- [ ] **Step 1: Write the failing tests** in `client.test.ts`, with `vi.stubGlobal("fetch", fake.fetch)`:
  - `createPayment` sends exactly the body in the table and returns `{ state: "TRACKER_STARTED", amountMinor: 10000, currency: "PKR" }`; after `fake.pay(ref)`, `getPayment` → `TRACKER_ENDED`.
  - `createPlan` sends both cycle fields as 3; with `fake.forceCycles = 0` it throws and the plan is archived.
  - `stopSubscription` on `ACTIVE` → `CANCELED`; on `UNPAID` → `PAUSED` and `voided` true.
  - `subscriptionsOf` returns only that plan's subscriptions, found on a third page of 250 others.
  - A wrong secret → `SafepayError` with `keysRejected` true; `fault = "unreachable"` → `status` null; neither error's text contains the secret.
  - `safepayEnv()`: unset → `"sandbox"`; unset with `NODE_ENV=production` → `null`. `testIntervalMinutes()` and `SAFEPAY_URL` are ignored with `SAFEPAY_ENV=production`.
  - Without a stub, `fetch("https://example.com")` throws `Tests may not use the network` (`tests/setup.ts` stubs it before each test).
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the client, the stand-in and the test setup.
- [ ] **Step 4: Write `scripts/safepay-probe.ts`** `<pay|equal|delayed|failing|end-trial>`: reads `SAFEPAY_SANDBOX_PUBLIC_KEY` and `SAFEPAY_SANDBOX_SECRET_KEY` from `.env.local` (`process.loadEnvFile`), refuses to run without them, opens a payment or plan through the client, prints the address to open, then prints Safepay's own answers (status, dates, charges and their `failures`) whenever they change. `pay`: Rs 100. `equal`: 3 × Rs 100 every 3 minutes. `delayed`: 2 × Rs 100 monthly after a 31-day trial. `failing`: 2 × Rs 4,051, the amount Safepay's sandbox declines, after a 1-day trial. `end-trial <sub_…>`: `PUT /client/subscriptions/v1/{id}` `{ trial_end: "now" }`, so the first automatic charge comes at once. Task 13 uses it.
- [ ] **Step 5: Run** `npm test` and `npm run typecheck` — Expected: all pass.
- [ ] **Step 6: Commit** `feat: add a Safepay client and a stand-in for tests`

### Task 3: The rules for automatic payments

**Files:**
- Create: `src/domain/autopay.ts`, `tests/domain/autopay.test.ts`

**Interfaces:**
- Produces, all pure (Task 4's tables use these types):

```ts
export type AutopayStatus = "awaiting_approval" | "active" | "failing" | "stopping" | "ended";
export type AutopayEnd = "completed" | "stopped" | "failed" | "abandoned";
export type PlanLine = { number: number; amountMinor: number; dueDate: string; status: "due" | "paid" | "waived" };
export type AutopayRange = { firstNumber: number; count: number; status: AutopayStatus; endReason: AutopayEnd | null };
export type PaymentStep =
  | { kind: "pay"; number: number; amountMinor: number }
  | { kind: "approve"; firstNumber: number; count: number; amountMinor: number; firstDueDate: string };
export type Phase = "starting" | "running" | "failing" | "failed" | "paused" | "over";
export function coveredNumbers(plan: PlanLine[], autopays: AutopayRange[]): number[];
export function nextPaymentStep(plan: PlanLine[], agreed: boolean, autopays: AutopayRange[]): PaymentStep | null;
export function phaseOf(safepayStatus: string): Phase;
export function trialDaysUntil(firstDueDate: string, today: string): number;
export function minutesBetweenChecks(a: { status: AutopayStatus; nextChargeOn: string | null; openedAt: Date; endedAt: Date | null }, now: Date, today: string): number | null;
export function autopayLabel(a: { status: AutopayStatus; endReason: AutopayEnd | null; safepayStatus: string | null }): { text: string; tone: "ok" | "warn" | "bad" | "" } | null;
```

- **Covered:** due instalments inside the range of an `active`, `failing` or `stopping` autopay.
- **What the student does next**, first match wins: something is covered → nothing; nothing is due → nothing; instalment 1 is due and is the only one, or differs from instalment 2 → pay it; the student agreed, no autopay ended `stopped` or `failed`, and the due instalments are consecutive and equal → approve them all; otherwise → pay the first due one.

- [ ] **Step 1: Write the failing tests** (amounts in paisa, due 2027-01-10, 02-10, 03-10…):
  - `nextPaymentStep`: three equal, agreed → approve 1–3; not agreed → pay 1. Deposit 5001 then 3 × 8333 → pay 1; with 1 paid → approve 2–4, `firstDueDate` 2027-02-10. A single instalment → pay 1. After `stopped` or `failed` → pay the first due; after `abandoned` or while `awaiting_approval` → approve again. Numbers 2 and 4 due with 3 waived → pay 2. All settled → null.
  - `coveredNumbers`: range 1–3 active with 1 paid → `[2, 3]`; `awaiting_approval` or `ended` → `[]`.
  - `phaseOf`: `INCOMPLETE` → starting; `TRAILING`, `TRIALING`, `ACTIVE` → running; `PAST_DUE` → failing; `UNPAID` → failed; `PAUSED` → paused; `CANCELED`, `INCOMPLETE_EXPIRED`, `ENDED` → over; an unknown word → running, so its instalments stay covered and nobody pays them twice.
  - `trialDaysUntil("2027-02-10", "2027-01-10")` → 31; the same day or later → 0.
  - `minutesBetweenChecks`, where 0 means every run: `failing` and `stopping` → 0; `awaiting_approval` opened under 24 h ago → 0, under 7 days → 1440, longer → null; `active` → 0 when the next charge is by tomorrow or unknown, else 1440; `ended` → 0 for 24 h after `openedAt` (its page may still be open in a tab), then 1440 until 7 days after it ended, then null.
  - `autopayLabel`: active → "Automatic payments on" (ok); failing → "Automatic payment failed" (bad), or "Automatic payments paused in Safepay" (warn) when `safepayStatus` is `PAUSED`; stopping → "Stopping automatic payments" (warn); ended stopped → "Automatic payments stopped" (warn), failed → "Automatic payments failed" (bad), completed → "All automatic payments made" (ok); awaiting approval or abandoned → null.
- [ ] **Step 2: Run** `npx vitest run tests/domain/autopay.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement**, then run it again — Expected: PASS.
- [ ] **Step 4: Commit** `feat: rules for automatic payments`

### Task 4: The owner connects Safepay

**Files:**
- Create: `src/services/secrets.ts`, `src/services/safepay/accounts.ts`, `tests/helpers/safepay.ts`, `tests/services/safepay/accounts.test.ts`
- Modify: `src/db/schema.ts` and generated `drizzle/0006_*.sql`, `src/app/app/settings/page.tsx`, `src/app/app/actions.ts`, `tests/helpers/flows.ts`, `tests/db/schema.test.ts`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces, in `schema.ts` (all of this plan's tables, in one migration):
  - `safepayAccounts`: `academyId` (primary key), `environment`, `publicKey` (unique), `secretKey` and `webhookSecret` (encrypted; the second may be null), `connectedAt` (when this Safepay account was connected).
  - `autopays`, one row per approval a student is asked for: `id` (also the `reference` given to Safepay), `academyId`, `enrollmentId`, `planId` (unique), `subscriptionId` (unique, null until approved), `firstNumber`, `count`, `amountMinor`, `trialDays`, `status` (`awaiting_approval | active | failing | stopping | ended`), `endReason` (`completed | stopped | failed | abandoned`, null), `safepayStatus` (null), `lastFailure` (null), `nextChargeOn` (day, null), `openedAt` (when the student was last sent to Safepay), `stopRequestedAt` (null), `endedAt` (null), `createdAt`. Partial unique index `autopays_enrollment_live` on `enrollmentId` where `status <> 'ended'`.
  - `safepayPayments`, every Safepay payment once: `ref` (primary key, `track_…` or `txn_…`), `academyId`, `enrollmentId`, `autopayId` (null for one-off payments), `number` (null when it settled nothing), `amountMinor`, `status` (`open | applied | extra | mismatch | abandoned`), `openedAt`, `paidAt` (null), `createdAt`. Partial unique index `safepay_payments_open` on `(enrollmentId, number)` where `status = 'open'`.
  - New columns: `consents.autopayAgreedAt`, `consents.autopayText`, `enrollments.safepayCheckedAt`, all nullable.
- Produces, in `secrets.ts`: `sealSecret(plain: string, context: string): string` and `openSecret(sealed: string, context: string): string`: AES-256-GCM with a fresh 12-byte nonce, `context` (the academy id) as additional authenticated data, and `SECRETS_KEY`; a missing or wrong-length key throws.
- Produces, in `accounts.ts`:
  - `connectSafepay(db, actor, input: { publicKey: string; secretKey: string; webhookSecret: string | null }, now?): Promise<void>`; `disconnectSafepay(db, actor, now?): Promise<void>`.
  - `safepayConnection(db, actor): Promise<{ state: "off" | "not_connected" | "connected"; env: SafepayEnv | null; publicKeyEnd: string | null; notificationUrl: string }>`; `notificationUrl` is `appUrl("/api/safepay/webhook")`.
  - `isSafepayConnected(db, academyId: string): Promise<boolean>` and `safepayAccountOf(db, academyId: string): Promise<{ publicKey: string; webhookSecret: string | null; api: SafepayApi } | null>`: only when the account's environment is the one this site runs in.
  - Errors (`ValidationError`): `safepay_off` "Safepay isn't switched on for this site yet. Contact ICL."; `safepay_pk_only` "Safepay is for academies in Pakistan that charge in rupees."; `safepay_keys` "Safepay didn't accept the secret key. Copy it again from Developers in your Safepay dashboard."; `safepay_public_key` "Safepay didn't accept the public key. It must come from the same Safepay account."; `safepay_in_use` "This Safepay account is already connected to another academy."; `webhook_secret_required` "Add the shared secret from Developers > Endpoints. The live site needs it."
- Key check, before anything is saved: `token()` proves the secret key; `createPayment` for Rs 100 must be accepted and come back with our public key; `getPayment` must read it. Nobody is ever sent to that payment.
- Produces, in `tests/helpers/safepay.ts`: `safepayAcademy(db, now, opts?: { paymentPlan?: PaymentPlan }): Promise<{ s: Seed; fake: FakeSafepay }>`: `seedAcademy` as `PK`/`PKR`/`Asia/Karachi`, `SECRETS_KEY` and `fetch` stubbed, Safepay connected by `s.owner`. In `flows.ts` the phone becomes `+44 7912 345678`, which every academy country accepts.

- [ ] **Step 1: Write the failing tests**
  - `openSecret(sealSecret("k", "a"), "a")` → `"k"`; with context `"b"`, or one character changed, it throws; without `SECRETS_KEY`, `sealSecret` throws.
  - The owner connects: `safepayConnection` → `connected`, env `sandbox`, and the stored `secretKey` doesn't contain the real one.
  - Wrong secret → `safepay_keys`; another account's public key → `safepay_public_key`; Safepay unreachable → `SafepayError`. Nothing is saved in any of the three.
  - UK academy → `safepay_pk_only`; the same keys in a second Pakistani academy → `safepay_in_use`; teacher and ICL admin → `ForbiddenError`.
  - `NODE_ENV=production` without `SAFEPAY_ENV` → `safepay_off`. With `SAFEPAY_ENV=production` and no webhook secret → `webhook_secret_required`. An account connected in the sandbox gives `isSafepayConnected` false and `safepayAccountOf` null once `SAFEPAY_ENV=production`.
  - Disconnect → `not_connected`.
  - Schema: two live `autopays` for one enrollment are refused; one ended plus one live are fine; two open payments for the same instalment are refused.
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay tests/db` — Expected: FAIL.
- [ ] **Step 3: Implement** the schema, migration and services.
- [ ] **Step 4: Settings page**, "Card payments (Safepay)", for Pakistani academies only: "Connected (test)" or "Connected (live)" with the public key's last 4 characters and **Disconnect**; or a form with Public key, Secret key and Shared secret (`type="password"`, `autoComplete="off"`). In both cases show the notification address to add under Developers > Endpoints in Safepay (version 2.0.0, every payment and subscription event). Actions `connectSafepayAction(fd)` and `disconnectSafepayAction()`.
- [ ] **Step 5: Run** `npm test`, `npm run typecheck` and `npm run build` — Expected: all pass.
- [ ] **Step 6: Commit** `feat: owners connect their Safepay account`

### Task 5: Enrolling with an agreement, and no more demo payment

**Files:**
- Modify: `src/services/enrollment.ts`, `src/services/student-view.ts`, `src/app/me/actions.ts`, `src/app/me/enroll/[courseId]/page.tsx`, `src/app/me/enroll/[courseId]/EnrollForm.tsx`, `scripts/e2e-server.ts`, `.env.example`
- Test: `tests/helpers/flows.ts`, `tests/services/enrollment.test.ts`, `student-view.test.ts`, `students.test.ts`, `academies.test.ts`, `reminders.test.ts`, `tests/scripts/demo-data.test.ts`, `tests/e2e/golden-path.spec.ts`

**Interfaces:**
- Consumes: `describeAutopay`, `isSafepayConnected`.
- Produces:
  - `enrollStudent(db, actor, courseId, details, ctx: { ip: string; autopayText: string | null }, now?): Promise<{ enrollmentId: string; payOnline: boolean; courseName: string; academyName: string }>`. `payOnline` is true when the academy has Safepay connected; then `payment_request` is not queued (Task 11 sends it an hour later if they haven't paid).
  - Paying online with more than one instalment, `autopayText` must equal `describeAutopay(plan, currency)`: null → `autopay_consent` "Tick the box to agree to automatic payments"; different → `price_changed` "The price has just changed. Check the new amounts and agree again." It is stored in `consents.autopayText` with `autopayAgreedAt`.
  - `getCourseForEnrollment` also returns `payOnline: boolean` and `autopayText: string | null`.
  - `demoPaymentsEnabled`, `paymentMode` and `DEMO_PAYMENTS` are deleted everywhere.
- Page, when paying online: a third checkbox `autopay`, "I agree to pay {autopayText}", with the sentence in a hidden field `autopayText`; the note "Next, Safepay takes your card on its own page. You'll sign in to Safepay or create a free account there, and your bank may ask you to confirm."; button **Continue to payment**. A single instalment has no third box, and the note "Next, you'll pay {amount} by card on Safepay's page." Until Task 6, enrolling online returns to `/me` with "Your place is reserved."

- [ ] **Step 1: Write the failing tests**
  - Online with the right sentence: state `confirmed`, `payOnline` true, consent row with the sentence and `autopayAgreedAt = NOW`, and nothing in the outbox.
  - Online with null → `autopay_consent`; after the owner changes the price, the old sentence → `price_changed`; neither leaves an enrollment behind. A single-instalment course needs no sentence.
  - Without Safepay: as today (`payment_request` queued, `paymentUrl` null), `payOnline` false, `autopayAgreedAt` null.
  - Tests that used the demo payment now enroll by hand (`recordInstalmentPayment(db, s.owner, …)`); the demo-payment tests are deleted.
- [ ] **Step 2: Run** `npx vitest run tests/services tests/scripts` — Expected: FAIL.
- [ ] **Step 3: Implement.** In the browser test, Zara presses "Confirm enrollment" and the owner presses "Mark as paid" for instalment 1.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, `npm run build`, and `git grep -i "demo.payments\|demoPayments\|paymentMode"` — Expected: all pass, and the search finds only `docs/` and `README.md` (Task 12 updates the README). With the preview stopped, `npx playwright test` — Expected: 1 passed.
- [ ] **Step 5: Commit** `feat: students agree to automatic payments; remove the demo payment`

### Task 6: Sending the student to Safepay

**Files:**
- Create: `src/services/safepay/load.ts`, `src/services/safepay/checkout.ts`, `src/app/me/pay/[enrollmentId]/page.tsx`, `tests/services/safepay/checkout.test.ts`
- Modify: `src/app/me/actions.ts`, `src/domain/format.ts`, `tests/domain/format.test.ts`

**Interfaces:**
- Consumes: Tasks 2 to 5.
- Produces:
  - `load.ts`: `loadPayments(db, enrollmentId: string): Promise<{ enrollment; academy; course; student; plan; autopays; agreed: boolean }>`: table rows, `plan` ordered by number, `autopays` oldest first; an unknown id → `NotFoundError`.
  - `checkout.ts`: `startCheckout(db, actor, enrollmentId: string, now?): Promise<{ url: string }>` and `getPaymentView(db, actor, enrollmentId: string, now?): Promise<PaymentView>` with `PaymentView = { enrollmentId: string; courseName: string; academyName: string; currency: string; state: EnrollmentState; instalmentCount: number; step: PaymentStep | null; attemptOpen: boolean }`. `attemptOpen`: an open payment or an autopay awaiting approval, opened in the last 24 h.
  - `describeApproval(step: { amountMinor: number; count: number; firstDueDate: string }, today: string, currency: string): string` in `format.ts`. Due today or earlier → like `describeAutopay`; later → "Rs 83.33 on 10 Feb 2027, then the same on that date each month, 3 times in all, through Safepay."; a single later payment → "Rs 83.33 on 10 Feb 2027, through Safepay."
  - `payAction(enrollmentId)` in `src/app/me/actions.ts`. `enrollAction` now goes straight on to Safepay when `payOnline`; if Safepay fails, to `/me/pay/<id>?error=…`.
- Every time a student is sent to Safepay, set the row's `openedAt` to now. Safepay's pages stop working about an hour after that.
- **Pay:** reuse this instalment's open payment if the amount is unchanged and Safepay still says `TRACKER_STARTED`; otherwise create one (`orderId` `<enrollmentId>:<number>`) and an `open` row.
- **Approve:** `trialDays` is `trialDaysUntil(firstDueDate, today)`, or 0 with a test interval. Reuse the awaiting autopay if range, amount and trial days are unchanged; otherwise drop it and create a plan (name `<course>, <count> payments`, product `icl-<autopay id>`) and a new row.
- `dropApproval(db, api, autopay, now): Promise<void>` in `checkout.ts`: stop the plan's subscriptions that never started (otherwise Safepay retries a failed first charge the next day), archive the plan, then end the row as `abandoned`.
- If an insert hits either partial unique index (two tabs at once), use the row that won.
- Both return to `appUrl("/me/pay/<id>/done")` and cancel to `appUrl("/me/pay/<id>")`, without query strings: Safepay adds its own.
- Refusals: another student's enrollment → `NotFoundError`; academy not connected → `pay_offline` "This academy doesn't take card payments here yet."; no step → `nothing_to_pay` "There's nothing to pay right now."; before the first payment only, course inactive → `course_closed` "This course isn't open any more." and every seat taken → `course_full` "This course is full now."

- [ ] **Step 1: Write the failing tests**
  - Three equal instalments of 10000: the address is Safepay's approval page with the plan id, `reference` = the autopay's id, `env=sandbox`, and both return addresses; the plan is 10000, `MONTH` × 1, 3 cycles, no trial.
  - Deposit plan: the payment page for the deposit; once instalment 1 is paid, a plan of 3 × 8333 with 31 trial days.
  - Pressing twice → the same plan, and the same payment for a deposit; two `startCheckout` calls at once → one live autopay and both addresses name its plan. (Review Focus 1)
  - A day later the deposit student's approval is remade with 30 trial days and the old plan is archived.
  - Course filled by someone else → `course_full`; made inactive → `course_closed`; after the first payment neither matters. (Review Focus 4)
  - The other refusals above; Safepay unreachable → `SafepayError` and no rows.
  - `SAFEPAY_TEST_INTERVAL_MINUTES=3` → `MINUTE_TEST_INTERVAL` × 3 and no trial.
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay/checkout.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the services.
- [ ] **Step 4: Pay page.** Approve: "Set up your payments for {course}", the sentence, the Safepay account note from Task 5, button **Continue to Safepay**. Pay: "Pay instalment {n} of {count} for {course}", button **Pay {amount}**. No step: "There's nothing to pay right now." Always a link back to `/me`, and `<Notice error>`.
- [ ] **Step 5: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass.
- [ ] **Step 6: Commit** `feat: send students to Safepay to pay and approve automatic payments`

### Task 7: Recording what Safepay confirms

**Files:**
- Create: `src/services/safepay/sync.ts`, `src/app/me/pay/[enrollmentId]/done/page.tsx`, `src/components/KeepChecking.tsx`, `tests/services/safepay/sync.test.ts`
- Modify: `src/services/payments.ts`, `src/services/safepay/checkout.ts`, `src/domain/messages.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 4, 6.
- Produces:
  - `checkPayments(db, enrollmentId: string, now?: Date, opts?: { include?: string }): Promise<{ pending: boolean; declined: boolean }>`. `include` is a payment ref or autopay id to check however old it is. Throws `SafepayError` if Safepay can't be asked, having changed nothing. Does nothing for an academy without Safepay.
  - `recordInstalmentPayment` accepts `by: "safepay"`.
  - Message kind `payment_received` (to the student, key `pay:<ref>`): `{ studentName, courseName, number, instalmentCount, amountMinor, currency, paidOn }`.
- **How a check works:**
  1. Set `safepayCheckedAt = now`. Payments and approvals created before `connectedAt` belong to an earlier Safepay account: leave them out. Ask Safepay about: open payments (and `include`); every autopay not ended, ended in the last 7 days, or named by `include`. Find its subscription by plan until one is known, and for 24 h after `openedAt`, so a second approval is seen; after that read the known one. Read each subscription's charges.
  2. In one transaction, with the enrollment row locked:
     - A payment is real when Safepay says `TRACKER_ENDED`, the public key is the academy's, the currency is PKR and the amount matches its row. Settle its instalment through `recordInstalmentPayment`, with the ref as `externalRef`. `TRACKER_CANCELLED`, `EXPIRED`, `VOIDED` or `REVERSED`, or still unpaid 24 h after `openedAt` → `abandoned`.
     - **The subscription we keep** is the known one; otherwise the earliest that is running, failing, failed or paused, or that has a `COMPLETE` charge.
     - Its `COMPLETE` charges, oldest first, each settle the lowest due instalment in the range, dated when Safepay charged them. A charge already in `safepayPayments` is skipped.
     - Move the autopay: running → `active`; failing → `failing`; over → `ended`, `completed` if nothing in its range is still due, otherwise `stopped`. Set `nextChargeOn` (the academy's date one minute after `nextChargeAt`) and date the covered due instalments monthly from it.
     - If `safepayCheckedAt` has moved past this check's `now`, a newer check has started: record payments, leave status and dates alone.
  3. Once a subscription is kept, archive its plan, so an old tab can't approve it again.
- `pending`: a payment still open, or an autopay awaiting approval whose first charge isn't settled. `declined`: a payment abandoned by this check, or a subscription still `INCOMPLETE` whose latest charge is `FAILED` or `RETRY`.
- `startCheckout` runs `checkPayments` first and works out the step afterwards. An `INCOMPLETE` subscription with a `READY` or `QUEUED` charge → `payment_processing` "Safepay is still working on your last payment. Try again in a minute."; any other `INCOMPLETE` one is stopped, and the plan is used again.

- [ ] **Step 1: Write the failing tests** (`NOW` = 2027-01-10 10:00 UTC)
  - Approved and charged: enrolled, instalment 1 paid with the `txn_` ref, autopay `active`, `nextChargeOn` 2027-02-10, plan archived, one `payment_received` and one `welcome`. Not approved: still `confirmed`, `pending` true.
  - A deposit paid → enrolled with the `track_` ref; the next step is to approve the rest.
  - Checking twice, and two checks at once → one payment and one `welcome`.
  - A charge on 10 Feb pays 2; one on 10 Mar pays 3 and ends the autopay `completed`. Two charges found in one check pay 2 and 3 with their own `paidAt` dates.
  - A payment whose amount doesn't match, or that belongs to another academy's key → not enrolled.
  - First charge `QUEUED` → `pending` true, `declined` false, and `startCheckout` → `payment_processing`; when it completes, the next check enrolls. (Review Focus 2)
  - First charge `FAILED` → `declined` true; `startCheckout` cancels that subscription and reuses the plan.
  - Paid, then the tab was closed: pressing Pay again records the payment and opens nothing new. (Review Focus 1)
  - Paid just as the course filled up → still enrolled. (Review Focus 4)
  - Safepay's next charge on 11 Feb → instalments 2 and 3 are due 11 Feb and 11 Mar.
  - Safepay unreachable → `SafepayError`, and every row but `safepayCheckedAt` is unchanged. (Review Focus 3)
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay/sync.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the services.
- [ ] **Step 4: Return page** `/me/pay/[enrollmentId]/done`: run `checkPayments` (if Safepay fails or takes over 10 seconds, `pending` is `attemptOpen`), then show the first that fits:
  - declined → "Safepay couldn't take that payment." with **Try again** (to the pay page);
  - pending → "Confirming your payment…" and "This usually takes a few seconds. Keep this page open."; `KeepChecking` calls `router.refresh()` every 3 seconds for half a minute, then every 10 seconds up to 2 minutes, then shows "Safepay hasn't confirmed your payment yet. You can close this page: your dashboard updates as soon as it does.";
  - the next step is to approve → "Payment received. You're enrolled in {course}." and "One more step: approve automatic payments for the rest.", with the sentence and **Continue to Safepay**;
  - otherwise → `/me` with "You're enrolled in {course}. Automatic payments are on.", or "Payment received for {course}." when none are on.
- [ ] **Step 5: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass.
- [ ] **Step 6: Commit** `feat: record payments only when Safepay confirms them`

### Task 8: When it goes wrong: failed, doubled and stopped payments

**Files:**
- Create: `src/services/safepay/controls.ts`, `tests/services/safepay/problems.test.ts`
- Modify: `src/services/safepay/sync.ts`, `src/services/payments.ts`, `src/domain/messages.ts`, `src/app/api/payments/confirmed/route.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 6, 7.
- Produces:
  - `stopAutopay(db, actor, enrollmentId: string, now?): Promise<{ stopped: boolean }>` (needs `payments.mark`): sets `stopping`, `endReason: "stopped"` and `stopRequestedAt`, then runs `checkPayments`; `stopped` is false while Safepay hasn't confirmed.
  - `payByHand(db, actor, input: { enrollmentId: string; number: number; how: "paid" | "waived" }, now?): Promise<{ alreadyPaid: boolean; enrolledNow: boolean }>`: checks the actor may do it; if a checkout is open, runs `checkPayments`, then `dropApproval` on an approval still waiting; then `recordInstalmentPayment` or `waiveInstalment`.
  - Those two services refuse, for anyone but `"safepay"`, an instalment in the range of an autopay that isn't ended: `autopay_covers` "Automatic payments cover this instalment. Stop them first.", or `checkout_open` "The student is setting up this payment right now. Try again in a minute." while it awaits approval. `/api/payments/confirmed` answers 409 `{ error: <code> }`.
  - Message kinds: `autopay_failed` (student): `{ studentName, courseName, number, amountMinor, currency, willRetry: 1 | 0, paymentUrl: string | null }`, keys `autopay:<id>:failed:<number>` and `autopay:<id>:gave_up`. `owner_payment_problem` (owners): `{ problem: "paid_twice" | "duplicate_stopped" | "wrong_amount" | "stop_unconfirmed" | "keys_rejected", studentName, courseName, amountMinor, currency, reference, text }`, key `problem:<problem>:<reference>`; `text` is a ready sentence with the amount, the student and what to do in Safepay.
- **Added to `checkPayments`:**
  - Money that settles nothing (its instalment is no longer due, or the range is used up) → `extra` and `paid_twice`. Wrong amount or currency → `mismatch` and `wrong_amount`. Neither changes an instalment.
  - Any other subscription of the plan, and every subscription of an `abandoned` autopay: stopped at Safepay, its charges `extra`. The owner always hears of a second one that was running: `paid_twice` for each charge it made, or `duplicate_stopped` if it made none.
  - A charge that lands after the owner stopped: settles the instalment if it is still due, otherwise `extra`.
  - `failing` → `lastFailure` from the latest charge, and `autopay_failed` with `willRetry` 1. Failed (Safepay gave up) → stop with `endReason: "failed"`; once confirmed, `autopay_failed` with `willRetry` 0 and the pay page's address.
  - A subscription running with nothing left to cover → stopped, `completed`.
  - Stopping calls `stopSubscription`; when the phase is `over` or `paused` → `ended`. Still `stopping` after 24 h → `stop_unconfirmed`, naming the subscription to cancel by hand.
  - `PAUSED` without us asking → `failing`, so nobody pays by hand while Safepay could resume.
  - Keys rejected → `keys_rejected`, reference `<academy id>:<date>`, so at most once a day.

- [ ] **Step 1: Write the failing tests**
  - Two subscriptions approved from two tabs, both charged: the first is kept, the second is `CANCELED`, its charge is `extra`, instalment 2 is still due, one `paid_twice`; when the second hasn't charged anything, one `duplicate_stopped` instead. (Review Focus 1)
  - A deposit paid in an old tab after the owner took cash for it → `extra` and `paid_twice`; still one instalment 1.
  - `PAST_DUE` with the reason "Insufficient funds" → `failing`, `lastFailure` kept, one `autopay_failed` however often it's checked; a later `COMPLETE` → `active` and instalment 2 paid.
  - `UNPAID` → Safepay refuses to cancel, so it is paused with charges voided; ended `failed`; the next step is to pay instalment 2; one message with `willRetry` 0.
  - `stopAutopay`: `CANCELED` at Safepay, ended `stopped`, and `payByHand` then works on instalment 2; before stopping, → `autopay_covers`. A teacher → `ForbiddenError`; another academy's owner → `NotFoundError`.
  - Safepay unreachable while stopping → `{ stopped: false }`, still `stopping` and still covered; the next check finishes it. (Review Focus 3)
  - A charge after stopping: instalment 2 still due → paid; already marked paid → `extra`.
  - `payByHand` on instalment 1 while the student is on Safepay's page: plan archived, autopay `abandoned`, enrolled by hand; after a declined first charge, that subscription is `CANCELED` too; if Safepay already has the payment → `{ alreadyPaid: true }`.
  - An amount that doesn't match → `mismatch` and `wrong_amount`. Rejected keys: two checks on one day → one `keys_rejected`.
  - `POST /api/payments/confirmed` for a covered instalment → 409.
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay/problems.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: handle failed, doubled and stopped automatic payments`

### Task 9: Safepay's notifications and the regular check

**Files:**
- Create: `src/services/safepay/webhook.ts`, `src/app/api/safepay/webhook/route.ts`, `tests/services/safepay/webhook.test.ts`
- Modify: `src/services/safepay/sync.ts`, `src/app/api/n8n/reminders/route.ts`, `tests/api/routes.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4, 7, 8.
- Produces:
  - `signatureMatches(rawBody: string, signature: string | null, secret: string): boolean`: `X-SFPY-SIGNATURE` is a hex HMAC-SHA512. Safepay's guide signs the raw body, while its older pages and library sign `JSON.stringify(body)` or `JSON.stringify(body.data)`: accept any of the three, compared in constant time.
  - `handleNotification(db, rawBody: string, signature: string | null, now?): Promise<200 | 400 | 401 | 503>`: find the academy by `merchant_api_key`, check the signature with its secret, look up `data.tracker`, `data.plan_id`, `data.id` or `data.reference` **within that academy**, and run `checkPayments` with `include`. A notification only says "look again". Nothing of ours → 200. If the check fails or takes over 8 seconds → 503, so Safepay tries again.
  - `checkDuePayments(db, now, budgetMs = 20_000): Promise<{ checked: number; failed: number }>`: enrollments with an open payment (every run) or an autopay due by `minutesBetweenChecks`, whether or not the academy is switched on, least recently checked first, 5 at a time, starting none after the budget is spent. One failure is logged and doesn't stop the rest.
  - `GET /api/n8n/reminders` runs `checkDuePayments` first, so nobody who has just paid is chased; whatever happens there, the reminders are still returned.

- [ ] **Step 1: Write the failing tests**
  - Each of the three signature forms is accepted; a wrong secret, a missing signature, one of the wrong length and a changed body are not.
  - A signed `subscription.payment.succeeded` for a charge Safepay confirms → 200 and instalment 2 is paid, even when the autopay ended more than 7 days ago. The same notification while Safepay's API says the charge isn't complete → 200 and nothing is recorded.
  - Unknown academy key or bad signature → 401; not JSON → 400; signed correctly by another academy but naming this one's plan → 200 and nothing checked; Safepay unreachable → 503.
  - `checkDuePayments` records a charge nobody was looking at; skips an active autopay checked an hour ago whose next charge is 3 weeks away; carries on when one academy's keys are rejected; starts nothing with a budget of 0.
  - `GET /api/n8n/reminders` with Safepay unreachable → 200 with the usual jobs. (Review Focus 3)
- [ ] **Step 2: Run** `npx vitest run tests/services/safepay/webhook.test.ts tests/api` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: learn of payments from Safepay's notifications and a regular check`

### Task 10: What the student and the owner see

**Files:**
- Modify: `src/services/student-view.ts`, `src/services/students.ts`, `src/services/academies.ts`, `src/services/safepay/accounts.ts`, `src/services/safepay/sync.ts`, `src/app/me/page.tsx`, `src/app/app/students/page.tsx`, `src/app/app/actions.ts`, `src/app/globals.css`
- Test: `tests/services/student-view.test.ts`, `students.test.ts`, `academies.test.ts`, `tests/services/safepay/accounts.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4, 6, 8.
- Produces:
  - `checkMyPayments(db, actor, now?): Promise<void>` in `sync.ts`: this student's enrollments that the regular check would look at on every run, unless checked in the last 30 seconds. Never throws, and gives up waiting after 4 seconds. `/me` calls it before loading.
  - `StudentDashboard.enrollments[]` gains `payment: { step: PaymentStep | null; autopay: { text: string; tone: string; next: { amountMinor: number; on: string } | null } | null } | null`; null when the academy isn't connected.
  - `StudentRow`, for owners only, gains `autopay: { text: string; tone: string; reason: string | null; next: { amountMinor: number; on: string } | null; canStop: boolean } | null` and `extraPayments: { amountMinor: number; paidAt: Date; ref: string }[]`; each instalment gains `covered: boolean` and `paidBy: "safepay" | "hand" | null`. A failing, stuck or extra payment sets `needsAttention`.
  - `assertNoPaymentsRunning(db, academyId: string, now): Promise<void>` in `accounts.ts`: any autopay `active`, `failing` or `stopping` → `autopays_running` "Automatic payments are still running for {n} of this academy's students. Stop them first: they would be charged without notice."; a payment or approval opened in the last hour → `payment_in_progress` "A student is paying right now. Try again in an hour." Called by `setAcademyActive(…, false)`, `disconnectSafepay`, and `connectSafepay` when the keys are for a different Safepay account.
  - `connectSafepay` over an existing connection: it is the same account if the public key is unchanged or the new keys can read one of the academy's live subscriptions; then only the keys change and `connectedAt` stays. Moving to a different account, or disconnecting, ends unfinished payments and approvals as `abandoned` (their pages stopped working an hour after they were opened).
- Dashboard: for `step`, a button to `/me/pay/<id>`, **Finish payment setup** until the first payment is made and automatic payments are approved, **Pay now** for a later instalment; for `autopay`, its text, then "Next: {amount} on {date}."
- Students page: the same line, with the reason after a failure ("Automatic payment failed: Insufficient funds"); where Safepay is connected, "Paid through Safepay" or "Paid, marked by hand" instead of "Paid"; **Mark as paid** and **Waive** only where `covered` is false, both through `payByHand`; **Stop automatic payments** when `canStop` (`active` or `failing`), answering "Automatic payments stopped" or "Safepay hasn't confirmed yet. We'll keep trying."; for each extra payment "Extra payment of {amount} on {date} ({ref}). Refund it in Safepay if you haven't."; the note at the bottom becomes "Pausing hides class links and stops class reminders until you resume. Payment reminders and automatic payments continue."

- [ ] **Step 1: Write the failing tests**
  - The dashboard through the whole deposit journey: step pay 1 → step approve 2–4 → "Automatic payments on", next 8333 on 2027-02-10, step null → after stopping, step pay 2. Without Safepay, `payment` is null.
  - `checkMyPayments` records a payment the student made; with Safepay unreachable it resolves and the dashboard still loads; a second call within 30 seconds asks Safepay nothing. (Review Focus 3)
  - The owner's row: `covered` true for 2 and 3, `paidBy` `safepay` or `hand`, an extra payment listed and `needsAttention` true. A teacher's row has none of these fields.
  - Switching the academy off, disconnecting, and entering another Safepay account's keys while automatic payments run → `autopays_running`, and within an hour of a student opening Safepay's page → `payment_in_progress`; new keys of the same account → saved, `connectedAt` unchanged; all three work once stopped. After moving to another account, a student with an unfinished approval gets a new plan from the new account, and their check asks nothing about the old one. (Review Focus 5)
- [ ] **Step 2: Run** `npx vitest run tests/services` — Expected: FAIL.
- [ ] **Step 3: Implement** services, pages, and actions `stopAutopayAction(enrollmentId)`, `markPaidAction`, `waiveAction`.
- [ ] **Step 4: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: show automatic payments to students and owners`

### Task 11: Notices, reminders and nudges

**Files:**
- Modify: `src/domain/messages.ts`, `src/domain/reminders.ts`, `src/services/reminders.ts`
- Test: `tests/domain/reminders.test.ts`, `tests/services/reminders.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4, 7, 8.
- Produces:
  - Kinds `autopay_notice` (key `inst:<id>:charge:<date>`): `{ studentName, courseName, number, amountMinor, currency, chargeDate }`; and `finish_payment` (key `finish:<enrollmentId>:<state>:<code>`): `{ studentName, courseName, step: "pay" | "approve", amountMinor, currency, paymentUrl }`.
  - `finishPaymentTimes(from: Date, timeZone: string): Timed<"nudge1d" | "nudge3d">[]`: 09:00 local, 1 and 3 days later.
  - `dueReminderJobs`, for academies with Safepay connected:

| Situation | Message |
|---|---|
| Covered instalment, 3 days before | `autopay_notice` instead of `instalment_reminder` |
| Covered instalment, 1 and 3 days late | nothing: Safepay is still trying, or `autopay_failed` was sent |
| Any instalment 7 days late | `owner_overdue`, as today |
| Uncovered instalment 2 onwards | as today, with `paymentUrl` = the pay page |
| Instalment 1 unpaid | `payment_request` 1 hour after enrolling (key as today, with the link), then `finish_payment` at 1 and 3 days instead of the two "overdue" messages |
| Enrolled, but automatic payments not approved yet | `finish_payment` 1 and 3 days after the first payment |

- [ ] **Step 1: Write the failing tests:** one per row of the table at the exact time (Karachi is UTC+5, so 09:00 is 04:00 UTC). Also: a covered instalment whose date moves from 10 to 11 Feb gets a notice for the new date; after `stopAutopay`, instalment 2 goes back to `instalment_reminder` with the link; an academy without Safepay gets exactly the jobs it gets today, with `paymentUrl` null.
- [ ] **Step 2: Run** `npx vitest run tests/services/reminders.test.ts tests/domain/reminders.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: notices before automatic charges and nudges to finish paying`

### Task 12: The demo in rupees, the browser test and the README

**Files:**
- Modify: `scripts/demo-data.ts`, `scripts/e2e-server.ts`, `playwright.config.ts`, `tests/helpers/fake-safepay.ts`, `tests/scripts/demo-data.test.ts`, `tests/e2e/golden-path.spec.ts`, `README.md`, `.env.example`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `seedDemo`: `PK`, `PKR`, `Asia/Karachi`; O Level Chemistry at Rs 30,000 (3000000 paisa) in 3 equal instalments, Tue & Thu 19:00 Karachi time. SMA keeps the fictional London phone number.
  - `e2e-server.ts` makes a random `SECRETS_KEY` for this run and loads `.env.local`. With `SAFEPAY_SANDBOX_PUBLIC_KEY` and `SAFEPAY_SANDBOX_SECRET_KEY` there, it connects the demo academy as its owner, with a test interval of 3 minutes unless the file sets `SAFEPAY_TEST_INTERVAL_MINUTES` (0 means monthly); if Safepay refuses the keys it says so and starts without Safepay. It calls `GET /api/n8n/reminders` every minute, standing in for n8n.
  - `serveFakeSafepay(fake: FakeSafepay, port: number)` in `fake-safepay.ts`: the stand-in as a small web server whose payment and approval pages have **Pay**, **Approve** and **Cancel** buttons. `e2e-server.ts` starts it on 54330 only with `E2E_FAKE_SAFEPAY=1`, which only `playwright.config.ts` sets; then `.env.local` keys are not used.

- [ ] **Step 1: Change the tests first.** `demo-data.test.ts`: price 3000000; first class 2027-01-12T14:00:00Z; worksheet due 2027-01-16T12:00:00Z; the four accounts as before. The browser test:
  1. Zara signs up (WhatsApp `+44 7911 123456`), ticks the three boxes and presses **Continue to payment**.
  2. On the stand-in she presses **Approve**; back in the app she sees "You're enrolled in O Level Chemistry", instalment 1 "Paid", and "Automatic payments on".
  3. Hadi sees her on the course.
  4. The owner sees "Paid through Safepay" and no **Mark as paid** on instalment 2; presses **Stop automatic payments**; then **Mark as paid** on instalment 2 works.
  5. The ICL admin sees 2 sign-ups and 1 enrolled.
- [ ] **Step 2: Run** `npx vitest run tests/scripts` — Expected: FAIL.
- [ ] **Step 3: Implement**, then `npm test`, `npm run typecheck`, `npm run build`, and with the preview stopped `npx playwright test` — Expected: all pass.
- [ ] **Step 4: README and `.env.example`:** how a Pakistani academy connects Safepay; the four settings, with a warning that losing `SECRETS_KEY` means every academy must reconnect; the new message kinds; "It never takes money" becomes "It never holds money or sees a card"; the demo section without demo payments and with the two sandbox keys; the notification address; and that the reminders call also checks payments.
- [ ] **Step 5: Commit** `feat: run the demo on Safepay's sandbox`

### Task 13: Proving it in Safepay's sandbox

Needs the product owner: a Safepay sandbox account, the two keys in `.env.local`, and creating the shopper's Safepay account when Safepay's page asks for one. **Part A runs as soon as the keys are there**, ideally before Task 7, because the later tasks build on its answers. Without keys the build goes on against the stand-in, and Part A comes first when they arrive.

- [ ] **Part A: the open facts,** with `npx tsx scripts/safepay-probe.ts`:

| Run | Must be true |
|---|---|
| `pay` | The page shows Rs 100.00; after card 4456 5300 0000 1005, `getPayment` says `TRACKER_ENDED`; card …1013 is declined and leaves it unpaid |
| `equal` | The page shows Rs 100.00; the first charge comes at approval; 3 charges about 3 minutes apart, then `ENDED` and no 4th; `subscriptionsOf` finds it; after archiving, the plan takes no second approval and the charges go on |
| `delayed` | Nothing is charged at approval, and the next charge date is 31 days later |
| `failing`, then `end-trial` | The charge fails; note the statuses, what `failures` holds and when Safepay retries; `stopSubscription` ends the charges in each state |

- [ ] If an answer or a field differs from the table in Task 2, change the stand-in first, watch the client test fail, then change the client. If a **behaviour** differs from the spec, stop and bring it to the product owner before changing the design.
- [ ] **Part B: the whole journey** in the demo (`npm run dev:local`): connect with real keys, and see a wrong key refused; enroll SMA and approve; watch instalments 2 and 3 charge themselves; add a deposit course and complete both pages; close Safepay's page halfway and finish from the dashboard; stop automatic payments and see no further charge for two intervals; with monthly payments, add a course with a deposit and Rs 4,051 a month, approve it, use `end-trial`, and see the failure and its reason on both dashboards, then "Pay now" once Safepay gives up.
- [ ] **Part C: record the answers** in section 8 of the spec. Still open until the app has a public address: which form Safepay signs its notifications in.
- [ ] **Commit** `docs: record what the Safepay sandbox showed`
