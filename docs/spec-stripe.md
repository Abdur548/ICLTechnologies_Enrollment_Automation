# Stripe payments: design

Date: 7 Dec 2026 · Status: awaiting approval · Owner: Abdur (ICL Technologies)
Extends: `2026-12-06-enrollment-automation-design.md` (the core design). Where the two disagree, this document wins for payments.

Marked throughout: **[Decided]** = the product owner said so. **[Our call]** = proposed by us and not yet confirmed; the product owner can overturn it.

## 1. Intent

The whole journey, from lead to enrolled student to the last instalment, should run without anyone stepping in. The core app already enrolls a student when the first instalment is reported paid, then runs reminders. What it lacks is the payment itself. This design adds Stripe payments **inside the enrollment app**, so a parent can pay, the app knows the money arrived, and later instalments are collected without anyone chasing. [Decided]

**Why now:** the product's promise is that the owner only teaches. A pipeline that stops at "now someone sends a payment link and checks the bank" breaks that promise.

## 2. What changes from the core design

| Core design (§6) | Now |
|---|---|
| A separate payment service, built by a teammate, reports payments to the app. | Stripe is built into the enrollment app. [Decided] |
| The app asks the payment service for a link. | The app makes Stripe checkout itself. [Decided] |
| Instalments are each paid when the parent acts. | The first payment saves the card; **later instalments are charged automatically** on their due dates. [Decided] |
| "Mark as paid" until the payment service exists. | "Mark as paid" stays for cash, bank transfer and Pakistan (see §8). [Our call] |

Unchanged: **money never passes through ICL**; ICL takes **no commission or per-payment fee**; courses are paid in **instalments**; the **first payment enrolls** the student. [Decided]

The teammate's payment service: the app keeps its "payment confirmed" endpoint for any non-Stripe route (a Pakistani gateway, bank-transfer confirmation). Whether the teammate's work continues for those routes is for ICL to decide; nothing here depends on it.

## 3. How the money flows

**Each academy connects its own Stripe account** (Stripe Connect, standard accounts). Payments are created on the academy's account ("direct charges"): the money lands in the academy's Stripe balance and pays out to the academy's bank. The academy is the seller on the parent's card statement, and handles its own refunds and disputes in its own Stripe dashboard. ICL's platform account never holds the money and takes no application fee. [Decided: approach 1; Our call: standard accounts, direct charges]

Why standard accounts: the academy gets the full Stripe dashboard and owns the customer relationship, which matches "we manage, not hold". Stripe, not ICL, handles the academy's identity checks.

## 4. The journey

1. **Owner connects Stripe** once, from Settings: "Connect Stripe" sends them to Stripe's own sign-up or sign-in, then back to the app. Settings then shows whether the account can take payments. Only the owner can do this. [Our call]
2. **Family confirms** (already built). Before they agree, the confirm page now also says three things [Our call]:
   - the first payment is taken now;
   - later instalments are charged automatically to the same card;
   - the amounts, and "monthly, starting one month after your first payment".

   Agreeing records consent to automatic charges as its own consent, with its own time.

   **The instalment schedule starts when the first payment arrives.** [Decided]
   - The due dates of later instalments are set from the date of the first payment, not the date of confirming, so a late first payment never leaves later instalments already overdue.
   - A first payment marked by hand or waived sets the dates the same way.
3. **First payment.** "Pay now" opens Stripe's hosted checkout for instalment 1, on the academy's account. Stripe handles the card's security check (3-D Secure). Checkout saves the card for later use. The payment-request message links to the app, not straight to Stripe, so a link opened days later still works (Stripe checkout pages expire after 24 hours; the app makes a fresh one each time). [Our call]
4. **Confirmation.** The app enrolls the student only when **Stripe's signed notification** says the payment succeeded, never because the family landed on a "thank you" page. The "thank you" page says "we're confirming your payment" until the notification arrives. [Our call]
5. **Notice before each later charge.** The existing reminder 3 days before an instalment becomes: "We'll charge £X to the card ending 4242 on 1 March." [Our call]
6. **Automatic charge on the due date**, in the morning (09:00) in the academy's time zone, to the saved card, without the parent present. [Our call]
7. **If the charge fails** (declined, expired card, or the bank wants the parent to approve it): the parent is sent a link to pay that instalment themselves, which also saves the new card for later instalments. The existing overdue nudges (1 and 3 days after) and the owner's 7-day alert then run as today. **No automatic retry** in the first release: the link is the retry. [Our call]

