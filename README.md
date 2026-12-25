# ICL Enroll

ICL Technologies' enrollment service for edtech academies. Students sign up on their academy's page, enroll and pay from their own account, and from then on the app tracks their instalments and reminds them of classes, due dates and payments. Design: [docs/spec.md](docs/spec.md), with student accounts in [docs/spec-student-accounts.md](docs/spec-student-accounts.md) and card payments in [docs/spec-safepay.md](docs/spec-safepay.md). Build plans: [docs/plan.md](docs/plan.md), [docs/plan-student-accounts.md](docs/plan-student-accounts.md), [docs/plan-safepay.md](docs/plan-safepay.md). What was decided while building the card payments: [docs/decisions-safepay.md](docs/decisions-safepay.md).

This app owns all data and decides who gets which message and when. **It sends nothing itself**: n8n reads ready-made message jobs from the API below and delivers them by email or WhatsApp. **It never holds money or sees a card**: students of an academy in Pakistan pay on Safepay's own page, straight into the academy's Safepay account, and the app counts a payment only once Safepay confirms it. Elsewhere a separate payment service reports payments, or an owner presses **Mark as paid**.

## Roles

| Role | Can do |
|---|---|
| ICL admin | Create academies and their owners, switch an academy off, and see each academy's sign-ups, enrolled students and active courses |
| Owner | Everything in their academy: courses, prices, instalment plans, teachers, settings, connecting Safepay, payments (including stopping a student's automatic payments), pausing, and the list of sign-ups who haven't enrolled yet |
| Teacher | Courses they are assigned to: classes, due dates, course name, and the students on them (name, age, contact). Never payments |
| Student | Signs up on their academy's page and enrolls themselves. Their dashboard shows the next class (join link and countdown), the week's classes, due dates, payments, courses they can join, and their own details to edit |

There are no parent or guardian accounts, and no guardian details are kept: every student message goes to the student.

## Setup

Requires Node 24 and PostgreSQL.

Start from an empty database. Student accounts (migrations 0002 to 0004) have no upgrade path from a database made by an earlier build of this app.

```bash
npm install
cp .env.example .env        # then fill it in
npx drizzle-kit migrate     # create the tables
npx tsx scripts/create-admin.ts "Your Name" you@icl.example "<password>"   # creates an ICL admin
npm run dev
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `APP_URL` | Public base URL, used in links sent to students and staff |
| `N8N_API_KEY` | Secret n8n sends in the `x-icl-key` header |
| `PAYMENTS_API_KEY` | Secret the payment service sends in the `x-icl-key` header |
| `DB_POOL_MAX` | Optional, database connections (default 10) |
| `SECRETS_KEY` | Encrypts the academies' Safepay keys: 32 random bytes in base64. Without it, card payments are off. **Back it up and never change it.** If it is lost, every academy has to enter its Safepay keys and shared secret again |
| `SAFEPAY_ENV` | `sandbox` (Safepay's test cards only) or `production` (real money). Unset, it means `sandbox` in development, and on a live site it switches card payments off |
| `SAFEPAY_TEST_INTERVAL_MINUTES` | Optional, sandbox only: charge later instalments this many minutes apart instead of monthly |
| `SAFEPAY_URL` | Automated tests only: send Safepay's calls to a stand-in. Ignored on a live site |

Everyone signs in with email and password (at least 8 characters). Students create their account on their academy's page, `/join/<academy code>`, and must confirm their email (the link works once, for 24 hours) before they can enroll. **Forgot password?** emails a reset link that works once, for 30 minutes. Owners and teachers get a set-password link, valid for 7 days, when they are added. Five wrong passwords in a row lock an account for 15 minutes. Until n8n is connected, these links are shown on screen in development (never in production). Admins' links are never emailed: run `scripts/create-admin.ts` to set an admin's password.

## Card payments (Safepay)

For academies in Pakistan that charge in rupees. Each academy uses its own Safepay account, so the money goes straight to its bank.

1. Set `SECRETS_KEY`, and on the live site `SAFEPAY_ENV=production`. To make a key: `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.
2. The academy opens a [Safepay](https://getsafepay.pk) account.
3. The owner signs in, opens **Settings**, and enters the public key and secret key (in Safepay's dashboard, under Developers).
4. In Safepay, under Developers > Endpoints, they add the address that Settings shows, `<APP_URL>/api/safepay/webhook`, with version 2.0.0 and every payment and subscription event. The shared secret, under Details beside it, also goes into Settings. The live site needs it; the sandbox doesn't.

From then on, students go to Safepay's page as they enroll. The first payment enrolls them, and Safepay charges the later instalments by itself, a month apart. When the first instalment differs from the rest, as a deposit does, the student pays it on one page and approves the automatic payments on a second. The app learns of each payment in three ways: it asks Safepay when a student comes back or opens their dashboard, it hears from Safepay's notifications, and it asks again at every `GET /api/n8n/reminders`. **Keep polling that address even when there is nothing to send: it is also what notices payments.**

Refunds and disputes are handled in Safepay's dashboard. While automatic payments are running, the app won't switch the academy off, disconnect Safepay or move to another Safepay account: nobody would notice what students are charged. There is one way around that, for an account that is gone. If Safepay no longer accepts the keys, Settings asks the owner for new ones, or to confirm that nothing in the old account will charge a student again. Those students then pay the rest one instalment at a time.

## Try it locally

```bash
npm run dev:local   # http://localhost:3100, with an in-memory database: everything is lost when it stops
```

It starts with a demo academy, **ICL Demo Academy** (sign-up page `/join/demo`), an O Level Chemistry course with Tue & Thu evening classes, and these accounts, all with the password `pass123`:

| Role | Email |
|---|---|
| ICL admin | `tabish@gmail.com` |
| Owner | `nizami@gmail.com` |
| Teacher (teaches O Level Chemistry) | `hadi@gmail.com` |
| Student (signed up, not enrolled yet) | `sma@gmail.com` |

**Paying by card in the demo.** Put the two keys of a Safepay sandbox account (Developers in its dashboard) into `.env.local`, then start the demo again:

```
SAFEPAY_SANDBOX_PUBLIC_KEY=sec_…
SAFEPAY_SANDBOX_SECRET_KEY=…
```

The demo academy is then connected to Safepay's sandbox. Pay with one of [Safepay's test cards](https://safepay-docs.netlify.app/), such as 5200 0000 0000 1005 with any future date and CVV; no real money moves. Later instalments are charged 3 minutes apart instead of monthly (`SAFEPAY_TEST_INTERVAL_MINUTES` in `.env.local` changes that, and `0` means monthly). Without the keys the demo still works, and the owner marks payments as paid.

The demo accounts exist only in this local setup (`scripts/demo-data.ts`); the app itself never accepts a password as short as `pass123`.

## Tests

```bash
npm test            # unit and service tests (in-memory Postgres via PGlite)
npm run typecheck
npm run build
npm run test:e2e    # in a browser: a student signs up, enrolls and pays by card, then the teacher, owner and admin see them; uses the same local setup on port 3100, so stop the demo first
```

No automated test calls Safepay: a stand-in plays its part (`tests/helpers/fake-safepay.ts`). `npx tsx scripts/safepay-probe.ts` asks Safepay's real sandbox, with the two keys in `.env.local`.

The end-to-end test uses your installed Chrome. Set `PW_CHANNEL=msedge` to use Edge, or `PW_CHANNEL=` with `npx playwright install chromium` to use Playwright's browser.

## API for n8n

All n8n routes need the header `x-icl-key: <N8N_API_KEY>`.

- `GET /api/n8n/outbox?after=<id>&limit=<1-500>` → `{ jobs: [{ id, job }] }`. Messages caused by events: payment requests, payments received or failed, welcome messages, owner notices, and account links (confirm email, set password, reset password). Keep the last `id` you processed and pass it as `after`. A job becomes readable about 10 seconds after it is created, so a message never slips behind your cursor.
- `GET /api/n8n/reminders` → `{ jobs: [job] }`. Reminders due in the last 6 hours that have not been recorded as sent: classes, due dates, instalments, automatic charges (3 days before), the payment request to students who left without paying by card (an hour later), nudges to those who still haven't finished (1 and 3 days later) or who signed up but haven't enrolled (2 and 5 days later), the owner's Monday summary. Poll every 15 minutes. **This call also asks Safepay about payments**, which can take a while: give it 60 seconds to answer.
- `POST /api/n8n/sent` with `{ key, channel: "email" | "whatsapp", status: "sent" | "failed" }` → `204`. Report every delivery, so a reminder is not sent twice.

A job looks like this:

```json
{
  "key": "class:<sessionId>:<startsAt>:<enrollmentId>:m1440",
  "kind": "class_reminder",
  "academyId": "…",
  "sendAt": "2027-03-29T18:00:00.000Z",
  "to": [{ "name": "Ali Khan", "role": "student", "email": "ali@example.com", "phone": null }],
  "channels": ["email", "whatsapp"],
  "data": { "courseName": "GCSE Maths", "startsAt": "…", "joinUrl": "https://…" }
}
```

`kind` is one of:

- to students: `payment_request`, `finish_payment`, `payment_received`, `autopay_notice`, `autopay_failed`, `instalment_reminder`, `instalment_overdue`, `welcome`, `class_reminder`, `assignment_reminder`, `enroll_nudge`
- to owners: `owner_new_paid`, `owner_overdue`, `owner_payment_problem`, `owner_weekly`
- about an account: `verify_email`, `set_password`, `password_reset`

The `key` is stable, so use it to avoid sending twice.

The kinds that came with card payments, and what is in their `data`. Amounts are in paisa.

| `kind` | When | `data` |
|---|---|---|
| `finish_payment` | The student enrolled but hasn't paid, or paid the first instalment but hasn't approved automatic payments | `studentName`, `courseName`, `step` (`pay` or `approve`), `amountMinor`, `currency`, `paymentUrl` |
| `payment_received` | Safepay confirmed a payment | `studentName`, `courseName`, `number`, `instalmentCount`, `amountMinor`, `currency`, `paidOn` |
| `autopay_notice` | 3 days before Safepay charges the card | `studentName`, `courseName`, `number`, `amountMinor`, `currency`, `chargeDate` |
| `autopay_failed` | A charge failed. `willRetry` is `1` while Safepay will try again. Once it has given up, `willRetry` is `0` and `paymentUrl` is where to pay | `studentName`, `courseName`, `number`, `amountMinor`, `currency`, `willRetry`, `paymentUrl` |
| `owner_payment_problem` | Something only the owner can put right, such as a payment to refund | `text` (ready to send), `problem`, `studentName`, `courseName`, `amountMinor`, `currency`, `reference` |

## API for the payment service

`POST /api/payments/confirmed` with the header `x-icl-key: <PAYMENTS_API_KEY>` and the body `{ enrollmentId, instalmentNumber, externalRef }` → `200 { alreadyPaid, enrolledNow }`.

For academies that don't take cards through Safepay. It is safe to repeat: a paid instalment or a repeated `externalRef` changes nothing. Paying instalment 1 enrolls the student. An unknown enrollment gives `404`, a bad body `400`, and an instalment that Safepay's automatic payments cover, or that the student is approving them for right now, `409`. Without Safepay, `payment_request` and the instalment reminders carry `paymentUrl: null` until the payment service supplies links. That is the next integration step, to be agreed with the payment service's owner.
