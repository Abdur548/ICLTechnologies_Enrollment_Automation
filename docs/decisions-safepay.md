# Safepay: decisions made while building

The design is [spec-safepay.md](spec-safepay.md). These are the calls it didn't settle, made while building and testing from 23 to 25 December 2026, and what each costs if it turns out wrong. The last section lists the small gaps that were left as they are.

## Paying and approving

1. **A course whose price doesn't divide evenly takes two steps at Safepay:** one for the odd first instalment, one to approve the rest. *If wrong:* one more page for those students.
2. **An unfinished payment is opened again, never replaced,** also when the student left at the bank's code step. *If wrong:* none seen, checked live.
3. **A payment in a state Safepay doesn't document blocks a new one** until it is settled or a day old, so nobody pays twice. *If wrong:* a student could wait up to a day.
4. **Pressing Pay when an earlier payment has just gone through** leads to our "Payment received" page, not on to Safepay. *If wrong:* one more click before approving the rest.
5. **While the bank has only authorised a payment, the Pay button still shows.** Pressing it says that Safepay is still working on it. *If wrong:* a confusing button for a few seconds.
6. **A payment is dated when we first see it confirmed,** because Safepay's answer has no time of payment. *If wrong:* somebody who pays just before midnight and closes the tab may have a schedule that starts a day later.
7. **A first automatic payment that was declined or never finished is closed at Safepay two hours after the student last opened its page.** Otherwise Safepay tries the card again the next day, unannounced. *If wrong:* the student has to press Pay again.
8. **A plan is closed before the app looks for approvals to stop,** so nobody can approve it in between. A plan that turns out to be closed is replaced by a new one. *If wrong:* none seen.
9. **What a student is sent to is saved only if it is still their next step,** because the owner may mark it as paid in the meantime. *If wrong:* none seen.
10. **Approving after midnight on a page opened before it** moves the first charge by a day. *If wrong:* one student is charged a day later than the date they were shown.
11. **"That page works for 15 minutes"** is a sentence of ours that wasn't in the approved texts. It is what we measured; Safepay's documentation says up to an hour. *If wrong:* one sentence to take out.
12. **Course names are cut down to plain letters, digits and single spaces on Safepay's page,** because Safepay refuses anything else. *If wrong:* a plainer name there.
13. **Two wrong lines found in the live run were corrected:** a one-off class shown as weekly on the course card, and "Once you're enrolled" shown to a student who had already paid. *If wrong:* two sentences to put back.

## Following automatic payments

14. **The nth automatic payment pays the nth instalment.** A payment the owner has refunded keeps its place. If somebody settled that instalment another way, the payment counts as extra and the owner is told to refund it. *If wrong:* the owner marks an instalment by hand.
15. **The last payment Safepay tried has the final word,** not the subscription's status, which stays the same after a decline. *If wrong:* automatic payments stop early and the student pays the rest one by one.
16. **The next date is the first payment Safepay has planned.** The end of its billing period can point past it. *If wrong:* a wrong date on the dashboard and in reminders until the next check.
17. **A payment planned for later isn't "being taken" yet,** and one that hasn't settled after a day no longer counts as such. *If wrong:* none seen, checked live.
18. **An entry for Rs 0 isn't a payment.** *If wrong:* none.
19. **The notice before a charge also goes out while automatic payments are paused in Safepay or being stopped,** because Safepay may charge after all. *If wrong:* now and then a student hears of a charge that doesn't come.
20. **After a failure the student gets our own advice** (check the card, Safepay will try again in a day or two). Only the owner sees the reason Safepay gives. *If wrong:* one more line on the student's page.
21. **If Safepay ends a failing student's automatic payments by itself, the student isn't told at once.** The usual reminders with a payment link take over. *If wrong:* they hear at the next reminder.
22. **"Needs attention" stays on while something is overdue** after Safepay has given up. Only the owner sees these signs, not the teachers. *If wrong:* none.
23. **Refunds made in Safepay aren't shown in the app,** as in the design. *If wrong:* the owner looks in Safepay's dashboard.

## Stopping and pausing

24. **Only the owner can stop automatic payments.** A student who wants out asks the academy, as in the design. *If wrong:* they have to reach the owner before the next charge.
25. **Stop has no confirmation step and no way back to automatic payments.** The student pays the rest one by one. *If wrong:* a stop pressed by mistake can't be undone, but costs nobody money.
26. **"Pause" on the Students page doesn't pause payments.** It stops class messages only, and the page says so. *If wrong:* an owner who meant to stop payments has to press Stop as well.
27. **After every stop the app looks at Safepay a second time,** to see that it worked and to catch a payment made in between. *If wrong:* two or three requests too many.
28. **The owner is told about a stop that doesn't work after a day of trying.** Until Safepay confirms it, nobody can pay those instalments another way. *If wrong:* the owner hears a day late.
29. **Payments that somebody resumes in Safepay after a stop are stopped again during the first week only.** After that the app no longer asks about them. *If wrong:* a later resume goes unnoticed here. The owner was told not to do it.
30. **Payments that are already paused in Safepay stay paused after a stop,** because Safepay refuses to cancel or change them. The owner is told not to resume them, now and then twice. *If wrong:* one message too many.
31. **While payments are paused in Safepay, the owner's page warns against resuming them there after a payment's day,** because Safepay then takes two payments at once. That text wasn't in the approved ones. *If wrong:* one sentence to take out.

