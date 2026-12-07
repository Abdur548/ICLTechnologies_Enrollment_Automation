"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { SESSION_COOKIE, homeFor, setSessionCookie } from "@/lib/actor";
import { endSession, signIn } from "@/services/auth";
import { ValidationError } from "@/services/errors";

export type LoginState = { error?: string; email?: string };

export async function signInAction(_prev: LoginState, fd: FormData): Promise<LoginState> {
  const email = String(fd.get("email") ?? "");
  const password = String(fd.get("password") ?? "");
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

export async function signOut(): Promise<void> {
  const store = await cookies();
  const sid = store.get(SESSION_COOKIE)?.value;
  if (sid) await endSession(getDb(), sid);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}
