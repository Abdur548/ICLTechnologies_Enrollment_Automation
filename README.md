# ICL Enroll

ICL Technologies' enrollment service for edtech academies. It takes a student from lead to enrolled, tracks instalments, and keeps families reminded of classes and due dates. Design: [docs/spec.md](docs/spec.md). Build plan: [docs/plan.md](docs/plan.md).

This app owns all data and decides who gets which message and when. **It sends nothing itself**: n8n reads ready-made message jobs from the API below and delivers them by email or WhatsApp. **It never takes money**: a separate payment service reports payments, or an owner presses **Mark as paid**.

## Roles

| Role | Can do |
|---|---|
| ICL admin | Create academies and their owners, switch an academy off |
| Owner | Everything in their academy: courses, prices, instalment plans, teachers, settings, payments, pausing |
| Teacher | Courses they are assigned to: classes, due dates, course name. Sees student status, never payments |
| Student | Their own courses, the next two weeks of classes (join links) and due dates. A child signs in with a parent's email |

Parents and guardians have no login; they act through the links they are sent.

## Setup

Requires Node 24 and PostgreSQL.

```bash
npm install
cp .env.example .env        # then fill it in
npx drizzle-kit migrate     # create the tables
npx tsx scripts/create-admin.ts "Your Name" you@icl.example   # prints a sign-in link
npm run dev
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `APP_URL` | Public base URL, used in links sent to families |
| `APP_SECRET` | Long random string; derives details-form links. Changing it retires every outstanding form link |
| `N8N_API_KEY` | Secret n8n sends in the `x-icl-key` header |
| `PAYMENTS_API_KEY` | Secret the payment service sends in the `x-icl-key` header |
| `DB_POOL_MAX` | Optional, database connections (default 10) |

Sign-in is passwordless: people enter their email and get a 15-minute, single-use link. Until n8n is connected, the sign-in page shows the links on screen in development (never in production). Admin links are not emailed: run `scripts/create-admin.ts` again for a fresh one.

## Tests

```bash
npm test            # unit and service tests (in-memory Postgres via PGlite)
npm run typecheck
npm run build
npm run test:e2e    # full journey in a browser; starts its own in-memory database and dev server on port 3100
```

The end-to-end test uses your installed Chrome. Set `PW_CHANNEL=msedge` to use Edge, or `PW_CHANNEL=` with `npx playwright install chromium` to use Playwright's browser.

## API for n8n

All n8n routes need the header `x-icl-key: <N8N_API_KEY>`.

- `GET /api/n8n/outbox?after=<id>&limit=<1-500>` → `{ jobs: [{ id, job }] }`. Messages caused by events: details-form links, payment requests, welcome messages, owner notices, sign-in links. Keep the last `id` you processed and pass it as `after`. A job becomes readable about 10 seconds after it is created, so a message never slips behind your cursor.
- `GET /api/n8n/reminders` → `{ jobs: [job] }`. Reminders due in the last 6 hours that have not been recorded as sent: classes, due dates, instalments, lead nudges, the owner's Monday summary. Poll every 15 minutes.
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

`kind` is one of: `details_link`, `payment_request`, `instalment_reminder`, `instalment_overdue`, `welcome`, `class_reminder`, `assignment_reminder`, `owner_new_paid`, `owner_overdue`, `owner_weekly`, `login_link`. The `key` is stable, so use it to avoid sending twice.

## API for the payment service

`POST /api/payments/confirmed` with the header `x-icl-key: <PAYMENTS_API_KEY>` and the body `{ enrollmentId, instalmentNumber, externalRef }` → `200 { alreadyPaid, enrolledNow }`.

It is safe to repeat: a paid instalment or a repeated `externalRef` changes nothing. Paying instalment 1 enrolls the student. An unknown enrollment gives `404`, a bad body `400`. `payment_request` jobs carry `paymentUrl: null` until the payment service supplies links. That is the next integration step, to be agreed with the payment service's owner.
