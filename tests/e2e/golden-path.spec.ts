import { expect, test, type Page } from "@playwright/test";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date();
const plusDays = (n: number) => new Date(today.getTime() + n * 86_400_000);

async function signIn(page: Page, academy: string, email: string) {
  await page.goto("/login");
  await page.getByLabel("Academy code").fill(academy);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByRole("link", { name: "Sign-in link" }).first().click();
  await page.getByRole("button", { name: "Continue to your account" }).click();
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

test("an academy goes from setup to a student seeing their next class", async ({ page, request }) => {
  // 1. ICL admin creates the academy.
  await signIn(page, "", "admin@icl.test");
  await expect(page.getByRole("heading", { name: "Academies" })).toBeVisible();
  await page.getByLabel("Academy name").fill("Bright Tutors");
  await page.getByLabel("Code (used in links)").fill("bright");
  await page.getByLabel("Owner name").fill("Olivia Owner");
  await page.getByLabel("Owner email").fill("owner@bright.test");
  await page.getByRole("button", { name: "Create academy" }).click();
  await expect(page.getByText("Academy created")).toBeVisible();
  await signOut(page);

  // 2. The owner sets up a course, paid in 3 instalments, with repeating Tue/Thu classes.
  await signIn(page, "bright", "owner@bright.test");
  await page.getByRole("link", { name: "+ New course" }).click();
  await page.getByLabel("Course name").fill("GCSE Maths");
  await page.getByLabel(/Total price/).fill("300");
  await page.getByLabel("Starts", { exact: true }).fill(iso(today));
  await page.getByLabel("Ends", { exact: true }).fill(iso(plusDays(90)));
  await page.getByLabel("Number of monthly payments").fill("3");
  await page.getByLabel(/Olivia Owner/).check();
  await page.getByRole("button", { name: "Create course" }).click();
  await expect(page.getByText("Course created")).toBeVisible();
  await page.getByRole("link", { name: "Open" }).click();
  await page.getByLabel("Tue", { exact: true }).check();
  await page.getByLabel("Thu", { exact: true }).check();
  await page.getByLabel("Time", { exact: true }).fill("19:00");
  await page.getByLabel("From", { exact: true }).fill(iso(today));
  await page.getByLabel("To", { exact: true }).fill(iso(plusDays(30)));
  await page.getByLabel("Joining link (Zoom, Meet…)").fill("https://meet.example.com/gcse");
  await page.getByRole("button", { name: "Add classes" }).click();
  await expect(page.getByText("Classes added")).toBeVisible();

  // 3. A lead is added, and the details-form link goes out through the outbox.
  await page.getByRole("link", { name: "Leads" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Sara Khan");
  await page.getByLabel("Email", { exact: true }).fill("sara@example.com");
  await page.getByRole("button", { name: "Add lead" }).click();
  await expect(page.getByText("Lead added")).toBeVisible();
  // Jobs become readable after a short hold-back, so wait for it.
  let formUrl = "";
  await expect.poll(async () => {
    const outbox = await (await request.get("/api/n8n/outbox", { headers: { "x-icl-key": "e2e-n8n-key" } })).json();
    formUrl = outbox.jobs.find((j: { job: { kind: string } }) => j.job.kind === "details_link")?.job.data.formUrl ?? "";
    return formUrl;
  }, { timeout: 30_000, intervals: [1_000] }).not.toBe("");

  // 4. The parent fills in a 12-year-old's details and confirms with consent.
  await page.goto(new URL(formUrl).pathname);
  await page.getByLabel("Course").selectOption({ index: 1 });
  await page.getByLabel("Full name").fill("Ali Khan");
  await page.getByLabel("Date of birth").fill("2015-04-01");
  await page.getByLabel("Relationship").first().fill("mother");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Check and confirm" })).toBeVisible();
  await page.getByRole("checkbox").check();
  await page.getByLabel("Your full name").fill("Sara Khan");
  await page.getByRole("button", { name: "Confirm enrollment" }).click();
  await expect(page.getByText("place is confirmed")).toBeVisible();

  // 5. The owner marks the first instalment as paid, which enrolls Ali.
  await page.goto("/app/students");
  await page.getByRole("button", { name: "Mark as paid" }).first().click();
  await expect(page.getByText("Instalment 1 marked as paid")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Enrolled" })).toBeVisible();
  await signOut(page);

  // 6. Ali signs in with his mother's email and sees his next class with a join link.
  await signIn(page, "bright", "sara@example.com");
  await expect(page.getByRole("heading", { name: "Hello, Ali" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Join" }).first()).toHaveAttribute("href", "https://meet.example.com/gcse");
});
