# Enrollment Automation, Plan 1: Core App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone, multi-academy web app where ICL admins set up academies, owners and teachers manage courses, schedules, leads and instalments, students and guardians go from lead to enrolled, and an HTTP API hands every message that must be sent (events and reminders) to n8n.

**Architecture:** One Next.js app that owns all data and all decisions: who gets which message, when, and through which channel. Framework-free pure modules in `src/domain` hold the rules, `src/services` apply them to the database, and the Next.js routes and pages are thin wrappers. n8n (Plan 2) only reads ready-made message jobs from the API, sends them and reports back.

**Tech Stack:** Next.js 16 (App Router) + React 19 + TypeScript (same versions as the marketing site), PostgreSQL with Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `pg`), PGlite (`@electric-sql/pglite`) for tests, Vitest, Playwright (one end-to-end test), Luxon (time zones), zod (input validation), papaparse (CSV), libphonenumber-js (phone numbers).

**Spec:** `E:\ICLTechnologies\ICLTechnologies\docs\superpowers\specs\2026-12-06-enrollment-automation-design.md`

**Scope of this plan.** The spec splits into three plans, each shippable on its own:
1. **This plan: the core app.** Everything in the spec except sending messages and taking payments. "Mark as paid" is the payment path.
2. **n8n workflows** (later): poll the outbox and reminder endpoints, send email and WhatsApp, report back.
3. **Payment service integration** (later, after the handoff is agreed with the teammate): fill `paymentUrl` in payment messages and point their service at the payment endpoint built here.

## Global Constraints

- **Location.** The app lives in a new git repository at `E:\ICLTechnologies\icl-enroll`, separate from the marketing site.
- **Next.js 16 differs from your training data.** Before writing any route, page, form action or cookie code, read the matching guide in `node_modules/next/dist/docs/01-app/`. Confirmed so far: `middleware.ts` is now `src/proxy.ts`, route and page `params` are a `Promise` that must be awaited, and `cookies()` must be awaited.
- **Every table row except admin users carries `academyId`.** Every service query filters by the actor's academy. No service may take an `academyId` from request input for a non-admin actor.
- **Money is an integer in minor units** (pence, paisa, fils), together with the academy's `currency` (`GBP` | `PKR` | `AED`). No floats anywhere.
- **Times are stored as UTC `timestamptz`.** All-day dates (date of birth, instalment due dates, course start and end) are stored as a `date` in `YYYY-MM-DD`. Local-time rules use the student's `timeZone`, falling back to the academy's `timeZone`.
- **Services take `now: Date` as their last parameter** wherever time matters, defaulting to `new Date()`. Tests always pass it explicitly.
- **Default reminder settings** (spec §7): class `[1440, 60]` minutes before; assignment `[2880]` minutes before, plus 08:00 local on the due date. Instalments: 3 days before, then 1 and 3 days after the due date, at 09:00 local; the owner is told at 7 days overdue. Owner weekly summary: Monday 09:00 academy time.
- **Message channels:** email always. WhatsApp is used only for `class_reminder`, only when the academy has `whatsappEnabled`, and only for a recipient with a phone number.
- **No money moves in this app** (spec §6). Payments are recorded, never taken.
- **Secrets come from env:** `DATABASE_URL`, `APP_URL`, `N8N_API_KEY`, `PAYMENTS_API_KEY`. Keys are compared in constant time.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A payment confirmation that arrives twice, or for an instalment already marked paid by hand.** Expected: no second enrollment, no second welcome or owner message, and a 200 response. Tested in Task 9.
2. **A course whose classes run across the clocks changing** (UK, 28 Mar 2027). Expected: a 7pm class stays at 7pm local, and its reminders follow it. Tested in Task 3.
3. **n8n asks for due reminders twice, or a class is moved after its reminder went out.** Expected: no duplicate for the same session time, and a fresh reminder for the new time. Tested in Task 10.
4. **A teacher, or someone in another academy, uses an ID they shouldn't** (another course, another academy's student, a payment). Expected: not found, and no data leaks. Tested in Tasks 4, 7 and 9.
5. **A student is paused, or an academy is switched off.** Expected: a paused student gets no class reminders and sees no join links, while instalment chasing continues. A switched-off academy gets nothing at all and cannot log in. Tested in Tasks 6, 10 and 13.

---

### Task 1: New repository and test harness

