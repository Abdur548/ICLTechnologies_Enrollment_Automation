# Enrollment Automation: design

Date: 6 Dec 2026 · Status: approved 6 Dec 2026 · Owner: Abdur (ICL Technologies)

Marked throughout: **[Decided]** = the product owner said so in the design conversation. **[Our call]** = proposed by us and not yet confirmed; the product owner can overturn it.

## 1. Intent

ICL Technologies sells a service to edtech businesses that acts as the business owner's **assistant manager between students and teachers**. It takes a prospective student from first contact to paid enrollment, then keeps them on track with reminders for classes and assignment due dates. The owner and their teachers focus on teaching; the service does the admin. [Decided]

It is sold as a product per academy, not built from scratch per client. The marketing site (this repo) already advertises it as "Enrollment Automation" (`src/lib/products.ts`); this design widens that listing to cover the time after enrollment (reminders) and makes it independent of any LMS. The site copy will need updating once this design is approved.

## 2. Who it is for

- **Primary buyer:** edtech teams running an established business: a sales process, several teachers, live classes (typically on Zoom or Meet). [Decided: "both, but mainly teams running a fully functional platform"]
- **Secondary buyer:** small academies and tutor businesses where the owner also teaches. The same product must work for them without extra setup. [Decided]
- **Markets:** UK, Pakistan, UAE (from the marketing site).

## 3. Roles

| Role | Who | Can do |
|---|---|---|
| **Admin** | ICL Technologies staff | Create and manage academies (tenants), see every academy, handle support, switch features on and off per academy (for example WhatsApp). [Decided: role; Our call: capabilities] |
| **Teacher / owner** | The academy's owner and teachers | Create courses, enter class schedules (date, time, joining link) and assignment due dates, add leads, see every student's status and who has paid. [Decided: enter schedules and assignment details; Our call: the rest] |

Within the teacher/owner role there are two permission levels [Our call]: an **owner** sees everything in the academy, including payments, and is the only one who can press **Mark as paid** or invite teachers. A **teacher** sees and edits only the courses they are assigned to, and sees student status but not payment amounts. The main buyer has several teachers, and the manual payment button must not be open to all of them.
| **Student** | The academy's learner | Fill in their details, confirm, pay, then see their courses, upcoming classes and assignment due dates, and receive reminders. [Decided] |

### Parents and guardians

**Most students are minors.** [Decided] So [Our call]:

- **Every student under 18 has at least one guardian** (name, phone, email, relationship). A student can have two, for example both parents. A student's own phone or email is optional, since young children may have neither.
- **The guardian usually fills in the details, confirms and pays.** The details form asks "Are you the student or a parent/guardian?" and collects both sets of contacts.
- **Who gets which message:**

  | Message | Goes to |
  |---|---|
  | Details-form link, confirm, payment links, instalment reminders and overdue nudges | Guardian (the student too, only if they are 18 or over) |
  | Welcome / enrolled | Guardian and student |
  | Class reminders, assignment due-date reminders | Student, with a copy to the guardian |

  The owner can change the class/assignment rule per academy, for example to send them to the guardian only for young learners.
