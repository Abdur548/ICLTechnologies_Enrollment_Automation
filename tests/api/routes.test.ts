import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTestDb } from "../helpers/test-db";
import { seedAcademy, type Seed } from "../helpers/fixtures";
import { confirmedEnrollment } from "../helpers/flows";
import { standInForSafepay, WEBHOOK_SECRET } from "../helpers/safepay";
import { setDb, type Db } from "@/db/client";
import { academies, instalments, outbox } from "@/db/schema";
import { GET as outboxGET } from "@/app/api/n8n/outbox/route";
import { GET as remindersGET } from "@/app/api/n8n/reminders/route";
import { POST as sentPOST } from "@/app/api/n8n/sent/route";
import { POST as paymentPOST } from "@/app/api/payments/confirmed/route";
import { POST as safepayPOST } from "@/app/api/safepay/webhook/route";
import { checkApiKey } from "@/lib/api-key";
import { connectSafepay } from "@/services/safepay/connection";
import { startCheckout } from "@/services/safepay/checkout";

const N8N = "n8n-test-key";
const PAY = "payments-test-key";
let db: Db;
let s: Seed;

beforeEach(async () => {
  process.env.N8N_API_KEY = N8N;
  process.env.PAYMENTS_API_KEY = PAY;
  db = await createTestDb();
  s = await seedAcademy(db);
  setDb(db);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setDb(null);
});

const req = (path: string, key: string | null, body?: unknown) =>
  new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(key ? { "x-icl-key": key } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("API keys", () => {
  test.each([
    ["outbox", () => outboxGET(req("/api/n8n/outbox", null))],
    ["reminders", () => remindersGET(req("/api/n8n/reminders", null))],
    ["sent", () => sentPOST(req("/api/n8n/sent", null, {}))],
    ["payments", () => paymentPOST(req("/api/payments/confirmed", null, {}))],
  ])("%s needs a key", async (_, call) => {
    expect((await call()).status).toBe(401);
  });
  test("each service's key works only on its own routes", async () => {
    expect((await outboxGET(req("/api/n8n/outbox", PAY))).status).toBe(401);
    expect((await paymentPOST(req("/api/payments/confirmed", N8N, {}))).status).toBe(401);
  });
  test("checkApiKey rejects an empty expected key", () => {
    expect(checkApiKey(req("/", ""), "")).toBe(false);
  });
});

describe("n8n routes", () => {
  test("outbox pages through jobs after a cursor", async () => {
    await confirmedEnrollment(db, s, new Date("2027-01-10T10:00:00Z"));
    await db.update(outbox).set({ createdAt: new Date(Date.now() - 60_000) }); // past the hold-back
    const res = await outboxGET(req("/api/n8n/outbox?after=0&limit=1", N8N));
    expect(res.status).toBe(200);
    const { jobs } = await res.json();
    expect(jobs).toHaveLength(1);
    const next = await (await outboxGET(req(`/api/n8n/outbox?after=${jobs[0].id}`, N8N))).json();
    expect(next.jobs.map((j: { job: { kind: string } }) => j.job.kind)).toEqual(["payment_request"]);
  });
  test("reminders returns a job list", async () => {
    const res = await remindersGET(req("/api/n8n/reminders", N8N));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jobs: expect.any(Array) });
  });
  test("sent accepts email and whatsapp and rejects anything else", async () => {
    expect((await sentPOST(req("/api/n8n/sent", N8N, { key: "k", channel: "email", status: "sent" }))).status).toBe(204);
    expect((await sentPOST(req("/api/n8n/sent", N8N, { key: "k", channel: "sms", status: "sent" }))).status).toBe(400);
  });
});

describe("with a student on Safepay's page", () => {
  /** They enrolled and opened the page on Sunday. Their reminder for instalment 1 goes out on Monday at 9:00. */
  const SUNDAY = new Date("2027-01-10T10:00:00Z");
  const MONDAY = new Date("2027-01-11T09:05:00Z");

  async function paying() {
    const fake = standInForSafepay(SUNDAY);
    const keys = fake.account();
    await db.update(academies).set({ country: "PK", currency: "PKR" }).where(eq(academies.id, s.academy.id));
    await connectSafepay(db, s.owner, { ...keys, webhookSecret: WEBHOOK_SECRET }, SUNDAY);
    const { actor, enrollmentId } = await confirmedEnrollment(db, s, SUNDAY);
    const planId = new URL((await startCheckout(db, actor, enrollmentId, SUNDAY)).url).searchParams.get("plan_id")!;
    vi.useFakeTimers({ now: MONDAY, toFake: ["Date"] });
    return { fake, planId, publicKey: keys.publicKey, enrollmentId };
  }
  const reminders = async () => {
    const res = await remindersGET(req("/api/n8n/reminders", N8N));
    expect(res.status).toBe(200);
    return ((await res.json()) as { jobs: { kind: string }[] }).jobs.map((j) => j.kind);
  };

  test("whoever has just paid isn't chased", async () => {
    const { fake, planId } = await paying();
    expect(await reminders()).toContain("instalment_overdue");
    fake.approve(planId);
    expect(await reminders()).not.toContain("instalment_overdue");
  });

  test("reminders go out even when Safepay can't be reached", async () => {
    const { fake } = await paying();
    fake.fault = "unreachable";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await reminders()).toContain("instalment_overdue");
    expect(log).toHaveBeenCalled();
  });

  test("Safepay's notification needs its signature, over the body exactly as it was sent", async () => {
    const { fake, planId, publicKey, enrollmentId } = await paying();
    fake.approve(planId);
    const body = `{ "merchant_api_key": "${publicKey}",  "data": { "plan_id" : "${planId}" } }\n`;
    const post = (signature: string) =>
      safepayPOST(new Request("http://localhost/api/safepay/webhook", { method: "POST", headers: { "x-sfpy-signature": signature }, body }));
    expect((await post("0".repeat(128))).status).toBe(401);
    expect((await post(createHmac("sha512", WEBHOOK_SECRET).update(body).digest("hex"))).status).toBe(200);
    const [first] = await db.select().from(instalments).where(eq(instalments.enrollmentId, enrollmentId)).orderBy(instalments.number);
    expect(first.status).toBe("paid");
  });
});

describe("payment route", () => {
  test("a confirmation reported twice is paid once", async () => {
    const { enrollmentId } = await confirmedEnrollment(db, s, new Date("2027-01-10T10:00:00Z"));
    const body = { enrollmentId, instalmentNumber: 1, externalRef: "pi_123" };
    const first = await paymentPOST(req("/api/payments/confirmed", PAY, body));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ alreadyPaid: false, enrolledNow: true });
    expect(await (await paymentPOST(req("/api/payments/confirmed", PAY, body))).json()).toEqual({ alreadyPaid: true, enrolledNow: false });
  });
  test("an unknown enrollment is 404 and a bad body is 400", async () => {
    expect((await paymentPOST(req("/api/payments/confirmed", PAY, { enrollmentId: "00000000-0000-0000-0000-000000000000", instalmentNumber: 1, externalRef: "x" }))).status).toBe(404);
    expect((await paymentPOST(req("/api/payments/confirmed", PAY, { enrollmentId: "nope" }))).status).toBe(400);
  });
});
