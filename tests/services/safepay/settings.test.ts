import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { disconnectSafepayAction, connectSafepayAction } from "@/app/app/actions";
import SettingsPage from "@/app/app/settings/page";
import { setDb, type Db } from "@/db/client";
import { safepayAccounts } from "@/db/schema";
import { startCheckout } from "@/services/safepay/checkout";
import { checkPayments } from "@/services/safepay/sync";
import { safepayEnrollment } from "../../helpers/safepay";
import { createTestDb } from "../../helpers/test-db";

const signedIn = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("@/lib/actor", () => ({ requireActor: async () => signedIn.actor }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`sent to ${url}`); } }));

let db: Db;
beforeEach(async () => {
  vi.stubEnv("APP_URL", "https://app.test");
  db = await createTestDb();
  setDb(db);
});
afterEach(() => setDb(null));

const TICK = "I&#x27;ve cancelled its automatic payments";
const page = async (sentTo: string) =>
  renderToStaticMarkup(await SettingsPage({ searchParams: Promise.resolve(Object.fromEntries(new URL(sentTo, "https://app.test").searchParams)) }));
const sentTo = (work: Promise<unknown>) => work.then(() => "nowhere", (e: Error) => e.message.replace("sent to ", ""));
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.set(name, value);
  return fd;
};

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
