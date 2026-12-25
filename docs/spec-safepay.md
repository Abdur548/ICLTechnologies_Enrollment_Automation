# Safepay payments: design

Date: 13 Dec 2026 · Status: approved 23 Dec 2026 · Plan: `plan-safepay.md` · Owner: Abdur (ICL Technologies)
Extends: `spec.md` (the core design) and `spec-student-accounts.md`. For academies in Pakistan this replaces `spec-stripe.md`; Stripe stays planned for UK and UAE academies later.

Marked throughout: **[Decided]** = the product owner said so. **[Our call]** = proposed by us and not yet confirmed; the product owner can overturn it.

## 1. Intent

A student of a Pakistani academy enrolls from their account, pays by card on Safepay's own page, and is enrolled once Safepay confirms the payment. After that, **Safepay charges the later instalments automatically**, and the app learns of every payment from Safepay itself, so nobody marks anything by hand. [Decided: Safepay first; automatic later instalments through Safepay subscriptions]

**Completely authentic:** real Safepay throughout (its sandbox for testing, live keys in production). Nothing in the app pretends a payment happened; the demo "no card" button goes. [Decided]

**Why Safepay:** ICL is based in Pakistan and Stripe does not accept Pakistani businesses. Safepay does, and Pakistani academies can open their own Safepay accounts.

## 2. Who holds what