## 5. What the owner can do

- See each instalment's state: due, paid (by card, or marked by hand), waived, failed (with Stripe's reason in plain words), refunded.
- Mark as paid, or waive, as today. Neither is ever also charged.
- **Stop automatic charges** for one student (they left, or they pay another way). Later instalments then wait for "Pay now" links or hand marking. Pausing a student (hiding class links) does **not** stop charges by itself. [Our call]
- Refunds and disputes are done in the academy's Stripe dashboard. The app shows a refunded instalment as refunded and does not un-enroll the student; that stays the owner's decision. [Our call]
- **Links and the saved card** [Our call]:
  - Pay links in messages can only pay one named instalment. Every message that needs one carries a fresh link that lasts 7 days, so a forwarded or old link can never do more than pay that instalment.
  - **Changing the saved card needs a sign-in.** The parent or adult student signs in with the usual email link and changes the card from their page.
  - Paying an instalment through a link also saves that card for later instalments.

### Students already part-way through a course [Decided]

This covers anyone who confirmed before their academy connected Stripe, or before this feature shipped. They never agreed to automatic charges, so none are made.
- **The opt-in message.** Once the academy can take payments, each of them (the payer) gets one message: "Pay future instalments automatically? Save your card here."
- **Agreeing.** This records consent to automatic charges and saves the card. From then on, their remaining instalments are charged on their existing due dates, with the usual notice 3 days before.
- **Until they agree,** they get "Pay now" links for each instalment, and the overdue nudges run as today.

## 6. Rules that must always hold

- **Never charge twice** for one instalment, even if the scheduled charge runs twice at once, or a family pays by link while the automatic charge runs. The app records a charge in progress for each instalment before it calls Stripe, and starts no second charge while one is in progress. If two payments for the same instalment still succeed, the second one is refunded automatically and the owner is told.
- **Never charge** a paid, waived or refunded instalment, an instalment of a student whose automatic charges are stopped, or any instalment of an academy that is switched off.
- **Never charge the wrong academy:** every charge is made on the Stripe account of the academy that owns the enrollment.
- **No card details touch ICL's systems.** Cards are typed only into Stripe's pages; the app stores Stripe's references (customer, saved card, payment) and the card's brand and last four digits for display.
- **A payment is real only when Stripe's signed notification says so.** Unsigned or mismatched notifications are ignored.

## 7. Messages

New or changed message kinds, sent by n8n like the rest: payment request (links to the app's pay page), upcoming charge notice (replaces the 3-day instalment reminder when automatic charges are on), payment failed (with the pay link), and payment received (to the payer, for each instalment). The owner's "new paid student" notice is unchanged. [Our call]

## 8. Countries

- **UK (GBP) and UAE (AED):** Stripe works for academies in both. [Our call: per Stripe's country list]
- **Pakistan (PKR):** Stripe does not support merchants in Pakistan. "Connect Stripe" is not offered to Pakistani academies; they use "Mark as paid" and the payment-confirmed endpoint, as today. [Decided: constraint already in the core design]
- An academy that has not connected Stripe works exactly as today.

## 9. Goals, non-goals, anti-goals

**Goals**
- From lead to enrolled with nobody stepping in, for an academy with Stripe connected.
- Later instalments collected on time without the owner chasing.
- The owner sees at a glance who has paid, what failed and why.

**Non-goals**
- Holding money, taking a cut, or ICL billing academies through Stripe (ICL still invoices academies outside the app).
- Refunds or disputes inside the app.
- Payment routes other than Stripe in this piece of work.

**Anti-goals** (a failure even if it works)
- A parent is charged twice, charged after paying by hand, or charged after the owner stopped charges.
- A student is enrolled without a real payment, or a real payment does not enroll them.
- A charge lands in another academy's account.
- A parent is charged without having been told the amount and date beforehand.

## 10. Testing

Built and tested against **Stripe test mode**: test card numbers, including cards that decline and cards that demand the bank's approval. Automated tests do not call Stripe; they feed the app Stripe-shaped notifications. A manual run in test mode walks one academy from connecting Stripe to an automatic second instalment. ICL needs a Stripe platform account with Connect turned on, in test mode, to do this.

## 11. Left to the builder

How the scheduled charge is triggered (an endpoint n8n calls hourly, or another scheduler), the exact Stripe API calls and webhook events, database changes, how failure reasons are worded, and how the work is split into tasks.