**Files:**
- Create: `E:\ICLTechnologies\icl-enroll\` (a Next.js 16 app with `src/`, TypeScript and the App Router; copy the scripts and versions from the marketing site's `package.json`)
- Create: `vitest.config.ts`, `drizzle.config.ts`, `.env.example` (the four env vars from Global Constraints)
- Create: `docs/spec.md` and `docs/plan.md`, copied from the spec and this plan
- Test: `tests/smoke.test.ts`

**Interfaces:**
- Produces: the npm scripts `test` (`vitest run`), `typecheck` (`tsc --noEmit`), `db:generate` (`drizzle-kit generate`) and `build`.

- [ ] **Step 1:** Scaffold the app, install the libraries from Tech Stack, and add the scripts.
- [ ] **Step 2:** Write `tests/smoke.test.ts`: `expect(1 + 1).toBe(2)`.
- [ ] **Step 3:** Run `npm test` and `npm run typecheck`. Expected: 1 passed, no type errors.
- [ ] **Step 4:** `git init`, then commit with the message "chore: scaffold icl-enroll app".

### Task 2: Database schema, test database and fixtures

**Files:**
- Create: `src/db/schema.ts`, `src/db/client.ts`, `drizzle/` (generated migrations)
- Create: `tests/helpers/test-db.ts`, `tests/helpers/fixtures.ts`
- Test: `tests/db/schema.test.ts`

**Interfaces:**
- Produces:
  - `type Db`: a Drizzle Postgres database type that both `drizzle-orm/node-postgres` and `drizzle-orm/pglite` satisfy (`PgDatabase<PgQueryResultHKT, typeof schema>`).
  - `getDb(): Db`, from `src/db/client.ts`.
  - `createTestDb(): Promise<Db>`: a fresh PGlite database with every migration applied.
  - `seedAcademy(db, overrides?): Promise<{ academy, admin: Actor, owner: Actor, teacher: Actor, otherTeacher: Actor, course, otherAcademy, otherOwner: Actor }>`. It inserts directly through the schema: academy "Bright Tutors" (slug `bright`, `Europe/London`, `GBP`, `GB`), course "GCSE Maths" (price 30000, plan `{ kind: 'equal', count: 3 }`, `teacher` assigned to it), a second academy "Other Academy" (slug `other`, `Asia/Karachi`, `PKR`, `PK`) with its own owner.
  - `type Actor = { userId: string; role: Role; academyId: string | null; studentId: string | null }`, exported from `src/domain/permissions.ts` (create that file here with just the types).
  - `type Role = 'admin' | 'owner' | 'teacher' | 'student'`.

**Tables** (all ids are `uuid` defaulting to random; all have `createdAt`):

| Table | Columns |
|---|---|
| `academies` | name, slug (unique), timeZone, currency, country (`GB`/`PK`/`AE`), active (bool, default true), whatsappEnabled (bool, default false), classRemindersTo (`'student_and_guardians'` default, or `'guardians_only'`), termsUrl (nullable) |
| `users` | academyId (nullable, null only for admins), role, name, email (nullable), studentId (nullable, fk), unique(academyId, email) |
| `courses` | academyId, name, priceMinor (int), startDate, endDate, seatLimit (nullable int), paymentPlan (jsonb `PaymentPlan`), reminderSettings (jsonb, nullable; null means the defaults), active (bool) |
| `course_teachers` | courseId, userId (composite primary key) |
| `class_sessions` | academyId, courseId, startsAt (timestamptz), durationMinutes, joinUrl, cancelled (bool), seriesId (nullable uuid) |
| `assignments` | academyId, courseId, title, dueAt (timestamptz), submitUrl (nullable) |
| `students` | academyId, name, dateOfBirth (date, nullable), email (nullable), phone (nullable, E.164), timeZone (nullable) |
| `guardians` | academyId, studentId, name, email (not null), phone (nullable, E.164), relationship |
| `enrollments` | academyId, courseId (nullable until details), studentId (nullable until details), state, paused (bool), source (`'manual'`/`'import'`/`'public_link'`), leadName, leadEmail, leadPhone, formTokenHash (unique), formTokenExpiresAt, confirmedAt, enrolledAt |
| `instalments` | academyId, enrollmentId, number (1-based), amountMinor, dueDate (date), status (`'due'`/`'paid'`/`'waived'`), paidAt, externalRef (nullable, unique), markedByUserId (nullable); unique(enrollmentId, number) |
| `consents` | academyId, enrollmentId, agreedByName, agreedByRole (`'student'`/`'guardian'`), termsUrl, agreedAt, ip |
| `outbox` | id (bigserial), academyId, key (unique), job (jsonb `MessageJob`) |
| `message_log` | academyId, key, channel, status (`'sent'`/`'failed'`), at; unique(key, channel) |
| `login_tokens` | userId, tokenHash (unique), expiresAt, usedAt |
| `sessions` | userId, tokenHash (unique), expiresAt |

- [ ] **Step 1: Write the failing tests**

```ts
test('migrations apply and seedAcademy creates two separate academies', async () => {
  const db = await createTestDb();
  const s = await seedAcademy(db);
  expect(s.academy.slug).toBe('bright');
  expect(s.otherAcademy.id).not.toBe(s.academy.id);
  expect(s.admin.academyId).toBeNull();
});
test('an instalment number is unique within an enrollment', async () => { /* insert two instalments with number 1 for the same enrollment → rejects */ });
test('outbox key is unique', async () => { /* insert the same key twice → rejects */ });
```

- [ ] **Step 2:** Run `npx vitest run tests/db`. Expected: FAIL (the modules don't exist yet).
- [ ] **Step 3:** Write the schema, run `npm run db:generate`, then write the client, `createTestDb` and `seedAcademy`.
- [ ] **Step 4:** Run `npx vitest run tests/db`. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: database schema and test fixtures".

### Task 3: Time, money and contact rules (pure)

**Files:**
- Create: `src/domain/instalments.ts`, `src/domain/recurrence.ts`, `src/domain/people.ts`
- Test: `tests/domain/instalments.test.ts`, `tests/domain/recurrence.test.ts`, `tests/domain/people.test.ts`

**Interfaces:**
- Produces:
  - `type PaymentPlan = { kind: 'equal'; count: number } | { kind: 'deposit_monthly'; depositMinor: number; monthlyCount: number }`
  - `generateInstalments(plan: PaymentPlan, totalMinor: number, firstDueDate: string): { number: number; amountMinor: number; dueDate: string }[]`. Any rounding remainder goes on the last instalment. Instalment *i* is due `firstDueDate` + *i* months, always counted from the first date and clamped to the month's end. Throws `InvalidPlanError` if count < 1 or the deposit is ≥ the total.
  - `instalmentStatus(inst: { status: 'due'|'paid'|'waived'; dueDate: string }, today: string): { state: 'due'|'overdue'|'paid'|'waived'; daysOverdue: number }`
  - `type RecurrenceRule = { weekdays: number[] /* 1=Mon … 7=Sun */; localTime: string /* HH:mm */; timeZone: string; fromDate: string; toDate: string }`
  - `expandRecurrence(rule: RecurrenceRule): Date[]`: sorted UTC instants, inclusive of both dates. Throws `InvalidRecurrenceError` if `toDate < fromDate`, no weekdays are given, or the result would exceed 200 sessions.
  - `ageOn(dateOfBirth: string, today: string): number`
  - `normalizePhone(raw: string, defaultCountry: 'GB'|'PK'|'AE'): string | null`: E.164, or null if invalid.
  - `todayIn(timeZone: string, now: Date): string`: `YYYY-MM-DD`.

- [ ] **Step 1: Write the failing tests**

```ts
expect(generateInstalments({ kind: 'equal', count: 3 }, 10000, '2027-01-15').map(i => i.amountMinor)).toEqual([3333, 3333, 3334]);
expect(generateInstalments({ kind: 'equal', count: 3 }, 10000, '2027-01-31').map(i => i.dueDate)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
expect(generateInstalments({ kind: 'deposit_monthly', depositMinor: 6000, monthlyCount: 3 }, 30000, '2027-01-10')
  .map(i => [i.amountMinor, i.dueDate])).toEqual([[6000,'2027-01-10'],[8000,'2027-02-10'],[8000,'2027-03-10'],[8000,'2027-04-10']]);
expect(() => generateInstalments({ kind: 'deposit_monthly', depositMinor: 30000, monthlyCount: 2 }, 30000, '2027-01-10')).toThrow(InvalidPlanError);
expect(instalmentStatus({ status: 'due', dueDate: '2027-02-10' }, '2027-02-17')).toEqual({ state: 'overdue', daysOverdue: 7 });
expect(instalmentStatus({ status: 'due', dueDate: '2027-02-10' }, '2027-02-10')).toEqual({ state: 'due', daysOverdue: 0 });

// clocks change in the UK on 28 Mar 2027: 7pm local stays 7pm local
expect(expandRecurrence({ weekdays: [2, 4], localTime: '19:00', timeZone: 'Europe/London', fromDate: '2027-03-23', toDate: '2027-04-01' })
  .map(d => d.toISOString())).toEqual(['2027-03-23T19:00:00.000Z','2027-03-25T19:00:00.000Z','2027-03-30T18:00:00.000Z','2027-04-01T18:00:00.000Z']);
expect(() => expandRecurrence({ weekdays: [1], localTime: '10:00', timeZone: 'Asia/Karachi', fromDate: '2027-02-01', toDate: '2027-01-01' })).toThrow(InvalidRecurrenceError);

expect(ageOn('2009-03-10', '2027-03-09')).toBe(17);
expect(ageOn('2009-03-10', '2027-03-10')).toBe(18);
expect(normalizePhone('0300 1234567', 'PK')).toBe('+923001234567');
expect(normalizePhone('07700 900123', 'GB')).toBe('+447700900123');
expect(normalizePhone('12', 'AE')).toBeNull();
expect(todayIn('Asia/Karachi', new Date('2027-01-01T20:00:00Z'))).toBe('2027-01-02');
```

- [ ] **Step 2:** Run `npx vitest run tests/domain`. Expected: FAIL.
- [ ] **Step 3:** Implement the functions with Luxon and libphonenumber-js.
- [ ] **Step 4:** Run `npx vitest run tests/domain`. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: instalment, recurrence and contact rules".

### Task 4: Permissions and enrollment lifecycle (pure)

**Files:**
- Modify: `src/domain/permissions.ts`
- Create: `src/domain/lifecycle.ts`
- Test: `tests/domain/permissions.test.ts`, `tests/domain/lifecycle.test.ts`

**Interfaces:**
- Consumes: `Actor` and `Role` (Task 2).
- Produces:
  - `type Action = 'academy.manage' | 'course.write' | 'course.read' | 'teacher.invite' | 'lead.create' | 'student.read' | 'payments.view' | 'payments.mark' | 'student.pause' | 'academy.settings'`
  - `can(actor: Actor, action: Action, ctx: { academyId: string; courseTeacherIds?: string[] }): boolean`. The rules:
    - **Admin:** everything.
    - **Another academy:** always false.
    - **Owner:** everything except `academy.manage`.
    - **Teacher:** `course.read` and `lead.create` always; `course.write` and `student.read` only when `courseTeacherIds` includes `actor.userId`.
    - **Student:** nothing on this list.
  - `type EnrollmentState = 'lead' | 'details_submitted' | 'confirmed' | 'paid' | 'enrolled'`
  - `nextState(state: EnrollmentState, event: 'submit_details' | 'confirm' | 'first_payment' | 'enroll'): EnrollmentState`. Throws `InvalidTransitionError` for anything except lead→details_submitted, details_submitted→details_submitted (resubmitting), details_submitted→confirmed, confirmed→paid and paid→enrolled.

- [ ] **Step 1: Write the failing tests:**
  - A table-driven test over every role × action, including a teacher acting on a course they don't teach, and an owner acting with `ctx.academyId` from another academy (all false).
  - `nextState('confirmed','first_payment') === 'paid'`.
  - `nextState('lead','confirm')` throws `InvalidTransitionError`.
  - `nextState('enrolled','first_payment')` throws.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement `can` and `nextState`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: permissions and enrollment lifecycle".

### Task 5: Message routing (pure) and outbox

**Files:**
- Create: `src/domain/messages.ts`, `src/services/outbox.ts`
- Test: `tests/domain/messages.test.ts`, `tests/services/outbox.test.ts`

**Interfaces:**
- Consumes: `ageOn` (Task 3), `Db` (Task 2).
- Produces:
  - `type MessageKind = 'details_link' | 'payment_request' | 'instalment_reminder' | 'instalment_overdue' | 'welcome' | 'class_reminder' | 'assignment_reminder' | 'owner_new_paid' | 'owner_overdue' | 'owner_weekly' | 'login_link'`
  - `type Recipient = { name: string; role: 'student' | 'guardian' | 'owner' | 'lead' | 'user'; email: string | null; phone: string | null }`
  - `type MessageJob = { key: string; kind: MessageKind; academyId: string; sendAt: string; to: Recipient[]; channels: ('email' | 'whatsapp')[]; data: Record<string, string | number | null> }`
  - `recipientsFor(kind: MessageKind, ctx: { student: { name; email; phone; dateOfBirth }; guardians: Recipient[]; classRemindersTo: 'student_and_guardians' | 'guardians_only'; today: string }): Recipient[]`. Follow the routing table in spec §3:
    - Payment and form messages go to the guardians, plus the student if they are 18 or over.
    - `welcome` goes to both.
    - Class and assignment reminders go to the student plus the guardians, or to the guardians only if the academy setting says so.
    - A student with no email and no phone is left out.
  - `channelsFor(kind: MessageKind, academy: { whatsappEnabled: boolean }): ('email' | 'whatsapp')[]`
  - `enqueue(tx: Db, job: MessageJob): Promise<void>`: inserts into `outbox` and ignores a duplicate key.
  - `readOutbox(db: Db, afterId: number, limit: number): Promise<{ id: number; job: MessageJob }[]>`: skips academies that are switched off.

- [ ] **Step 1: Write the failing tests**

```ts
const guardian = { name: 'Sara Khan', role: 'guardian', email: 'sara@example.com', phone: '+923001234567' } as const;
const child = { name: 'Ali Khan', email: null, phone: null, dateOfBirth: '2014-05-01' };
expect(recipientsFor('payment_request', { student: child, guardians: [guardian], classRemindersTo: 'student_and_guardians', today: '2027-01-10' })).toEqual([guardian]);
expect(recipientsFor('class_reminder', { student: { ...child, email: 'ali@example.com' }, guardians: [guardian], classRemindersTo: 'guardians_only', today: '2027-01-10' }).map(r => r.role)).toEqual(['guardian']);
expect(recipientsFor('payment_request', { student: { name: 'Adult', email: 'a@example.com', phone: null, dateOfBirth: '2000-01-01' }, guardians: [], classRemindersTo: 'student_and_guardians', today: '2027-01-10' }).map(r => r.role)).toEqual(['student']);
expect(channelsFor('class_reminder', { whatsappEnabled: true })).toEqual(['email', 'whatsapp']);
expect(channelsFor('assignment_reminder', { whatsappEnabled: true })).toEqual(['email']);
// outbox: enqueue the same key twice → readOutbox returns one job; a job for a switched-off academy is not returned
```

- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the routing, channels and outbox.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: message routing and outbox".

### Task 6: Academies, sign-in links and sessions

**Files:**
- Create: `src/services/academies.ts`, `src/services/auth.ts`, `scripts/create-admin.ts`
- Test: `tests/services/academies.test.ts`, `tests/services/auth.test.ts`

**Interfaces:**
- Consumes: `can` (Task 4), `enqueue` (Task 5).
- Produces:
  - `createAcademy(db, actor, input: { name; slug; timeZone; currency; country; ownerName; ownerEmail }): Promise<{ academyId: string; ownerUserId: string }>`. Admin only; anyone else gets `ForbiddenError`.
  - `setAcademyActive(db, actor, academyId: string, active: boolean): Promise<void>`. Admin only.
  - `updateAcademySettings(db, actor, academyId, patch: { whatsappEnabled?: boolean; classRemindersTo?: 'student_and_guardians' | 'guardians_only'; termsUrl?: string | null }): Promise<void>`. Admin, or the owner of that academy.
  - `requestLoginLink(db, academySlug: string | null, email: string, now?): Promise<{ devLinks: string[] }>`. This is passwordless sign-in for every role:
    - It finds staff users by email in that academy, and student users whose own email *or* a guardian's email matches.
    - For each match it creates a 15-minute token and enqueues a `login_link` job (key `login:{tokenId}`).
    - It returns the links only when `NODE_ENV !== 'production'`.
    - It always behaves the same whether or not anything matched.
  - `consumeLoginLink(db, token: string, now?): Promise<{ sessionToken: string } | null>`. The token is single-use; the session lasts 30 days.
  - `getActor(db, sessionToken: string, now?): Promise<Actor | null>`. Returns null when the session has expired or the user's academy is switched off.
  - `ForbiddenError`, `NotFoundError`, and `ValidationError` (with a `code: string`), from `src/services/errors.ts`.
  - The script `npx tsx scripts/create-admin.ts <name> <email>` prints a login link.

- [ ] **Step 1: Write the failing tests:**
  - A teacher calling `createAcademy` throws `ForbiddenError`.
  - A login link can be used once, and a second use returns null.
  - Using it after 16 minutes returns null.
  - **(Review Focus 5)** After `setAcademyActive(false)`, `getActor` returns null for that academy's owner, but still returns the admin.
  - A guardian's email finds the student user, and with two children it finds two.
  - An unknown email returns `{ devLinks: [] }` and creates no outbox job.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Tokens are 32 random bytes in base64url, and only their SHA-256 hash is stored.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: academies and passwordless sign-in".

### Task 7: Courses, teachers, schedules and assignments

**Files:**
- Create: `src/services/courses.ts`, `src/services/schedule.ts`
- Test: `tests/services/courses.test.ts`, `tests/services/schedule.test.ts`

**Interfaces:**
- Consumes: `can` (Task 4), `expandRecurrence` and `generateInstalments` (Task 3, used here only to validate the plan).
- Produces:
  - `inviteTeacher(db, actor, input: { name; email }): Promise<{ userId: string }>`. Enqueues a `login_link`.
  - `createCourse(db, actor, input: { name; priceMinor; startDate; endDate; seatLimit?: number; paymentPlan: PaymentPlan; teacherIds: string[]; reminderSettings?: ReminderSettings }): Promise<{ courseId: string }>`
  - `updateCourse(db, actor, courseId, patch): Promise<void>`
  - `listCourses(db, actor): Promise<CourseRow[]>`
  - `type ReminderSettings = { classMinutesBefore: number[]; assignmentMinutesBefore: number[]; assignmentMorningOf: boolean }`
  - `DEFAULT_REMINDERS: ReminderSettings = { classMinutesBefore: [1440, 60], assignmentMinutesBefore: [2880], assignmentMorningOf: true }`
  - `addSessionSeries(db, actor, courseId, rule: Omit<RecurrenceRule, 'timeZone'> & { durationMinutes: number; joinUrl: string }): Promise<{ seriesId: string; count: number }>`. Uses the academy's time zone.
  - `addSession(db, actor, courseId, input: { startsAt: Date; durationMinutes; joinUrl }): Promise<{ sessionId: string }>`
  - `moveSession(db, actor, sessionId, startsAt: Date): Promise<void>`
  - `cancelSession(db, actor, sessionId): Promise<void>`
  - `addAssignment(db, actor, courseId, input: { title; dueAt: Date; submitUrl?: string }): Promise<{ assignmentId: string }>`
  - `listSchedule(db, actor, courseId): Promise<{ sessions; assignments }>`
  - A course or session in another academy, or one the actor may not read, throws `NotFoundError`, never `ForbiddenError`, so its existence doesn't leak.

- [ ] **Step 1: Write the failing tests:**
  - The owner creates a course with an invalid plan, and it throws `InvalidPlanError`.
  - **(Review Focus 4)** A teacher adding a session to a course they don't teach throws `NotFoundError`.
  - **(Review Focus 4)** The other academy's owner gets `NotFoundError` for this course.
  - `addSessionSeries` with Tue/Thu 19:00 from 2027-03-23 to 2027-04-01 stores 4 sessions sharing a `seriesId`.
  - `cancelSession` sets `cancelled` and leaves the rest of the series untouched.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: courses, teachers and schedules".

### Task 8: Leads, the details form and confirmation

**Files:**
- Create: `src/services/leads.ts`, `src/domain/csv.ts`
- Test: `tests/services/leads.test.ts`, `tests/domain/csv.test.ts`

**Interfaces:**
- Consumes: `nextState` (Task 4), `normalizePhone`, `ageOn`, `todayIn` and `generateInstalments` (Task 3), `recipientsFor`, `channelsFor` and `enqueue` (Task 5).
- Produces:
  - `parseLeadsCsv(text: string, defaultCountry): { rows: { name: string; email: string | null; phone: string | null }[]; errors: { line: number; message: string }[] }`. Needs a header row with `name`, `email` and `phone` in any order and any case. A row needs a name plus an email or a valid phone.
  - `createLead(db, actor: Actor | null, academyId: string, input: { name; email?; phone? }, source: 'manual' | 'import' | 'public_link', now?): Promise<{ enrollmentId: string; formUrl: string }>`
    - It creates a 30-day form token and enqueues `details_link` (key `lead:{enrollmentId}:details_link`), addressed to the lead's own contact (`role: 'lead'`).
    - `actor` is null only for `public_link`, where the academy comes from the public URL.
  - `importLeads(db, actor, csvText: string, now?): Promise<{ created: number; errors: { line: number; message: string }[] }>`
  - `getForm(db, token: string, now?): Promise<{ academy; courses; lead; state } | null>`. Returns only active courses.
  - `type DetailsInput = { courseId: string; filledBy: 'student' | 'guardian'; student: { name; dateOfBirth; email?; phone?; timeZone? }; guardians: { name; email; phone?; relationship }[] }`, validated with zod. At most 2 guardians.
  - `submitDetails(db, token, input: DetailsInput, now?): Promise<void>`
    - It throws `ValidationError` with code `'guardian_required'` if the student is under 18 in the academy's time zone and has no guardian.
    - It throws `'course_full'` when the course's paid-plus-enrolled count has reached `seatLimit`.
    - It creates or updates the student and guardians. A student already in this academy with the same name and date of birth, and a matching student or guardian email, is reused, so one person keeps one login across courses.
  - `confirmEnrollment(db, token, input: { agreedByName; agreedByRole: 'student' | 'guardian'; ip: string }, now?): Promise<void>`. It does all of this in one transaction:
    - Records the consent, with the academy's `termsUrl`.
    - Moves the enrollment to `confirmed`.
    - Generates the instalments from `todayIn(academy.timeZone)`.
    - Enqueues `payment_request` (key `enr:{id}:payment_request`), with data `{ amountMinor, currency, dueDate, paymentUrl: null }`.
    - It checks the seat limit again.

- [ ] **Step 1: Write the failing tests:**
  - A CSV with a quoted comma in the name, one row with no contact and a header in mixed case gives 2 rows and 1 error naming line 3.
  - Submitting a 12-year-old with no guardian throws `guardian_required`.
  - The same student with a guardian works, and resubmitting stays `details_submitted`.
  - Confirming creates 3 instalments for 30000 in equal thirds, one consent row and one `payment_request` job addressed to the guardian only.
  - Confirming with an expired token throws `NotFoundError`.
  - Confirming twice throws `InvalidTransitionError` and leaves no extra instalments.
  - With `seatLimit` 1 and one enrolled student, the next `submitDetails` throws `course_full`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: leads, details form and confirmation".

### Task 9: Payments, pausing and the student list

**Files:**
- Create: `src/services/payments.ts`, `src/services/students.ts`
- Test: `tests/services/payments.test.ts`, `tests/services/students.test.ts`

**Interfaces:**
- Consumes: `can` and `nextState` (Task 4), `instalmentStatus` (Task 3), `enqueue` (Task 5).
- Produces:
  - `recordInstalmentPayment(db, by: Actor | 'payment_service', input: { enrollmentId: string; number: number; externalRef?: string }, now?): Promise<{ alreadyPaid: boolean; enrolledNow: boolean }>`. In one transaction:
    - An instalment that is already paid, or a repeated `externalRef`, returns `alreadyPaid: true` and changes nothing.
    - For instalment 1 on a confirmed enrollment it moves the state confirmed → paid → enrolled, creates the student user (role `student`, `studentId` set) if that student has none yet and enqueues `welcome` (key `enr:{id}:welcome`) and `owner_new_paid` (key `enr:{id}:owner_new_paid`).
    - An `Actor` needs `payments.mark`.
  - `waiveInstalment(db, actor, enrollmentId, number): Promise<void>`. Needs `payments.mark`.
  - `setPaused(db, actor, enrollmentId, paused: boolean): Promise<void>`. Needs `student.pause`.
  - `listStudents(db, actor, filter: { courseId?: string }, now?): Promise<StudentRow[]>`
    - `type StudentRow = { enrollmentId; studentName; courseName; state; paused; needsAttention: boolean; instalments?: { number; amountMinor; dueDate; state; daysOverdue }[] }`
    - A teacher sees only the courses they teach, and `instalments` is left out entirely for them.
    - `needsAttention` is true for:
      - a lead with no details after 7 days,
      - a confirmed enrollment unpaid after 7 days,
      - any instalment 7 or more days overdue.

- [ ] **Step 1: Write the failing tests:**
  - **(Review Focus 1)** Paying instalment 1 by hand and then via `'payment_service'` with an `externalRef` gives `alreadyPaid: true` on the second call, one `welcome` job and one student user.
  - **(Review Focus 1)** The same `externalRef` sent twice is a no-op.
  - Paying instalment 2 before instalment 1 is allowed and does not enroll.
  - A teacher calling `recordInstalmentPayment` throws `ForbiddenError`.
  - A teacher's `listStudents` has no `instalments` key.
  - **(Review Focus 4)** The other academy's owner passing this academy's `enrollmentId` gets `NotFoundError`.
  - `needsAttention` is true at 7 days overdue and false at 6.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: payments, pausing and student list".

### Task 10: Due reminders

**Files:**
- Create: `src/domain/reminders.ts`, `src/services/reminders.ts`
- Test: `tests/domain/reminders.test.ts`, `tests/services/reminders.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_REMINDERS` (Task 7), `recipientsFor` and `channelsFor` (Task 5), `instalmentStatus` and `todayIn` (Task 3).
- Produces:
  - `classReminderTimes(startsAt: Date, minutesBefore: number[]): { code: string; sendAt: Date }[]`. The code is `m{minutes}`.
  - `assignmentReminderTimes(dueAt: Date, minutesBefore: number[], morningOf: boolean, timeZone: string): { code; sendAt }[]`. "morning" is 08:00 local on the due date, and is skipped when that is not before `dueAt`.
  - `instalmentReminderTimes(dueDate: string, timeZone: string): { code: 'pre3d' | 'post1d' | 'post3d' | 'owner7d'; sendAt: Date }[]`. Each is at 09:00 local.
  - `weeklySummaryAt(weekOf: Date, timeZone: string): { isoWeek: string; sendAt: Date }`. Monday 09:00 local.
  - `leadNudgeTimes(createdAt: Date, timeZone: string): { code: 'nudge2d' | 'nudge5d'; sendAt: Date }[]`
  - `dueReminderJobs(db, now: Date, lookbackHours = 6): Promise<MessageJob[]>`. Returns every job with `now − lookback ≤ sendAt ≤ now` whose key has no `sent` row in `message_log`, for active academies only:
    - **Lead nudges** (spec §4): `details_link` for enrollments still in state `lead`, at 09:00 academy time 2 and 5 days after creation, with key `lead:{enrollmentId}:nudge2d` / `nudge5d`, addressed to the lead.
    - Class and assignment offsets come from `course.reminderSettings ?? DEFAULT_REMINDERS`.
    - **Class reminders:** for enrolled, unpaused enrollments and non-cancelled sessions, with key `class:{sessionId}:{startsAtISO}:{enrollmentId}:{code}` and data `{ courseName, startsAt, joinUrl }`.
    - **Assignment reminders:** for enrolled enrollments, with key `assign:{assignmentId}:{dueAtISO}:{enrollmentId}:{code}`.
    - **Instalment reminders:** `instalment_reminder` (pre3d) and `instalment_overdue` (post1d, post3d) for status `due` only, whether paused or not, with key `inst:{instalmentId}:{code}`. `owner_overdue` (owner7d) uses key `owner_overdue:{instalmentId}`.
    - **Weekly summary:** `owner_weekly`, with key `weekly:{academyId}:{isoWeek}` and data containing counts of new leads, newly enrolled, overdue instalments and sessions in the next 7 days.
  - `recordSent(db, input: { key: string; channel: 'email' | 'whatsapp'; status: 'sent' | 'failed' }, now?): Promise<void>`. Upserts on (key, channel).

- [ ] **Step 1: Write the failing tests:**
  - `classReminderTimes(new Date('2027-03-30T18:00:00Z'), [1440, 60])` gives sendAt `2027-03-29T18:00Z` and `2027-03-30T17:00Z`.
  - An assignment due at 07:00 London time has no `morning` reminder.
  - `instalmentReminderTimes('2027-02-10','Asia/Karachi')` gives pre3d at `2027-02-07T04:00:00Z`.
  - **(Review Focus 3)** Calling `dueReminderJobs` twice returns the same keys, and after `recordSent` for one key it is gone.
  - **(Review Focus 3)** Moving a session after its 24h reminder was recorded as sent produces a new class-reminder key.
  - **(Review Focus 5)** A paused enrollment gets no class reminder but does get `instalment_overdue`.
  - **(Review Focus 5)** A switched-off academy gets nothing.
  - A lead created 2 days ago gets `nudge2d`; once its details are submitted it gets no nudges.
  - A paid instalment gets no reminders.
  - A cancelled session gets none.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: due reminder jobs".

### Task 11: HTTP API for n8n and the payment service

**Files:**
- Create: `src/app/api/n8n/outbox/route.ts`, `src/app/api/n8n/reminders/route.ts`, `src/app/api/n8n/sent/route.ts`, `src/app/api/payments/confirmed/route.ts`, `src/lib/api-key.ts`
- Test: `tests/api/routes.test.ts` (calls the exported handlers directly with `Request` objects and a test database injected through a `getDb` override)

**Interfaces:**
- Consumes: `readOutbox` (Task 5), `dueReminderJobs` and `recordSent` (Task 10), `recordInstalmentPayment` (Task 9).
- Produces:
  - `GET /api/n8n/outbox?after=<id>&limit=<1-500, default 100>` → `{ jobs: { id: number; job: MessageJob }[] }`. Requires the header `x-icl-key: N8N_API_KEY`.
  - `GET /api/n8n/reminders` → `{ jobs: MessageJob[] }`. Requires `N8N_API_KEY`.
  - `POST /api/n8n/sent` with body `{ key, channel, status }` → `204`. Requires `N8N_API_KEY`.
  - `POST /api/payments/confirmed` with body `{ enrollmentId, instalmentNumber, externalRef }` → `200 { alreadyPaid, enrolledNow }`. Requires the header `x-icl-key: PAYMENTS_API_KEY`. An unknown enrollment gives 404.
  - `checkApiKey(request: Request, expected: string): boolean`. Constant-time comparison.
  - A missing or wrong key gives 401. A body that fails zod validation gives 400.

- [ ] **Step 1: Write the failing tests:**
  - Each route returns 401 without the key.
  - Each route returns 401 with the other service's key.
  - `/api/payments/confirmed` called twice returns `alreadyPaid: true` the second time.
  - `/api/n8n/sent` with `channel: 'sms'` returns 400.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the handlers. Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "feat: API for n8n and payment service".

### Task 12: Staff screens: sign-in, admin, courses and schedule

**Files:**
- Create: `src/proxy.ts` (redirect pages under `/app` and `/admin` to sign-in when there is no session), `src/lib/actor.ts` (`requireActor(): Promise<Actor>`, which reads the `sid` cookie and calls `getActor`)
- Create: `src/app/login/page.tsx` (with an optional `?academy=slug`), `src/app/login/verify/page.tsx`
- Create: `src/app/admin/page.tsx` (academy list, create academy, on/off switch)
- Create: `src/app/app/page.tsx` (dashboard: courses and "needs attention" count)
- Create: `src/app/app/courses/new/page.tsx`, `src/app/app/courses/[courseId]/page.tsx` (details, teachers, sessions with "add repeating classes", move and cancel, assignments)
- Create: `src/app/app/settings/page.tsx` (WhatsApp switch, class reminder recipients, terms URL; owner only), `src/app/app/teachers/page.tsx` (invite; owner only)
- Test: run `npm run build` and `npm run typecheck`. Behaviour is covered by the service tests and Task 14.

**Interfaces:**
- Consumes: the services from Tasks 6 and 7.
- Produces: `requireActor()`.
- **Every page and form action** calls `requireActor()` and passes the actor to a service. Pages contain no query or permission logic of their own. Service errors map to Next's `notFound()` and `forbidden()`.

- [ ] **Step 1:** Read the Next 16 guides for `proxy`, `page`, `forbidden`, forms and server actions, and `cookies`.
- [ ] **Step 2:** Build the pages.
- [ ] **Step 3:** Run `npm run typecheck && npm run build`. Expected: both succeed.
- [ ] **Step 4:** Commit: "feat: staff sign-in, admin, courses and schedule screens".

### Task 13: Students, leads and payments screens; public and student screens

**Files:**
- Create: `src/app/app/students/page.tsx` (`listStudents` with a course filter and a needs-attention filter. Owners see instalments with **Mark as paid**, **Waive** and **Pause/Resume** actions; teachers see status only.)
- Create: `src/app/app/leads/page.tsx` (add one lead, paste or upload a CSV and show the line errors, copy the academy's public signup link)
- Create: `src/app/join/[slug]/page.tsx` (public signup: name, email or phone, then `createLead(..., 'public_link')` and a redirect to the form)
- Create: `src/app/f/[token]/page.tsx` (details form: "I am the student / a parent or guardian", course choice, student fields, up to 2 guardians, with the guardian fields required when the date of birth means under 18), `src/app/f/[token]/confirm/page.tsx` (summary, instalment schedule, terms link, consent checkbox and name)
- Create: `src/app/me/page.tsx` (the student's courses, the next 14 days of classes and due dates; join links hidden with a "Paused, please contact your academy" note when paused)
- Create: `src/services/student-view.ts` with `getStudentHome(db, actor, now?): Promise<{ courses: { courseName; paused; sessions: { startsAt; joinUrl: string | null }[]; assignments: { title; dueAt; submitUrl }[] }[] }>`
- Test: `tests/services/student-view.test.ts`

**Interfaces:**
- Consumes: Tasks 6, 8 and 9, and `requireActor` (Task 12).

- [ ] **Step 1: Write the failing test.** **(Review Focus 5)** `getStudentHome` for a paused enrollment returns sessions with `joinUrl: null`. A student actor sees only their own enrollments, never a sibling's.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement `getStudentHome`, then build the pages.
- [ ] **Step 4:** Run `npm test && npm run typecheck && npm run build`. Expected: everything passes.
- [ ] **Step 5:** Commit: "feat: student, lead, payment and public screens".

### Task 14: End-to-end golden path and README

**Files:**
- Create: `playwright.config.ts` (starts `next dev` against a throwaway Postgres given by `E2E_DATABASE_URL`), `tests/e2e/golden-path.spec.ts`, `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the test.** It walks the golden path:
  1. The admin creates "Bright Tutors" and signs in as its owner, using the dev link shown on screen.
  2. The owner creates "GCSE Maths" for £300 in 3 instalments and adds repeating Tue/Thu 19:00 classes.
  3. The owner adds a lead.
  4. The test opens the lead's form link (read from the outbox), submits a 12-year-old student with a guardian, and confirms with consent.
  5. The owner presses **Mark as paid** on instalment 1.
  6. The test asserts the student shows as enrolled, signs in as the student via the guardian's email, and asserts `/me` lists the next class with a join link.
- [ ] **Step 2:** Run `npx playwright test`. Expected: PASS.
- [ ] **Step 3:** Write a README covering setup, env vars, `create-admin`, running tests, and the API contract for n8n and the payment service (copy the endpoint list from Task 11).
- [ ] **Step 4:** Run the full suite with `npm test && npm run typecheck && npm run build && npx playwright test`. Expected: everything passes.
- [ ] **Step 5:** Commit: "test: end-to-end golden path; docs: README".