- **Each academy opens its own Safepay account** (Safepay requires a separate account and checks for each business). The owner enters its keys in the app once. Payments settle to the academy's bank in rupees, usually the next working day. ICL never holds the money and takes no cut. [Decided: money never passes through ICL; Our call: one Safepay account per academy]
- The keys are stored encrypted. The secret key never leaves the server.
- **Only academies in Pakistan (PKR) can connect Safepay.** UK and UAE academies keep "Mark as paid" until Stripe is built. [Our call]
- **Fees** (Safepay's pricing page, Dec 2026), paid by the academy: cards 2.9% + Rs 30 per payment (0.3% more for foreign cards), Raast 1%, Rs 3,000 per chargeback, no monthly or setup fee.

## 3. The journey

1. **Owner connects Safepay** in Settings: public key, secret key, and the webhook secret (needed for the live site only). The app checks the keys with Safepay before saving, then shows "Connected (test)" or "Connected (live)". Settings also shows the address to add under Developers > Endpoints in Safepay's dashboard. Only the owner can connect or disconnect. [Our call]
2. **Student enrolls** (details and terms, as today). The enroll page now spells out the money: "Rs X now, then Rs Y charged automatically on the same date each month, N times, through Safepay." A separate box records the student's agreement to automatic charges, with its own time. [Our call]
3. **Paying.**
   - Instalments 2 onwards are always the same amount; any rounding difference goes on instalment 1. This changes today's rule, which puts it on the last instalment. [Our call: Safepay charges the same amount every cycle]
   - **When instalment 1 is the same as the rest,** there is one Safepay page: the student approves automatic payments for the whole course. Safepay charges instalment 1 at once, then the rest monthly. [Our call]
   - **When it differs** (a deposit, or a rounding difference), the student pays instalment 1 on Safepay's payment page, then goes straight on to approve automatic payments for the rest, which start on instalment 2's due date. [Our call]
   - A course with a single instalment is a single payment.
   - Safepay asks every student to sign in to, or create, a free Safepay account before approving automatic payments. That is Safepay's rule, not ours. [Our call to accept]
4. **Confirmation.** The student is enrolled only when Safepay's own API confirms the first payment. Arriving back on our page never counts by itself. The return page says "Confirming your payment…" and checks again until it knows. While a bank takes longer over the first automatic charge, the dashboard says so too, and nothing asks the student to pay again. [Our call]
5. **Later instalments** are charged by Safepay on the subscription's schedule: monthly from the first payment, matching the rule that the schedule starts from the first payment. [Decided] The app learns of each charge by asking Safepay regularly and, on the live site, from Safepay's signed notifications. Each successful charge marks the next instalment paid.
6. **Notice before each automatic charge:** 3 days before, "Safepay will charge Rs Y to your card on 12 March." This replaces the "please pay" reminder for those instalments. [Our call]
7. **If an automatic charge fails,** Safepay retries on its own schedule. The student is told to check their card, and the owner sees "Automatic payment failed". If Safepay gives up, the app stops relying on the subscription: the remaining instalments switch to "Pay now" links (one-off Safepay payments), and the existing overdue reminders and the owner's 7-day alert run as today. [Our call]
8. **If the student leaves Safepay's page unfinished,** their place stays "Awaiting payment" and their dashboard offers "Finish payment setup". [Our call] If the card for the first automatic charge was declined and they leave it at that, the app closes the approval at Safepay after two hours. Otherwise Safepay would try the card again the next day, unannounced. [Our call]

## 4. What the owner can do

- See each student's payments: automatic payments on, failed or stopped; each instalment paid (through Safepay, or marked by hand), due, overdue or waived.
- **Stop automatic payments** for one student, for example if they leave. This cancels the subscription at Safepay; the remaining instalments then wait for "Pay now" links or "Mark as paid". [Our call]
- **Mark as paid or waive** works only on instalments that automatic payments don't cover, so cash and an automatic charge can never both happen. To take cash for a covered instalment, stop automatic payments first. [Our call]
- Refunds and disputes are handled in the academy's Safepay dashboard. [Our call]
- **Leave Safepay** (disconnect, or move to another Safepay account) once no automatic payments are running. If Safepay no longer accepts the keys, the app can't stop payments there or see whether they have stopped. Settings then asks for new keys, or for the owner's word that the old account won't charge anybody again. After that those students pay one instalment at a time. While the keys still work, the owner's word isn't asked for, and isn't enough. [Our call]
- **Pause or resume a student's payments in Safepay's dashboard:** a pause shows as "Automatic payments paused in Safepay", and the instalments stay covered because the pause can end at any time. If somebody resumes payments that were stopped here, the app stops them again. It keeps looking for a week. [Our call]

## 5. Rules that must always hold

- **A payment is real only when Safepay's API says so.** A Safepay notification is believed only after its signature checks out and the app has confirmed it with Safepay's API. The amount, the currency and the enrollment must all match.
- **Never charge twice.** An enrollment has at most one live subscription. The app checks before sending a student to Safepay, cancels any duplicate it finds later, and tells the owner. Each Safepay payment is recorded once. A payment that arrives for an instalment already paid alerts the owner to refund it.
- **Never charge** a paid or waived instalment. Stopping automatic payments cancels the subscription before its next charge.
- **Never charge the wrong academy.** Every call uses the keys of the academy that owns the enrollment. A notification is matched to an academy by its public key and must carry that academy's signature.
- **No card details touch our systems.** Cards are typed only on Safepay's pages.
- **Nothing simulated:** the demo "no card" button is removed. [Decided]

## 6. Messages

New or changed message kinds, sent by n8n like the rest [Our call]:
- payment request, linking to the app's pay page;
- notice of an upcoming automatic charge;
- payment received, for each instalment;
- automatic payment failed;
- a nudge to finish payment setup.

## 7. Demo and testing

- The demo academy becomes a Pakistani academy charging in rupees, so the demo runs on Safepay. [Our call]
- When `.env.local` holds Safepay sandbox keys, the demo connects its academy to Safepay's sandbox on start.
- In the sandbox only, the demo's automatic payments repeat every few minutes instead of monthly (Safepay offers a test interval), so the later charges can be watched in one sitting. [Our call]
- Automated tests never call Safepay; they use a stand-in that answers like Safepay's API.
- A manual run in Safepay's sandbox with its test cards covers: connecting, enrolling, paying, approving automatic payments, later instalments charged by themselves, a failing card, and stopping automatic payments.
- Safepay's notifications need a public HTTPS address, which a demo on this computer doesn't have. Locally the app asks Safepay directly: on return, when the dashboard is opened, and on its regular check. The live site uses both.

## 8. What the sandbox showed, and what is still open

Smaller decisions made while building are in [decisions-safepay.md](decisions-safepay.md).

Settled by Safepay's documentation since this was written:
- Approving automatic payments always needs a Safepay account (Safepay's FAQ).
- The app gives each approval its own plan and reference, so it can always find the student's subscription.
- Safepay tries a failed automatic charge three times, on the billing date, the next day and two days after that, and then gives up.

Seen in Safepay's sandbox from 23 to 25 December 2026, with the academy's real test keys:
- **Connecting:** both keys are accepted. Made-up ones are refused, the owner is told which key was wrong, and the old connection stays.
- **Paying once:** Safepay's page shows the right amount and needs no Safepay account. A refused card is refused on that page, where the student can try another. The API shows the payment as paid within a second of the student coming back, so the app doesn't depend on notifications.
- **Leaving half way:** going back, pressing "Cancel payment" on Safepay's page, or stopping while the bank waits for its code all leave the payment open. "Finish payment setup" opens that same payment again, never a second one.
- **A deposit first:** once it is paid the student is enrolled and goes straight on to approving the rest.
- **Approving automatic payments** asks the student to sign in to Safepay or create an account: name, email, password, phone and a check that they aren't a robot. The page works for 15 minutes, not the hour in Safepay's documentation. The app says so beforehand, and a student who took longer starts again from their dashboard.
- **Cash while an approval page is open:** the app closes the plan at Safepay before it records the cash. The open page then answers "Plan is archived. Cannot subscribe to the Plan."
- **The first automatic payment** is taken within a minute or so of approving it. After a deposit nothing is taken at approval: the first one is planned for instalment 2's due date.
- **Later payments** come by themselves at the planned times (watched 3 minutes apart). After the last one Safepay ends the subscription, and nothing more is charged.
- **A declined automatic payment** is planned again for 24 hours later. The subscription's own status stays as it was, where the documentation says it becomes past due, so the app goes by the payments. The owner sees the reason Safepay gives.
- **Stopping** cancels the subscription and voids what was still planned, whether it is running, waiting for its first payment or between two tries of a declined one. Nothing was charged afterwards.
- **Refunds** made in Safepay are listed beside the payments. The app doesn't take them for payments.
- **A pause made in Safepay's dashboard** holds the next payment back, even when its day passes. Student and owner see that the payments are paused, and nobody can pay that instalment another way meanwhile. Safepay can't cancel a paused subscription. So when the owner stops it in the app it stays paused at Safepay, and the owner is told not to resume it there. When somebody resumed it anyway, the app stopped it for good at its next check.
- **Resuming after a payment's day has passed** makes Safepay take two payments within a minute or two: the one it held back, and one for the month that starts then. The app can't prevent that. It counts them as the next two instalments and goes on with the next date Safepay has planned. While payments are paused it warns the owner, and suggests stopping them in the app instead. With one instalment left, Safepay took one payment and ended the subscription.

Still open:
- what Safepay says once it has given up on a payment. By its documentation that is after the third try, which nobody could wait for here. The app expects a failed payment or an unpaid subscription, and then lets the student pay by hand;
- how notification signatures are computed (this needs a public address, so the first live or staging site settles it).

## 9. Goals, non-goals, anti-goals

**Goals**
- From sign-up to enrolled, and on to the last instalment, with nobody stepping in, for an academy with Safepay connected.
- The owner sees at a glance who has paid, what failed and why.

**Non-goals**
- Refunds or disputes inside the app.
- Raast in this release (Safepay offers it at 1%; a natural next step).
- Stripe, and ICL billing academies.

**Anti-goals** (a failure even if it works)
- A student is charged twice, charged after paying in cash, or charged after the owner stopped automatic payments.
- A student is enrolled without a real payment, or a real payment doesn't enroll them.
- A payment lands in another academy's account.
- A student is charged without having been told the amount and date beforehand.

## 10. Left to the builder

The exact Safepay API calls, database changes, how the regular check is scheduled (n8n already calls the app every 15 minutes), the wording of messages, and how the work is split into tasks.

## Sources

- Safepay docs: https://safepay-docs.netlify.app/ (express checkout, subscriptions, webhooks, test cards, sandbox, pricing FAQ)
- Safepay API reference: https://apidocs.getsafepay.com/ (plans, subscriptions, transactions, payments)
- Safepay pricing: https://getsafepay.pk/pricing