- **Guardians have no separate login in the first release.** They act through the links they are sent, and the messages tell them everything they need. A guardian portal (seeing all their children's schedules and payments) is a later add-on. This keeps the first release to the three roles that were decided.
- **Consent.** At the confirm step, the guardian agrees to the academy's terms and to the student's data being stored and used for messages. The app records who agreed and when. This matters for UK data-protection rules on children's data; the academy remains responsible for its own privacy notice.

## 4. The student lifecycle

```
LEAD ──► DETAILS SUBMITTED ──► CONFIRMED ──► PAID ──► ENROLLED ──► (reminders run)
 │              │                  │
 └─ nudged ─────┴──── nudged ──────┘   (unfinished steps get follow-ups)  [Our call]
```

1. **Lead.** A potential student enters the system. Leads are added by the teacher/owner (one at a time, or by importing a spreadsheet or CSV) or arrive through a public signup link the academy shares. [Decided: starts as a lead in a table; Our call: the import and the public link]
2. **Details.** The lead is sent a link to a form where they fill in their details and choose a course. [Decided]
3. **Confirm.** The student reviews their details and the course, then confirms. [Decided]
4. **Pay.** The student pays (see section 6). [Decided]
5. **Enroll.** Once the payment is confirmed, the student is enrolled in the course they chose and can see it in their student view. [Decided]
6. **Reminders.** From enrollment on, the student gets reminders before each class and each assignment due date. [Decided]

Follow-ups [Our call]: a lead who hasn't filled in the form, or a student who confirmed but hasn't paid, gets up to two automatic nudges, then is flagged to the owner.

**The lifecycle belongs to an enrollment, not to a person** [Our call]. One person can take several courses, or a later run of the same course, and each has its own LEAD → ENROLLED progress. A person has one login per academy and sees all their courses in it.

## 5. Courses, classes and assignments

- **Course:** name, price, start/end dates, the teacher(s) running it. Optional seat limit. [Our call]
- **Class session:** course, date and time (with time zone), joining link (Zoom, Meet or other). [Decided: schedule; Our call: fields]
- **Repeating sessions:** a teacher can enter "every Tuesday and Thursday at 7pm from 6 Jan to 27 Mar" once, and can then move or cancel single sessions. Classes are typed into the app; importing from Google Calendar or Zoom is a later add-on, not in the first release. [Our call]
- **Assignment:** course, title, due date and time, optional link to where students submit it. **Teachers do not upload assignments or collect submissions here**: the service only reminds students when work is due. [Decided]

## 6. Payments

- **Money never passes through ICL.** Payments go from the student directly to the academy's own account. ICL "manages, not holds": it tracks who owes what, who has paid and what is overdue, and starts enrollment when a payment is confirmed. [Decided]
- **The payment service is being built separately** by another ICL team member (Stripe-based) and will be integrated later. [Decided]
- **This app's boundary to it** [Our call]:
  - The app creates a "payment due" record for a student and course, and asks the payment service for a payment link to send to the student.
  - The payment service calls one endpoint on the app, "payment confirmed for enrollment X, instalment N" (and later "payment failed"). The first confirmed instalment moves the student to PAID and triggers enrollment.
  - **Until the payment service exists:** an admin or the owner can press **Mark as paid** on a student. The whole flow works and can be demoed without it.
- **Courses are paid in instalments.** [Decided] The owner sets a payment plan on each course, for example a deposit plus monthly payments, or three equal payments [Our call: plan shapes]. Each enrollment then carries a schedule of amounts and due dates. The **first payment** (deposit or first instalment) moves the student to PAID and enrolls them. Later instalments are tracked against the same enrollment.
- **A missed later instalment** [Our call]: the student gets a reminder 3 days before each instalment is due, then nudges 1 and 3 days after it is missed. At 7 days overdue the owner is notified. Access is never paused automatically: the owner chooses to **pause** a student, which hides class joining links and stops class reminders until they catch up. Owners can also mark an instalment as paid or waived by hand.
- **ICL takes no commission or per-payment fee.** Revenue is per academy: a setup fee plus a monthly plan, matching the marketing site. [Decided: per customer, no commission; Our call: reading "per customer" as per academy]
- **ICL bills academies outside this app** for the first release (invoices as today). The admin can switch an academy off, which stops its messages and logins. [Our call]
- **Open dependency:** the handoff above has not yet been agreed with the teammate building the payment service. Agree it with them before the payment parts of the app are built; everything else, and the "Mark as paid" path, can be built first.
- **Known constraint:** Stripe does not support merchants based in Pakistan. Pakistani academies will need a different payment route (local gateway or bank transfer confirmation). This is the payment service's concern, but this app must not assume every payment is Stripe; the manual "Mark as paid" path also serves this case.

## 7. Messages and reminders

- **Channels:** email for everything. WhatsApp for class reminders as a paid add-on per academy, because WhatsApp needs the academy's own WhatsApp Business number, Meta-approved message templates, and Meta charges per message. [Our call]
- **Default timing:** classes 24 hours and 1 hour before; assignments 48 hours before and on the morning of the due date. Teachers can change these per course. [Our call]
- **Messages to the owner:** one notification per new paid student and a weekly summary (new leads, paid, overdue, upcoming). [Our call]
- **Time zones:** each academy has a time zone, and each student can have their own. Reminders go out in the student's local time. [Our call]
- **Language:** English first. The marketing site promises English, Urdu and Arabic for the support agent; message templates should allow per-academy wording so translation can be added later. [Our call]

## 8. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | One custom web app with built-in scheduled jobs for reminders | One system to host and secure, data in one place. Every change to a message or flow is a code change. |
| **B** | **Web app for the three portals and the data; n8n for messages, reminders and integrations** | Plays to the team's existing n8n work; per-client tweaks and the payment-service hookup become n8n changes rather than app releases. Two systems to host and monitor; learner data passes through ICL's n8n server; per-academy credentials (WhatsApp, email sender) must be kept apart in n8n. |
| C | No-code portals (Airtable or Sheets + a portal builder) and n8n | Fastest demo. Weak separation between academies, per-user cost, hard to sell as ICL's own product. Prototype only. |

**Chosen: B.** [Decided]

## 9. How it is built (decided parts)

- **A new web app, separate from this marketing site.** The site links to it. [Our call]
- **The app is the source of truth.** It owns academies, users and roles, courses, class sessions, assignments, leads/students and their lifecycle state, payment status, and the record of messages sent. [Our call, follows from B]
- **n8n does the outbound work.** The app emits events (lead added, details submitted, confirmed, payment confirmed, enrolled) and n8n sends the matching messages. Reminders run on an n8n schedule that asks the app what is due in the next window and sends them. n8n reports back to the app what it sent, so the app can show it and avoid duplicates. [Our call, follows from B]
- **Multi-tenant from day one.** Every record belongs to one academy; a teacher or student never sees another academy's data. [Our call]
- **Data honesty:** the site's FAQ ("Where does our learners' data go?") must say that data passes through ICL's n8n server. Already flagged in `docs/content/website-copy.md`. [Our call]

## 10. Goals, non-goals, anti-goals

**Goals**
- An academy goes live without ICL writing custom code for it: set up the academy, add courses and schedules, share the signup link.
- No paying student is left without enrollment, and no enrolled student misses a class or due date for lack of a reminder.
- The owner can see every student's status in one place.

**Non-goals**
- Hosting course content, collecting assignment submissions, grading. This is not an LMS. [Decided]
- Integrating with an existing LMS. [Decided: independent of any LMS]
- Moving or holding money, or taking a cut. [Decided]
- Building the payment service itself (separate project). [Decided]

**Anti-goals** (would make it a failure even if it works)
- A student pays and is not enrolled, or is enrolled without paying.
- A student who is up to date on instalments is chased or paused by mistake.
- Reminders arrive at the wrong time (time-zone mistakes) or twice.
- One academy can see another academy's students.
- A child's details or messages reach anyone other than the child, their recorded guardians and their academy.
- Owners have to re-enter data in two places to keep reminders correct.

## 11. Left to the builder

Database and hosting, authentication method, UI framework details, the exact event and API shapes between app and n8n, email provider, how n8n stores per-academy credentials, and the ordering of the build into phases.
