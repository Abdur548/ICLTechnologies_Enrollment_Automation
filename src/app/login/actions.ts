"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { SESSION_COOKIE, currentActor, homeFor, setSessionCookie } from "@/lib/actor";
import { devLink, messageFor, withParam } from "@/lib/actions";
import { endSession, requestPasswordReset, setPasswordWithToken, signIn, signUpStudent, verifyEmail } from "@/services/auth";
import { ValidationError } from "@/services/errors";

export type LoginState = { error?: string; email?: string };
export type SignUpState = { error?: string; values?: { name: string; email: string; phone: string } };

/** A form value exactly as typed (passwords are never trimmed; the services tidy the rest). */
const field = (fd: FormData, name: string) => String(fd.get(name) ?? "");
const LINK_USED = "This link has expired or has already been used.";

export async function signInAction(_prev: LoginState, fd: FormData): Promise<LoginState> {
  const email = field(fd, "email");
  const password = field(fd, "password");
  let home: string;
  try {
    const { sessionToken, actor } = await signIn(getDb(), email, password);
    await setSessionCookie(sessionToken);
    home = homeFor(actor);
  } catch (e) {
    if (e instanceof ValidationError) return { error: e.message, email };
    throw e;
  }
  redirect(home);
}

/** A new student creates their account on their academy's join page and lands on their dashboard, signed in. */
export async function signUpAction(academySlug: string, _prev: SignUpState, fd: FormData): Promise<SignUpState> {
  const values = { name: field(fd, "name"), email: field(fd, "email"), phone: field(fd, "phone") };
  let next = withParam("/me", "ok", "Account created");
  try {
    const { sessionToken, devLinks } = await signUpStudent(getDb(), academySlug, { ...values, password: field(fd, "password") });
    await setSessionCookie(sessionToken);
    if (devLinks[0]) next = withParam(next, "dev", devLinks[0]);
  } catch (e) {
    const error = messageFor(e);
    if (error === null) throw e;
    return { error, values };
  }
  redirect(next);
}

/** The confirm-email page's button. It is a POST, so a mail scanner that opens the emailed link does not use it up. */
export async function confirmEmailAction(fd: FormData): Promise<void> {
  if (!(await verifyEmail(getDb(), field(fd, "token")))) {
    redirect(withParam("/verify-email", "error", `${LINK_USED} Sign in and press Resend email to get a new one.`));
  }
  const actor = await currentActor();
  redirect(actor ? withParam(homeFor(actor), "ok", "Email confirmed") : withParam("/login", "ok", "Email confirmed. Sign in to enroll."));
}

/** Email a reset link. The answer is the same whether or not the email has an account. */
export async function requestResetAction(fd: FormData): Promise<void> {
  const { devLinks } = await requestPasswordReset(getDb(), field(fd, "email"));
  const sent = "If that email has an account, we've sent it a link to set a new password.";
  redirect(withParam("/forgot-password", "ok", sent + devLinks.map((url) => devLink("Reset link (dev)", url)).join("")));
}

/** Set a new password from a reset or invite link, then go home signed in. */
export async function resetPasswordAction(fd: FormData): Promise<void> {
  const token = field(fd, "token");
  let done: Awaited<ReturnType<typeof setPasswordWithToken>>;
  try {
    done = await setPasswordWithToken(getDb(), token, field(fd, "password"));
  } catch (e) {
    const error = messageFor(e);
    if (error === null) throw e;
    redirect(withParam(withParam("/reset-password", "token", token), "error", error));
  }
  if (!done) redirect(withParam("/forgot-password", "error", `${LINK_USED} Ask for a new one below.`));
  await setSessionCookie(done.sessionToken);
  redirect(withParam(homeFor(done.actor), "ok", "Password set"));
}

export async function signOut(): Promise<void> {
  const store = await cookies();
  const sid = store.get(SESSION_COOKIE)?.value;
  if (sid) await endSession(getDb(), sid);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}
