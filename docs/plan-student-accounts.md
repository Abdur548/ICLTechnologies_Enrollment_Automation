# Student Accounts (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace link sign-in and staff-entered leads with email + password accounts, student self sign-up, in-account enrollment (ending in a demo payment locally, or "Confirm enrollment" + owner's Mark as paid), a student dashboard, the student showing up on the teacher/owner/admin sides, and four demo accounts.

**Architecture:** Same app (`E:\ICLTechnologies\icl-enroll`, branch `core-app`). Services stay the only place rules live; pages call services. Passwords use Node's built-in `scrypt`. One-time links (verify email, set password, reset password) reuse the `login_tokens` table with a `purpose` column. Enrollment is created already `confirmed` by the signed-in student; the first instalment is paid by the demo button (dev only) or marked by the owner. Parents/guardians, leads tools, CSV import and form links are removed from code; their tables/columns that hold data are kept where noted.

**Tech Stack:** Next.js 16.5 App Router, Drizzle ORM + Postgres (PGlite in tests), zod 4, Luxon, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-07-student-accounts-design.md` (with `2026-12-07-stripe-payments-design.md` and `2026-12-06-enrollment-automation-design.md` for context). Part 1 only — no Stripe code.

## Global Constraints

- Next.js 16.5: proxy is `src/proxy.ts`; `params`/`searchParams` are Promises; `cookies()`/`headers()` are async; `forbidden()` is not used (pages use `notFound()`/redirects). Read `node_modules/next/dist/docs/` before writing route code.
- Migrations come from `npx drizzle-kit generate` after editing `src/db/schema.ts`; never hand-edit generated SQL except to add a data step the generator cannot express.
- No new runtime dependencies. Passwords: `node:crypto` `scrypt` + `timingSafeEqual`.
- Emails are stored trimmed and lower-cased; every email lookup lower-cases its input.
- Passwords: sign-up and reset need at least 8 characters. Demo accounts use `pass123` and are created only by the demo seed.
- One-time links: verify email 24 h, password reset 30 min, set password (staff invite) 7 days; each works once; only a SHA-256 hash is stored.
- Sign-in lock: 5 wrong passwords in a row → locked for 15 minutes; success resets the count.
- Demo payments only when `DEMO_PAYMENTS=1` **and** `NODE_ENV !== "production"`.
- Demo accounts (all `pass123`): admin `tabish@gmail.com`, owner `nizami@gmail.com`, teacher `hadi@gmail.com`, student `sma@gmail.com` (verified, not enrolled). Demo academy: "ICL Demo Academy", code `demo`, GB/GBP/Europe/London.
- No parent/guardian data is collected or used; every student message goes to the student.
- Money stays in integer minor units. Multi-tenancy: everything acts within the actor's academy; another academy's resource is NotFound.
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Email case and spaces** — `" SMA@Gmail.com "` must sign in as `sma@gmail.com`, and signing up with it again must say the email is taken. (Task 2 tests.)
2. **Double-clicked Enroll** — two simultaneous enrollments of one student in one course must leave exactly one enrollment and one payment. (Task 3: partial unique index + test.)
3. **Switched-off academy** — its people cannot sign in or sign up; its students' dashboards are unreachable. (Task 2 tests.)
4. **One-time links** — a verify/reset link used twice, or after expiry, does nothing; reset ends other sessions. (Task 2 tests.)
5. **Cross-student / cross-academy access** — a student enrolling in another academy's course id, or seeing another student's data, gets NotFound. (Tasks 3 and 5 tests.)

---

### Task 1: Passwords and account columns

**Files:**
- Create: `src/services/passwords.ts`, `tests/services/passwords.test.ts`
- Modify: `src/db/schema.ts` (users, loginTokens); generated `drizzle/0002_*.sql`

**Interfaces:**
- Produces: `hashPassword(plain: string): Promise<string>`; `verifyPassword(plain: string, stored: string | null): Promise<boolean>` (false for null; constant-time compare); `MIN_PASSWORD = 8`; `checkNewPassword(plain: string): void` (throws `ValidationError("weak_password", "Use at least 8 characters")`).
- Schema: `users.passwordHash text null`, `users.emailVerifiedAt timestamptz null`, `users.failedLogins integer not null default 0`, `users.lockedUntil timestamptz null`; replace unique `(academy_id, email)` with unique `(email)` (`users_email`); `loginTokens.purpose text not null default 'login'` typed `"verify_email" | "set_password" | "password_reset" | "login"`.

- [ ] **Step 1: Write the failing tests** in `tests/services/passwords.test.ts`:
  - `hashPassword("pass123")` returns a string starting `scrypt$` and differs between two calls (salted).
  - `verifyPassword("pass123", hash)` → true; `verifyPassword("pass124", hash)` → false; `verifyPassword("x", null)` → false; `verifyPassword("x", "garbage")` → false.
  - `checkNewPassword("1234567")` throws code `weak_password`; `checkNewPassword("12345678")` does not.
- [ ] **Step 2: Run** `npx vitest run tests/services/passwords.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `src/services/passwords.ts`. Format `scrypt$<N>$<r>$<p>$<saltB64>$<hashB64>`, N=16384, r=8, p=1, 16-byte salt, 64-byte key.
- [ ] **Step 4: Edit schema**, run `npx drizzle-kit generate`, then `npm test` — Expected: all pass (existing tests insert users without passwords; unique email holds because fixtures use distinct emails — if any fixture reuses an email across academies, change the fixture's email).
- [ ] **Step 5: Commit** `feat: password hashing and account columns`.

### Task 2: Password sign-in, self sign-up, one-time links

**Files:**
- Modify: `src/services/auth.ts` (rewrite), `src/services/academies.ts` (`createAcademy`), `src/services/courses.ts` (`inviteTeacher`), `src/domain/messages.ts` (kinds), `scripts/create-admin.ts`
- Test: `tests/services/auth.test.ts` (rewrite), `tests/services/academies.test.ts`, `tests/services/courses.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces (all in `src/services/auth.ts`):
  - `signIn(db, email: string, password: string, now?): Promise<{ sessionToken: string; actor: Actor }>` — throws `ValidationError("bad_credentials", "Email or password is wrong")`, `ValidationError("locked", "Too many tries. Try again in 15 minutes.")`, `ValidationError("academy_off", "This academy's account is switched off")` (only after a correct password).
  - `signUpStudent(db, academySlug: string, input: { name: string; email: string; phone: string; password: string }, now?): Promise<{ sessionToken: string; devLinks: string[] }>` — creates `students` row (academyId, name, email, phone normalised for the academy's country) and `users` row (role student, studentId, passwordHash, emailVerifiedAt null), queues `verify_email`, returns a session. Errors: `email_taken` ("This email already has an account. Sign in instead."), `invalid_phone`, `weak_password`, `name_required`; missing/inactive academy → `NotFoundError`.
  - `issueLink(db, userId: string, purpose: "verify_email" | "set_password" | "password_reset", now?): Promise<string>` — URL `/verify-email?token=` or `/reset-password?token=`; queues the matching message when the user has an academy.
  - `verifyEmail(db, token: string, now?): Promise<boolean>`.
  - `requestPasswordReset(db, email: string, now?): Promise<{ devLinks: string[] }>` — same result whether or not the email exists.
  - `setPasswordWithToken(db, token: string, password: string, now?): Promise<{ sessionToken: string; actor: Actor } | null>` — accepts `set_password` or `password_reset` tokens; sets hash, marks email verified, clears lock, deletes the user's other sessions, returns a new session.
  - `resendVerification(db, actor: Actor, now?): Promise<{ devLinks: string[] }>`.
  - `getActor`, `endSession` unchanged. `requestLoginLink`, `consumeLoginLink` deleted.
  - `devLinks` are returned only when `NODE_ENV !== "production"`.
  - `createAcademy(...)` now also returns `setPasswordUrl: string` (owner invite); `inviteTeacher(...)` returns `{ userId, setPasswordUrl }`.
  - `MessageKind`: remove `login_link`; add `verify_email`, `set_password`, `password_reset` (data `{ url, accountName, academyName }`).
  - `scripts/create-admin.ts "<name>" <email> <password>` creates/updates an admin with that password.

- [ ] **Step 1: Write the failing tests** in `tests/services/auth.test.ts` (fixtures: give `seed.owner` a password via `hashPassword`):
  - `signIn` with right password returns an actor with the owner's role; with `" OWNER@Bright.TEST "` and right password also succeeds.
  - wrong password → `bad_credentials`; unknown email → `bad_credentials`.
  - 5 wrong passwords then the right one → `locked`; at `now + 16 min` the right one succeeds and resets `failedLogins` to 0.
  - academy switched off → right password gives `academy_off`.
  - `signUpStudent(db, "bright", { name: "Zara Ahmed", email: " Zara@Example.com ", phone: "07911 123456", password: "password123" })` creates a student user with email `zara@example.com`, phone `+447911123456`, `emailVerifiedAt` null, and one `verify_email` outbox job to that email; returned session resolves to a student actor with `studentId` set.
  - signing up again with `zara@example.com` (any academy) → `email_taken`; with an owner's email → `email_taken`; password `"short"` → `weak_password`; slug `"other"` after switching it off → NotFound.
  - `verifyEmail` with the link token sets `emailVerifiedAt`; a second use returns false; a token used at `now + 25 h` returns false.
  - `requestPasswordReset("nobody@x.test")` returns `{ devLinks: [] }` and queues nothing; for the owner, returns one link; `setPasswordWithToken(token, "newpassword1")` signs in, an older session for that user no longer resolves via `getActor`, the token cannot be reused, and a token at `now + 31 min` returns null.
  - `inviteTeacher` returns a `setPasswordUrl`; `setPasswordWithToken` on it lets the teacher `signIn`.
- [ ] **Step 2: Run** `npx vitest run tests/services/auth.test.ts` — Expected: FAIL (functions missing).
- [ ] **Step 3: Implement** the interfaces above. Unknown-email sign-in still runs `verifyPassword` against a fixed dummy hash so timing does not reveal accounts.
- [ ] **Step 4: Run** `npm test` — Expected: auth, academies and courses tests pass. Pages/actions that call removed functions are fixed in Task 7; `npm run typecheck` may fail on `src/app/login/*` until then — if it does, temporarily delete `src/app/login/verify/` and change `src/app/login/actions.ts` to the new functions now (Task 7 builds the real screens).
- [ ] **Step 5: Commit** `feat: password sign-in, student sign-up and one-time links`.

### Task 3: Student enrollment inside the account

**Files:**
- Create: `src/services/enrollment.ts`, `src/services/recipients.ts`, `tests/services/enrollment.test.ts`
- Modify: `src/db/schema.ts` (partial unique index), `src/services/payments.ts` (stop creating student logins in `enroll`), `tests/helpers/flows.ts`

**Interfaces:**
- Consumes: Task 2 (`signUpStudent`, `verifyEmail`), `generateInstalments`, `recordInstalmentPayment`, `enqueue`.
- Produces:
  - `demoPaymentsEnabled(): boolean`.
  - `enrollStudent(db, actor: Actor, courseId: string, details: { name: string; dateOfBirth: string; phone: string }, ctx: { ip: string; paymentMode: "demo" | "manual" }, now?): Promise<{ enrollmentId: string; enrolled: boolean }>`:
    - actor must be a student with a verified email (`ValidationError("email_unverified", "Confirm your email first")`);
    - course must be active and in the actor's academy, else `NotFoundError`;
    - seat check (`course_full`); an existing confirmed/paid/enrolled enrollment of this student in this course → `ValidationError("already_enrolled", "You're already enrolled in this course")`;
    - updates the student's name, date of birth (not in the future) and phone;
    - inserts enrollment (`state: "confirmed"`, `confirmedAt`), a consent (`agreedByRole: "student"`, name = student name), instalments from `generateInstalments(course.paymentPlan, course.priceMinor, today)`;
    - `"manual"` → queues `payment_request` (`paymentUrl: null`), returns `enrolled: false`;
    - `"demo"` → requires `demoPaymentsEnabled()` (else `ForbiddenError`), then `recordInstalmentPayment(db, "payment_service", { enrollmentId, number: 1, externalRef: "demo:" + enrollmentId + ":1" })`, returns `enrolled: true`; no `payment_request` queued.
  - `studentRecipients(db, studentId: string): Promise<Recipient[]>` in `src/services/recipients.ts` (student only). `payments.ts` and `reminders.ts` import it from here.
  - Schema: unique index `enrollments_student_course_active` on `(student_id, course_id)` where `state in ('confirmed','paid','enrolled')`.
  - `tests/helpers/flows.ts`: `signedUpStudent(db, s, now, opts?: { email?: string; name?: string; verified?: boolean }): Promise<{ actor: Actor; userId: string; studentId: string }>` and `confirmedEnrollment(db, s, now, opts?: { courseId?: string; studentName?: string; studentEmail?: string }): Promise<{ enrollmentId: string; actor: Actor }>` (manual mode). Existing callers keep working with the new return shape (they use `enrollmentId`).
- [ ] **Step 1: Write the failing tests** in `tests/services/enrollment.test.ts`:
  - unverified student → `email_unverified`.
  - manual mode: enrollment `confirmed`, 3 instalments of 10000 due today, +1 month, +2 months; one consent by the student; one `payment_request` job to the student's email; student row now has the given date of birth and phone.
  - demo mode with `DEMO_PAYMENTS=1`: returns `enrolled: true`, state `enrolled`, instalment 1 `paid` with externalRef `demo:<id>:1`, a `welcome` job and an `owner_new_paid` job, no `payment_request`.
  - demo mode with `DEMO_PAYMENTS` unset → `ForbiddenError`; with `NODE_ENV=production` and `DEMO_PAYMENTS=1` → `ForbiddenError` (restore env after).
  - enrolling twice in the same course → `already_enrolled`; two `enrollStudent` calls started together (`Promise.allSettled`) → exactly one fulfilled, one enrollment row.
  - another academy's course id → NotFound; inactive course → NotFound; seat limit 1 already taken → `course_full`; date of birth tomorrow → `invalid_date_of_birth`.
  - owner `recordInstalmentPayment` on a manual enrollment enrolls it and does not create a second `users` row for the student.
- [ ] **Step 2: Run** `npx vitest run tests/services/enrollment.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; edit schema and `npx drizzle-kit generate`. Map the unique-index violation to `already_enrolled`.
- [ ] **Step 4: Run** `npm test` — Expected: pass, including payments/reminders/students tests now using the new `confirmedEnrollment` helper.
- [ ] **Step 5: Commit** `feat: students enroll themselves from their account`.

### Task 4: Remove leads, form links and guardians; sign-up nudges

**Files:**
- Delete: `src/services/leads.ts`, `src/domain/csv.ts`, `src/app/f/`, `src/app/app/leads/`, `tests/services/leads.test.ts`, `tests/domain/csv.test.ts`
- Modify: `src/domain/messages.ts`, `src/domain/reminders.ts`, `src/services/reminders.ts`, `src/services/students.ts` (delete `newFormLink`), `src/services/tokens.ts` (delete `formToken`/`formUrl`), `src/services/academies.ts` (drop `classRemindersTo` from the patch type), `src/app/app/actions.ts`, `src/app/app/settings/page.tsx`, `src/components/StaffHeader.tsx`, `src/domain/permissions.ts` (drop `lead.create`), `src/db/schema.ts`; generated migration
- Test: `tests/domain/messages.test.ts`, `tests/domain/reminders.test.ts`, `tests/services/reminders.test.ts`, `tests/services/students.test.ts`, `tests/domain/permissions.test.ts`

**Interfaces:**
- Produces:
  - `recipientsFor(kind: MessageKind, student: StudentContact): Recipient[]` → `[student]` when the student has an email or phone, else `[]`.
  - `MessageKind`: remove `details_link`; add `enroll_nudge` (data `{ studentName, academyName, dashboardUrl }`).
  - `signupNudgeTimes(createdAt: Date, timeZone: string): Timed<"nudge2d" | "nudge5d">[]` (renamed from `leadNudgeTimes`, same times: 09:00 local, 2 and 5 days after).
  - `dueReminderJobs` emits `enroll_nudge` with key `signup:{userId}:{code}` for student users of the academy who have **no** enrollment at all, to the user's email.
  - Schema: drop `enrollments.lead_name`, `lead_email`, `lead_phone`, `form_token_hash`, `form_token_version`, `form_token_expires_at`, `source`. Keep `guardians` table and `academies.class_reminders_to` (data kept, unused).
- [ ] **Step 1: Write the failing tests**:
  - `messages.test.ts`: `recipientsFor("class_reminder", { name:"Ali", email:"ali@x.test", phone:null, dateOfBirth:"2015-01-01" })` → just Ali (no guardians, even under 18); no contact → `[]`.
  - `services/reminders.test.ts`: a student who signed up at `T` with no enrollment gets `enroll_nudge` jobs keyed `signup:<userId>:nudge2d` at 09:00 local on T+2 days and `…:nudge5d` on T+5; once they have a confirmed enrollment, none.
  - `tests/domain/reminders.test.ts`: rename to `signupNudgeTimes`, same expectations.
- [ ] **Step 2: Run** those files — Expected: FAIL.
- [ ] **Step 3: Implement**; delete the listed files; remove "Leads" from `StaffHeader` and the "class reminders go to" field from settings (page + action); `npx drizzle-kit generate`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` — Expected: both pass.
- [ ] **Step 5: Commit** `refactor: remove leads, form links and guardians; add sign-up nudges`.

### Task 5: Student dashboard data

**Files:**
- Modify: `src/services/student-view.ts` (replace `getStudentHome`), `src/domain/format.ts`
- Test: `tests/services/student-view.test.ts` (rewrite), `tests/domain/format.test.ts`

**Interfaces:**
- Produces:
  - `summariseSchedule(starts: Date[], timeZone: string): string` in `src/domain/format.ts`.
  - `getStudentDashboard(db, actor: Actor, now?): Promise<StudentDashboard>` where
    ```ts
    type StudentDashboard = {
      student: { name: string; email: string; phone: string | null; dateOfBirth: string | null };
      emailVerified: boolean;
      academy: { name: string; timeZone: string; currency: "GBP" | "PKR" | "AED"; termsUrl: string | null };
      nextClass: { courseName: string; startsAt: Date; durationMinutes: number; joinUrl: string | null } | null;
      week: { courseName: string; startsAt: Date; durationMinutes: number; joinUrl: string | null }[]; // next 7 days
      dueDates: { courseName: string; title: string; dueAt: Date; submitUrl: string | null }[];       // next 30 days
      enrollments: { enrollmentId: string; courseName: string; state: EnrollmentState; paused: boolean;
                     instalments: { number: number; amountMinor: number; dueDate: string; state: InstalmentState }[] }[];
      openCourses: { courseId: string; name: string; priceMinor: number; startDate: string; endDate: string;
                     schedule: string; plan: PlannedInstalment[]; full: boolean }[]; // active, not already enrolled/confirmed
    };
    ```
    Classes and due dates come only from `enrolled` enrollments; paused ones show `joinUrl: null`.
  - `updateMyDetails(db, actor: Actor, input: { name: string; phone: string; dateOfBirth: string | null }): Promise<void>`.
  - `getCourseForEnrollment(db, actor: Actor, courseId: string, now?)` → one `openCourses` entry plus the academy, or NotFound.
- [ ] **Step 1: Write the failing tests**:
  - `summariseSchedule` with Tue+Thu 19:00 London sessions → `"Tue & Thu, 7pm"`; Mon 17:30 only → `"Mon, 5:30pm"`; Tue 19:00 + Thu 17:00 → `"Tue 7pm, Thu 5pm"`; `[]` → `""`.
  - signed-up, unverified student with no enrollment: `emailVerified: false`, `enrollments: []`, `nextClass: null`, `openCourses` lists the seed course with `plan` of 3 × 10000 and `schedule` built from its sessions.
  - after a demo enrollment: course leaves `openCourses`; `nextClass` is the earliest future session with its join link; `week` holds only the next 7 days; `dueDates` within 30 days; `enrollments[0].instalments[0].state === "paid"`.
  - paused enrollment → `joinUrl` null in `nextClass` and `week`.
  - a teacher actor → `ForbiddenError`; data never includes another student's enrollments in the same course.
  - `updateMyDetails` with phone `"123"` → `invalid_phone`; valid input updates the row.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** `plan` uses `generateInstalments(course.paymentPlan, course.priceMinor, today)`.
- [ ] **Step 4: Run** `npm test` — Expected: pass.
- [ ] **Step 5: Commit** `feat: student dashboard data`.

### Task 6: The student on the teacher, owner and admin sides

**Files:**
- Modify: `src/services/students.ts`, `src/services/academies.ts`
- Test: `tests/services/students.test.ts`, `tests/services/academies.test.ts`

**Interfaces:**
- Produces:
  - `courseRoster(db, actor: Actor, courseId: string, now?): Promise<{ studentName: string; age: number | null; email: string | null; phone: string | null; enrolledAt: Date; paused: boolean }[]>` — enrolled students only; needs `student.read` with the course's teachers (owner always); otherwise NotFound.
  - `listSignups(db, actor: Actor): Promise<{ userId: string; name: string; email: string; phone: string | null; emailVerified: boolean; signedUpAt: Date; status: "not_started" | "awaiting_payment" }[]>` — student users with no paid/enrolled enrollment; owner only (`payments.view`), else ForbiddenError.
  - `listAcademies` returns each academy plus `{ signups: number; enrolled: number; activeCourses: number }` (signups = student users; enrolled = distinct students with an enrolled enrollment).
- [ ] **Step 1: Write the failing tests**:
  - roster: after one demo enrollment, the course teacher sees the student with age and email, no payment fields; the other teacher → NotFound; owner sees it; another academy's owner → NotFound.
  - `listSignups`: one student not started, one confirmed (awaiting_payment), one enrolled (absent); teacher → ForbiddenError.
  - `listAcademies` counts: 3 sign-ups, 1 enrolled, 1 active course for `bright`; zeros for `other`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: pass.
- [ ] **Step 5: Commit** `feat: show students on teacher, owner and admin sides`.

### Task 7: Screens

**Files:**
- Create: `src/app/forgot-password/page.tsx`, `src/app/reset-password/page.tsx`, `src/app/verify-email/page.tsx`, `src/app/me/enroll/[courseId]/page.tsx`, `src/app/me/actions.ts`, `src/app/app/signups/page.tsx`, `src/components/Countdown.tsx` (client)
- Modify: `src/app/login/{page.tsx,LoginForm.tsx,actions.ts}`, `src/app/join/[slug]/page.tsx`, `src/app/me/page.tsx`, `src/app/app/courses/[courseId]/page.tsx`, `src/app/admin/{page.tsx,actions.ts}`, `src/app/app/teachers/page.tsx`, `src/components/StaffHeader.tsx`, `src/proxy.ts`, `src/app/globals.css`
- Delete: `src/app/login/verify/`

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 6.
- Exact copy and labels (the e2e test in Task 8 relies on them):
  - `/login`: labels "Email", "Password"; button "Sign in"; links "Forgot password?" and "New student? Find your academy's sign-up link" (plain text, no link target). On success redirect by `homeFor`.
  - `/join/[slug]`: heading "Join {academy}"; labels "Full name", "Email", "WhatsApp number", "Password"; button "Create account"; then redirect to `/me`.
  - `/me` when unverified: notice "Confirm your email to enroll" with button "Resend email"; outside production also a link "Confirm email (dev link)".
  - `/verify-email?token=`: button "Confirm my email" (POST — link scanners must not use it up) → `/me?ok=Email confirmed`.
  - `/forgot-password`: label "Email"; button "Email me a reset link"; dev links labelled "Reset link (dev)". `/reset-password?token=`: label "New password"; button "Set password" → signed in, redirect home.
  - `/me` dashboard sections, in order, headings: "Coming up" (next class with a "Join" link and a live `Countdown`, next due date), "This week", "Due dates", "Payments" (per course, each instalment "Paid", "Due {date}", "Overdue", "Waived"), "Courses you can join" (cards: name, dates, schedule, price, plan, button "Enroll", or "Full"), "My details" (labels "Full name", "WhatsApp number", "Date of birth"; button "Save details"). Hero heading "Hello, {first name}" in the bold ChemFusion-inspired style.
  - `/me/enroll/[courseId]`: heading "Enroll in {course}"; course summary and plan ("£100 today, then £100 a month"); labels "Full name", "Date of birth", "WhatsApp number"; checkboxes "I agree to {academy}'s terms" (with terms link if set) and "I agree to my details being used to send me class and payment messages"; submit "Pay {first amount} and enroll (demo — no card needed)" when demo payments are on, else "Confirm enrollment". Success → `/me?ok=You're enrolled in {course}` or `/me?ok=Your place is reserved. {academy} will confirm your payment.`
  - Course page (staff): new section heading "Students" with the roster table (Name, Age, Email, WhatsApp, Enrolled).
  - `/app/signups` (owner only): heading "Sign-ups"; columns Name, Email, WhatsApp, Email confirmed, Signed up, Status ("Not enrolled yet" / "Awaiting payment"). `StaffHeader` link "Sign-ups" for owners, replacing "Leads".
  - Admin academies table: add columns "Sign-ups", "Enrolled", "Courses". Academy creation and teacher invites show "Set-password link (dev): …" in the success notice outside production.
  - `src/proxy.ts` matcher unchanged (`/app`, `/admin`, `/me`); `/join`, `/login`, `/forgot-password`, `/reset-password`, `/verify-email` stay public.
- [ ] **Step 1:** Build the screens. Session cookie settings stay as in the old `verifyLogin` (httpOnly, lax, secure in production, 30 days) — put them in one helper `setSessionCookie(token)` in `src/lib/actor.ts`.
- [ ] **Step 2: Run** `npm run typecheck` and `npm run build` — Expected: both succeed.
- [ ] **Step 3: Run** `npm test` — Expected: pass.
- [ ] **Step 4: Commit** `feat: password sign-in, sign-up, enrollment and dashboard screens`.

### Task 8: Demo accounts, local server, end-to-end test, docs

**Files:**
- Create: `scripts/demo-data.ts`, `tests/scripts/demo-data.test.ts`
- Modify: `scripts/e2e-server.ts`, `tests/e2e/golden-path.spec.ts` (rewrite), `README.md`, `.env.example`

**Interfaces:**
- Consumes: everything above.
- Produces: `seedDemo(db: Db, now?: Date): Promise<void>` — creates the demo academy and the four accounts (Global Constraints), all verified with password `pass123`; course "O Level Chemistry", £300, 3 equal monthly payments, from today for 12 weeks, taught by Hadi; Tue & Thu 19:00 London classes for the next 8 weeks with join link `https://meet.google.com/demo-chem`; assignment "Mole concept worksheet" due in 5 days at 17:00 London. `scripts/e2e-server.ts` calls `seedDemo` (instead of the old admin) and sets `DEMO_PAYMENTS=1`.
- [ ] **Step 1: Write the failing test** `tests/scripts/demo-data.test.ts`: after `seedDemo`, `signIn` with `pass123` works for all four emails with roles admin/owner/teacher/student; `sma@gmail.com`'s dashboard has `emailVerified: true`, no enrollments, and "O Level Chemistry" in `openCourses` with schedule `"Tue & Thu, 7pm"`.
- [ ] **Step 2: Run** — Expected: FAIL; **Step 3:** implement; **Step 4:** run — Expected: PASS.
- [ ] **Step 5: Rewrite** `tests/e2e/golden-path.spec.ts`:
  1. At `/join/demo`, "Zara Ahmed" / `zara@example.com` / WhatsApp `07911 123456` / `password123` → "Create account" → sees "Confirm your email to enroll"; clicks "Confirm email (dev link)" → "Confirm my email" → sees "Email confirmed".
  2. "Enroll" on "O Level Chemistry" → fills "Date of birth" `2010-05-01`, ticks both boxes → "Pay £100.00 and enroll (demo — no card needed)" → sees "You're enrolled in O Level Chemistry"; "Coming up" has a "Join" link to `https://meet.google.com/demo-chem`; "Payments" shows "Paid".
  3. Sign out; sign in `hadi@gmail.com` / `pass123` → open the course → "Students" table contains "Zara Ahmed".
  4. Sign out; `nizami@gmail.com` → "Sign-ups" contains `sma@gmail.com` with "Not enrolled yet" and not Zara; Students page shows Zara "Enrolled".
  5. Sign out; `tabish@gmail.com` → academies row "ICL Demo Academy" shows Sign-ups 2, Enrolled 1.
- [ ] **Step 6: Run** `npx playwright test` — Expected: 1 passed.
- [ ] **Step 7: Update** `README.md` (sign-in, sign-up, demo accounts, `npm run dev:local`, message kinds: remove `details_link`/`login_link`, add `verify_email`, `set_password`, `password_reset`, `enroll_nudge`) and `.env.example` (`DEMO_PAYMENTS=` with a "never in production" note).
- [ ] **Step 8: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass.
- [ ] **Step 9: Commit** `feat: demo accounts, local server and end-to-end test`.