## Cash and marking by hand

32. **"Mark as paid" waits while the student's first automatic payment may be under way:** the owner is asked to try again in a minute. *If wrong:* the owner waits a minute.
33. **A payment page that is already open can still be paid after the owner has taken cash.** Safepay has no way to close it, so the owner is told to refund that payment. *If wrong:* a refund by hand.
34. **"Mark as paid" on something the student has just paid by card** says that it was already paid and that nothing changed. *If wrong:* none.

## Keys, and leaving Safepay

35. **When Safepay refuses a key check, the app says which key is wrong,** whatever the exact refusal. *If wrong:* an owner whose Safepay account isn't active yet may be told to copy the key again.
36. **New keys can be entered while Safepay is connected.** An empty shared secret keeps the saved one, as long as the app can still read it. *If wrong:* none.
37. **Payments started with the old keys of the same account still count.** What proves them is that account's secret, not the public key. *If wrong:* none found.
38. **The owner hears that Safepay rejects the keys as soon as a student tries to pay,** not only at the regular check. *If wrong:* none.
39. **Before an academy leaves its Safepay account or is switched off, everything students opened in the last four days is checked and closed there.** *If wrong:* it takes a few seconds, and while Safepay is down the owner has to try again later.
40. **When Safepay no longer accepts the keys while automatic payments run, the owner may say in Settings that the old account won't charge anybody again.** This was added to the design. *If wrong:* an owner who ticks it without cancelling at Safepay leaves students being charged unseen.
41. **Those students then pay one instalment at a time,** also with a new Safepay account, because they agreed to automatic payments in the old one. *If wrong:* more pressing for them.
42. **Payments started with an account the app can no longer ask are skipped by the regular check.** *If wrong:* none.

## Going live

43. **Test payments never hold up going live.** They end when the live keys are connected. *If wrong:* none, test mode charges nobody.
44. **Students enrolled with test cards stay enrolled when a site goes live.** *If wrong:* the owner removes them by hand.
45. **A live site may be set to test mode.** Live keys don't work there, so the owner notices at once. *If wrong:* a live site that takes test cards.
46. **All three ways of signing notifications in Safepay's documentation are accepted until a public site shows which one is real.** *If wrong:* payments are noticed at the next regular check instead of at once.
47. **In test mode the shared secret may be left out, and then every notification is refused,** because nothing proves who sent it. *If wrong:* test payments are seen up to 15 minutes later.
48. **The reminders request may take 60 seconds, and waits at most 40 of them for Safepay,** so reminders go out even when Safepay is slow. *If wrong:* some payments are checked a run later.
49. **Some checks go on after a page has answered,** which is fine on an ordinary server. Where the site will run isn't decided. *If wrong:* on a host that stops work at once, the next check does it again.
50. **The lock that keeps two changes to one student's payments apart is tested by the statements the app sends,** not with two connections, because this computer has no PostgreSQL server. *If wrong:* a mistake in the locking would show only on the live site.

## For developers

51. **The number of payments goes to Safepay as `number_of_billing_cycles` only.** It refuses `billing_cycles`, which its documentation also names. *If wrong:* none, checked live.
52. **`checkPayments` also reports `processing` and `unstarted`,** because `startCheckout` needs them and asking twice would leave a gap. *If wrong:* none.
53. **Connecting and disconnecting live in `connection.ts`,** not in `accounts.ts` as planned. *If wrong:* none.
54. **The test database is made once per file and emptied per test,** which cut the suite from 75 to 24 seconds. *If wrong:* a test could see another's leftovers, which `tests/helpers/test-db.test.ts` guards against.
55. **The stand-in for Safepay and `scripts/safepay-probe.ts` can do a little more than planned,** such as wrong amounts, stopping and watching. *If wrong:* none, test code only.
56. **The boxes in [plan-safepay.md](plan-safepay.md) stay unticked,** as in the other plans here. The commits say what is done. *If wrong:* none.
57. **How the new pages look was checked in a browser, not by the independent review.** *If wrong:* cosmetic.

## Small gaps, left as they are

- The return page can say "Payment received" after a payment of the wrong amount, or when somebody opens it again much later, even if a payment has failed since. The dashboard shows how things stand.
- Cash can't be recorded for a student with an old unfinished approval while Safepay is down or rejects the keys. Ways out: enter the keys again, disconnect, or wait.
- A payment made twice keeps "Needs attention" on for good, because the app can't see the refund.
- A subscription paused in Safepay's dashboard could be ended for good by resuming and cancelling it in one go when no payment is overdue. Today the app leaves it paused and tells the owner not to resume it.
- If a site loses its `SECRETS_KEY` while automatic payments run, "Disconnect Safepay" shows the general error page. Way out: enter the Safepay keys again in Settings.
- A single class moved to another day still shows on the course card as if it were weekly, until it has passed.
- The owner's Students table is wider than a phone's screen and scrolls sideways.
- Looking up payments has no database index of its own yet. That matters only with many thousands of students.
