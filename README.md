# ICL Enroll

ICL Technologies' enrollment service for edtech academies. Students sign up on their academy's page, enroll and pay from their own account, and from then on the app tracks their instalments and reminds them of classes, due dates and payments. Design: [docs/spec.md](docs/spec.md), with student accounts in [docs/spec-student-accounts.md](docs/spec-student-accounts.md). Build plans: [docs/plan.md](docs/plan.md), [docs/plan-student-accounts.md](docs/plan-student-accounts.md).

This app owns all data and decides who gets which message and when. **It sends nothing itself**: n8n reads ready-made message jobs from the API below and delivers them by email or WhatsApp. **It never takes money**: a separate payment service reports payments, or an owner presses **Mark as paid**.

## Roles

| Role | Can do |
|---|---|
| ICL admin | Create academies and their owners, switch an academy off, and see each academy's sign-ups, enrolled students and active courses |
| Owner | Everything in their academy: courses, prices, instalment plans, teachers, settings, payments, pausing, and the list of sign-ups who haven't enrolled yet |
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
| `DEMO_PAYMENTS` | Optional, local demos only. `1` shows a "Pay … and enroll (demo — no card needed)" button that pays the first instalment without a card. Ignored when `NODE_ENV=production`; never set it there |

Everyone signs in with email and password (at least 8 characters). Students create their account on their academy's page, `/join/<academy code>`, and must confirm their email (the link works once, for 24 hours) before they can enroll. **Forgot password?** emails a reset link that works once, for 30 minutes. Owners and teachers get a set-password link, valid for 7 days, when they are added. Five wrong passwords in a row lock an account for 15 minutes. Until n8n is connected, these links are shown on screen in development (never in production). Admins' links are never emailed: run `scripts/create-admin.ts` to set an admin's password.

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

Demo payments are on, so a student can enroll without a card. The demo accounts exist only in this local setup (`scripts/demo-data.ts`); the app itself never accepts a password as short as `pass123`.

## Tests

```bash
npm test            # unit and service tests (in-memory Postgres via PGlite)
npm run typecheck
npm run build
npm run test:e2e    # in a browser: a student signs up and enrolls with the demo payment, then the teacher, owner and admin see them; uses the same local setup on port 3100
```

The end-to-end test uses your installed Chrome. Set `PW_CHANNEL=msedge` to use Edge, or `PW_CHANNEL=` with `npx playwright install chromium` to use Playwright's browser.

## API for n8n

All n8n routes need the header `x-icl-key: <N8N_API_KEY>`.

- `GET /api/n8n/outbox?after=<id>&limit=<1-500>` → `{ jobs: [{ id, job }] }`. Messages caused by events: payment requests, welcome messages, owner notices, and account links (confirm email, set password, reset password). Keep the last `id` you processed and pass it as `after`. A job becomes readable about 10 seconds after it is created, so a message never slips behind your cursor.
- `GET /api/n8n/reminders` → `{ jobs: [job] }`. Reminders due in the last 6 hours that have not been recorded as sent: classes, due dates, instalments, nudges to students who signed up but haven't enrolled (2 and 5 days later), the owner's Monday summary. Poll every 15 minutes.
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

`kind` is one of: `payment_request`, `instalment_reminder`, `instalment_overdue`, `welcome`, `class_reminder`, `assignment_reminder`, `enroll_nudge`, `owner_new_paid`, `owner_overdue`, `owner_weekly`, `verify_email`, `set_password`, `password_reset`. The `key` is stable, so use it to avoid sending twice.

## API for the payment service

`POST /api/payments/confirmed` with the header `x-icl-key: <PAYMENTS_API_KEY>` and the body `{ enrollmentId, instalmentNumber, externalRef }` → `200 { alreadyPaid, enrolledNow }`.

It is safe to repeat: a paid instalment or a repeated `externalRef` changes nothing. Paying instalment 1 enrolls the student. An unknown enrollment gives `404`, a bad body `400`. `payment_request` jobs carry `paymentUrl: null` until the payment service supplies links. That is the next integration step, to be agreed with the payment service's owner.
