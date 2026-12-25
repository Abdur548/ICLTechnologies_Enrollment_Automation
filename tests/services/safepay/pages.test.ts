import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { disconnectSafepayAction, connectSafepayAction } from "@/app/app/actions";
import SettingsPage from "@/app/app/settings/page";
import StudentsPage from "@/app/app/students/page";
import { payAction } from "@/app/me/actions";
import EnrollPage from "@/app/me/enroll/[courseId]/page";
import StudentHomePage from "@/app/me/page";
import AfterPaymentPage from "@/app/me/pay/[enrollmentId]/done/page";
import PayPage from "@/app/me/pay/[enrollmentId]/page";
import { setDb, type Db } from "@/db/client";
import { safepayAccounts } from "@/db/schema";
import type { Actor } from "@/domain/permissions";
import { createCourse } from "@/services/courses";
import { recordInstalmentPayment } from "@/services/payments";
import { startCheckout } from "@/services/safepay/checkout";
import { checkPayments } from "@/services/safepay/sync";
import { NO_FUNDS } from "../../helpers/fake-safepay";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const signedIn = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("@/lib/actor", async (original) => ({ ...(await original<object>()), requireActor: async () => signedIn.actor }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`sent to ${url}`); }, useRouter: () => ({}) }));

let db: Db;
beforeEach(async () => {
  vi.stubEnv("APP_URL", "https://app.test");
  db = await createTestDb();
  setDb(db);
});
afterEach(() => {
  setDb(null);
  vi.restoreAllMocks();
});

const TICK = "I&#x27;ve cancelled its automatic payments";
const page = async (sentTo: string) =>
  renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve(Object.fromEntries(new URL(sentTo, "https://app.test").searchParams)) }));
const sentTo = (work: Promise<unknown>) => work.then(() => "nowhere", (e: Error) => e.message.replace("sent to ", ""));
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.set(name, value);
  return fd;
};

/** A student who has just approved automatic payments, with the bank still working on the first. */
async function withASlowBank() {
  const now = new Date();
  const { fake, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = actor;
  fake.approve(new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams.get("plan_id")!, "QUEUED");
  await checkPayments(db, enrollmentId, now);
  return { fake, params: Promise.resolve({ enrollmentId }), searchParams: Promise.resolve({}) };
}

test("a slow bank: every page says that the payment is being confirmed, and none has a button to pay again", async () => {
  const { params, searchParams } = await withASlowBank();
  const pages = {
    dashboard: await StudentHomePage({ searchParams }), pay: await PayPage({ params, searchParams }), "back from Safepay": await AfterPaymentPage({ params }),
  };
  for (const [name, page] of Object.entries(pages)) {
    const html = renderToStaticMarkup(page);
    expect(html, name).toMatch(/Confirming (your )?payment…/);
    expect(html, name).not.toMatch(/Finish payment setup|Continue to Safepay|nothing to pay/);
  }
});

test("a student who has paid isn't told that classes show \"once you're enrolled\"", async () => {
  const now = new Date();
  const { s, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = actor;
  const dashboard = async () => renderToStaticMarkup(await StudentHomePage({ searchParams: Promise.resolve({}) }));
  expect(await dashboard()).toContain("Once you&#x27;re enrolled, your next class shows here");
  await recordInstalmentPayment(db, s.owner, { enrollmentId, number: 1 }, now);
  const html = await dashboard();
  expect(html).not.toContain("Once you&#x27;re enrolled");
  expect(html).toContain("No classes coming up. When your teacher adds one, it shows here with its join link.");
});

test("before Safepay's page for automatic payments, the student is told how long it works and what to do when it stops", async () => {
  const now = new Date();
  const { s, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = actor;
  const told = "That page works for 15 minutes. If time runs out, come back here and start again.";
  const searchParams = Promise.resolve({});
  expect(renderToStaticMarkup(await PayPage({ params: Promise.resolve({ enrollmentId }), searchParams }))).toContain(told);
  const { courseId } = await createCourse(db, s.owner, {
    name: "GCSE Physics", startDate: "2027-01-05", endDate: "2099-04-01", priceMinor: 30000, paymentPlan: { kind: "equal", count: 3 }, teacherIds: [],
  });
  expect(renderToStaticMarkup(await EnrollPage({ params: Promise.resolve({ courseId }) }))).toContain(told);
});

test("back from Safepay while it can't be asked: they wait, and the log says why", async () => {
  const { fake, params } = await withASlowBank();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  fake.fault = 503;
  expect(renderToStaticMarkup(await AfterPaymentPage({ params }))).toContain("Confirming your payment…");
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ name: "SafepayError", status: 503 }));
});

