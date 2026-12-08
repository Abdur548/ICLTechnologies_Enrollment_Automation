# Student accounts, in-account enrollment and payment: design

Date: 7 Dec 2026 · Status: awaiting approval · Owner: Abdur (ICL Technologies)
Extends: `2026-12-06-enrollment-automation-design.md` (core) and `2026-12-07-stripe-payments-design.md` (Stripe). Where they disagree, this document wins.

Marked throughout: **[Decided]** = the product owner said so. **[Our call]** = proposed by us; the product owner can overturn it.

## 1. Intent

The academy's main pain point is the stretch between "a student is interested" and "the student is enrolled and paying". Today, at academies like ChemFusion (the reference the product owner pointed to), a student signs up, then messages an admissions officer on WhatsApp to pick a batch, pays off-site, and waits for someone to approve the payment before access is granted. [Decided: the reference]

What we automate: **the student signs up, signs in, fills in their enrollment details and card details in one place, and everything after that happens by itself.** They are enrolled the moment payment succeeds. Their details appear on the teacher's, owner's and admin's sides without anyone re-typing them. From then on, the teacher's class schedule and due dates drive the student's timetable and reminders. [Decided]

## 2. What changes

| Before | Now |
|---|---|
| Sign in with an emailed one-time link, plus an academy code. | **Email + password**, with "Forgot password" by email. [Decided] |
| Families came in through form links the academy sent; staff could add leads or import a CSV. | **Students sign up themselves** on the academy's sign-up page. Staff no longer add leads, import CSVs or send form links. [Decided] |
| The details form and confirm page lived at a link, outside any account. | **Enrollment happens inside the student's account**, right after signing in. [Decided] |
| Pay on Stripe's separate page. | **Card details are entered on the enrollment page itself** (Stripe's embedded card form, so card numbers still never reach ICL). [Decided: card on the enrollment page; Our call: Stripe's embedded form] |

Unchanged from the Stripe design: each academy's own Stripe account; money never passes through ICL; no fee; instalments; the first payment enrolls the student; the schedule starts from the first payment; later instalments charged automatically with notice 3 days before; failed charges get a pay link and the existing nudges; Pakistan uses "Mark as paid".

## 3. Accounts and signing in

- **One login page for everyone** (`/login`): email and password. After signing in, each person lands on their own side: admin → academies; owner and teacher → their academy's courses; student → their dashboard. [Our call]
- **Email is unique across the whole app.** The academy code field goes away. Someone who already has an account at one ICL academy is told so if they try to sign up at another; supporting one person across academies is a later add-on. [Our call]
- **Passwords:** stored only as a strong one-way hash. New sign-ups need at least 8 characters. "Forgot password" emails a reset link that works once, for 30 minutes. Sign-in is slowed after repeated wrong passwords. [Our call]
- **Staff accounts:** the admin creates an academy with its owner; the owner invites teachers. Each invited person gets an email link to set their password. [Our call]
- **Students:** the sign-up page (`/join/<academy code>`) asks for name, email, WhatsApp number and password. [Decided: students sign up themselves]
- **Confirming the email:** after sign-up, the student gets an email with a link they must click before they can enroll or pay. This stops anyone signing up with someone else's address and makes sure notices about charges reach a real inbox. [Our call]

### No parents or guardians for now [Decided]

Only students have accounts. The student fills in everything and enters the card details. The card can be a parent's or the student's own; the app doesn't ask whose it is.
- **No details collected:** there are no parent or guardian details anywhere: not at sign-up, not at enrollment, not on the dashboard.
- **Messages:** every message goes to the student.
- **Setting removed:** the academy setting "send reminders to parents only" goes away.
- **What changes from the core design:** this reverses its "every student under 18 has a guardian" rule for now. A student of any age agrees to the terms, to data use and to automatic charges themselves.
- **Risk accepted:** under UK rules on children's data, this puts more on the academy's own terms and privacy notice. Guardians can come back later as an add-on.
- **Data dropped:** the unused guardians table and the column behind the reminder setting were removed after this work was merged (migration 0005). [Decided]

### Demo accounts [Decided]

For local running and demos only (never created in production), one demo academy is set up with a course, a schedule and a due date, and these accounts, all with the password `pass123`:

| Side | Email |
|---|---|
| Admin (ICL) | tabish@gmail.com |
| Owner | nizami@gmail.com |
| Teacher (teaches the demo course) | hadi@gmail.com |
| Student (signed up, not yet enrolled) | sma@gmail.com |

`pass123` is shorter than the 8 characters real sign-ups need; demo accounts are created directly by the demo setup, not through sign-up. [Our call]

## 4. The student journey

1. **Sign up** on the academy's page, or **sign in**.
2. **Dashboard, not yet enrolled:** the courses open for sign-up, each with price, dates, schedule ("Tue & Thu, 7pm") and payment plan, and an **Enroll** button.
3. **Enrollment page**, one page, in sections:
   - the student's details (name, date of birth, phone);
   - the course and its instalments ("£100 today, then £100 monthly, starting one month after today");
   - agreement to the academy's terms, to the student's data being used for messages, and to later instalments being charged automatically to this card;
   - **card details** (Stripe's form, which also runs the bank's security check);
   - **Pay £100 and enroll**.
4. **Payment succeeds** (confirmed by Stripe's signed notification) → the student is enrolled, instalment dates are set, the welcome message goes out, the owner is notified, and the dashboard switches to enrolled. While waiting for Stripe's confirmation (usually seconds) the page says "Confirming your payment…".
5. **Payment fails** → the student stays on the enrollment page with the reason and can try another card. Nothing is created that the academy has to clean up.
6. **Signed up but never enrolled** → nudged at 2 and 5 days by email to finish enrolling, then shown to the owner as "signed up, not enrolled". This replaces the old lead nudges. [Our call]

**Without Stripe connected** (Pakistan, or an academy not set up yet), step 3 ends with **Confirm enrollment** instead of card details; the owner then marks the first payment as paid, as today. [Our call]

**Locally, without Stripe keys:** the card section is replaced by a clearly labelled **"Demo payment — no card needed"** button that acts as a successful payment, so the whole journey can be shown before ICL's Stripe test account exists. It is never available in production. [Our call]

## 5. The student dashboard (after enrolling)

Inspired by ChemFusion's bold, energetic style (strong headlines, clear sections) but built around what this product automates. [Decided: inspiration; Our call: contents]

- **Coming up:** the next class with a big **Join** button, a countdown, and what's due next.
- **This week's timetable:** every class across their courses, in the student's time.
- **Due dates:** assignments with their due times and hand-in links.
- **Payments:** each instalment (paid, upcoming with date and card ending, failed with a "Pay now" button), and **Change card**.
- **My details:** their details, editable.
- **Courses:** enrolled courses, and others they can enroll in.

Reminders by email (and WhatsApp where switched on) are prepared by the app as today and sent by n8n once its workflows are built (Plan 2). The dashboard shows the same information, so nothing depends on n8n being live. [Our call]

## 6. Where the student's details show up on the other sides

No one re-types anything. The moment a student is enrolled: [Decided: details flow to other sides; Our call: what each sees]

- **Teacher:** the student appears in the roster of each course they teach, with name, age and contact details. No payment amounts.
- **Owner:** everything the teacher sees, plus payments, consents, and the "signed up, not enrolled" list.
- **Admin:** per academy, counts of sign-ups, enrolled students and active courses, and whether Stripe is connected. Not individual students' details, which belong to the academy. [Our call]

## 7. Removed

The owner's **Add lead**, **Import CSV** and **Get form link**, and the public form-link pages, go away; the sign-up page replaces them. The emailed-link sign-in goes away. [Decided: self sign-up only, password sign-in]

## 8. Goals, non-goals, anti-goals

**Goals**
- A student goes from sign-up to enrolled, paid and seeing their timetable, with nobody at the academy doing anything.
- Teachers' schedules and due dates appear on students' dashboards and in reminders without extra steps.

**Non-goals**
- Signing in with Google, phone or WhatsApp codes.
- One account across several academies.
- Parent or guardian accounts, details or messages (removed for now; a later add-on).

**Anti-goals**
- A student is enrolled without a real payment, or pays and is not enrolled.
- Card numbers pass through ICL's systems.
- A student sees another student's details, or one academy's people see another's.
- Demo accounts or the demo payment button exist in production.

## 9. Build order [Decided]

- **Part 1 (now):** everything that can be shown before ICL's Stripe test account exists:
  - email + password sign-in and forgot-password;
  - self sign-up with email confirmation;
  - in-account enrollment, ending with the demo payment button locally or "Confirm enrollment" plus the owner's "Mark as paid" otherwise;
  - the student dashboard;
  - the other sides showing the student;
  - removal of parents, leads tools and form links;
  - the four demo accounts.
- **Part 2 (once the Stripe test keys exist):** the Stripe design, with card entry on the enrollment page:
  - connecting the academy's account;
  - the embedded card form;
  - automatic later instalments;
  - failure links;
  - the opt-in for students already part-way through a course.

## 10. Left to the builder

Password hashing library, the exact Stripe calls and embedded form, database changes and migration of existing data, the dashboard's exact layout and colours, the order of the build.
