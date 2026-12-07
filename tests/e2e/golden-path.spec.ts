import { expect, test, type Page } from "@playwright/test";

/** The demo accounts (scripts/demo-data.ts) all use pass123. */
async function signIn(page: Page, email: string, password = "pass123") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

test("a student signs up, enrolls with the demo payment, and appears on the teacher's, owner's and admin's sides", async ({ page }) => {
  // 1. Zara signs up on the academy's page and confirms her email (locally the link is shown on screen).
  await page.goto("/join/demo");
  await expect(page.getByRole("heading", { name: "Join ICL Demo Academy" })).toBeVisible();
  await page.getByLabel("Full name").fill("Zara Ahmed");
  await page.getByLabel("Email").fill("zara@example.com");
  await page.getByLabel("WhatsApp number").fill("07911 123456");
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Hello, Zara" })).toBeVisible();
  await expect(page.getByText("Confirm your email to enroll")).toBeVisible();
  await page.getByRole("link", { name: "Confirm email (dev link)" }).click();
  await page.getByRole("button", { name: "Confirm my email" }).click();
  await expect(page.getByText("Email confirmed")).toBeVisible();
  await expect(page.getByText("Confirm your email to enroll")).toHaveCount(0);

  // 2. She enrolls in O Level Chemistry and pays the first of three instalments with the demo payment.
  await page.getByRole("link", { name: "Enroll in O Level Chemistry" }).click();
  await expect(page.getByRole("heading", { name: "Enroll in O Level Chemistry" })).toBeVisible();
  await page.getByLabel("Date of birth").fill("2010-05-01");
  await page.getByLabel("I agree to ICL Demo Academy's terms").check();
  await page.getByLabel("I agree to my details being used to send me class and payment messages").check();
  await page.getByRole("button", { name: "Pay £100.00 and enroll (demo — no card needed)" }).click();
  await expect(page.getByText("You're enrolled in O Level Chemistry")).toBeVisible();
  const hero = page.locator(".hero");
  await expect(hero.getByRole("heading", { name: "Coming up" })).toBeVisible();
  await expect(hero.getByRole("link", { name: "Join" })).toHaveAttribute("href", "https://meet.google.com/demo-chem");
  await expect(hero.getByRole("timer")).toContainText(/Starts in|Happening now/);
  await expect(page.locator(".payments").getByText("Paid", { exact: true })).toBeVisible();
  await signOut(page);

  // 3. Hadi, who teaches the course, sees her on the course's student list.
  await signIn(page, "hadi@gmail.com");
  await page.getByRole("link", { name: "Open" }).click();
  await expect(page.getByRole("heading", { name: "Students" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Zara Ahmed" })).toBeVisible();
  await signOut(page);

  // 4. The owner: the sign-up who hasn't enrolled is listed; Zara is enrolled, not a waiting sign-up.
  await signIn(page, "nizami@gmail.com");
  await page.getByRole("link", { name: "Sign-ups" }).click();
  await expect(page.getByRole("heading", { name: "Sign-ups" })).toBeVisible();
  await expect(page.getByRole("row", { name: /sma@gmail\.com/ })).toContainText("Not enrolled yet");
  await expect(page.getByRole("row", { name: /Zara Ahmed/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Students" }).click();
  await expect(page.getByRole("row", { name: /Zara Ahmed/ })).toContainText("Enrolled");
  await signOut(page);

  // 5. The ICL admin sees the academy's numbers: 2 sign-ups, 1 enrolled.
  await signIn(page, "tabish@gmail.com");
  const academy = page.getByRole("row", { name: /ICL Demo Academy/ });
  await expect(academy.getByRole("cell").nth(3)).toHaveText("2");
  await expect(academy.getByRole("cell").nth(4)).toHaveText("1");
});