test("a first automatic payment takes Safepay up to a minute, and the student is told so", async () => {
  const { params } = await withASlowBank();
  expect(renderToStaticMarkup(await AfterPaymentPage({ params }))).toContain("This can take a minute or two. Keep this page open.");
});

test("a declined payment that has been closed since still reads as declined, not as being confirmed", async () => {
  const now = new Date();
  const { fake, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = actor;
  const sub = fake.approve(new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams.get("plan_id")!, "RETRY");
  fake.setSubscription(sub, { status: "CANCELED" });
  fake.voidCharges(sub);
  const html = renderToStaticMarkup(await AfterPaymentPage({ params: Promise.resolve({ enrollmentId }) }));
  expect(html).toContain("Safepay couldn&#x27;t take that payment");
  expect(html).not.toContain("Confirming your payment");
});

test("the owner sees that an automatic payment failed, and what Safepay said about the card", async () => {
  const now = new Date();
  const { s, fake, actor, enrollmentId } = await safepayEnrollment(db, now);
  const sub = fake.approve(new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams.get("plan_id")!);
  await checkPayments(db, enrollmentId, now);
  fake.charge(sub, "RETRY", now);
  await checkPayments(db, enrollmentId, now);
  signedIn.actor = s.owner;
  const html = renderToStaticMarkup(await StudentsPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain('<span class="badge bad">Automatic payment failed</span>');
  expect(html).toContain(`Safepay&#x27;s answer for their card: “${NO_FUNDS}”`);
});

test("paused in Safepay's dashboard: the owner, and only the owner, is warned about resuming them there", async () => {
  const now = new Date();
  const { s, fake, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = actor;
  const sub = fake.approve(new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams.get("plan_id")!);
  const seenBy = async (who: Actor) => {
    signedIn.actor = who;
    const searchParams = Promise.resolve({});
    return renderToStaticMarkup(await (who.role === "student" ? StudentHomePage({ searchParams }) : StudentsPage({ searchParams })));
  };
  const warning = "Don&#x27;t resume them in Safepay once a payment&#x27;s day has passed: it would take two payments at once.";
  await checkPayments(db, enrollmentId, now);
  expect(await seenBy(s.owner)).toContain("Automatic payments on");
  expect(await seenBy(s.owner)).not.toContain(warning);
  fake.setSubscription(sub, { status: "PAUSED" });
  await checkPayments(db, enrollmentId, now);
  expect(await seenBy(s.owner)).toContain(warning);
  expect(await seenBy(actor)).toContain("Automatic payments paused in Safepay");
  expect(await seenBy(actor)).not.toContain(warning);
});

test("a student whom Safepay turns down for good isn't told to try again, and the log says why", async () => {
  const { fake, actor, enrollmentId } = await safepayEnrollment(db, new Date());
  signedIn.actor = actor;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  fake.intercept = async (method, path) => (method === "POST" && path.includes("/plans/") ? Response.json({ error: "amount: too small" }, { status: 400 }) : undefined);
  const back = decodeURIComponent(await sentTo(payAction(enrollmentId)));
  expect(back).toMatch(new RegExp(`^/me/pay/${enrollmentId}\\?error=.*trying again won't help`));
  expect(String(log.mock.calls)).toContain("amount: too small");
});

test("an owner whose old Safepay account is closed is asked to say so, and only then", async () => {
  const now = new Date();
  const { s, fake, actor, enrollmentId } = await safepayEnrollment(db, now);
  signedIn.actor = s.owner;
  fake.approve(new URL((await startCheckout(db, actor, enrollmentId, now)).url).searchParams.get("plan_id")!);
  await checkPayments(db, enrollmentId, now);
  expect(await page("/app/settings")).not.toContain(TICK);

  // While the keys work there is nothing to ask: the students' payments can simply be stopped.
  const running = await sentTo(disconnectSafepayAction(form({ cancelledThere: "on" })));
  expect(running).toContain("error=Automatic%20payments%20are%20still%20running%20for%201");
  expect(await page(running)).not.toContain(TICK);

  fake.revoke((await db.select().from(safepayAccounts))[0].publicKey);
  const next = fake.account();
  const refused = await sentTo(connectSafepayAction(form(next)));
  expect(decodeURIComponent(refused)).toContain("Safepay no longer accepts the keys we have");
  const asked = await page(refused);
  expect(asked.split(TICK).length - 1).toBe(2); // beside the new keys, and beside Disconnect
  expect(asked).toContain("<details open=\"\">");
  expect(await sentTo(connectSafepayAction(form({ ...next, cancelledThere: "on" })))).toMatch(/^\/app\/settings\?ok=/);
  expect(await db.select().from(safepayAccounts)).toMatchObject([{ publicKey: next.publicKey }]);
});
