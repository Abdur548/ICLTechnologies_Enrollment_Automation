"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { SESSION_COOKIE, homeFor } from "@/lib/actor";
import { consumeLoginLink, endSession, getActor, requestLoginLink } from "@/services/auth";

export type LoginState = { sent: boolean; devLinks: string[]; error?: string };

export async function sendLoginLink(_prev: LoginState, fd: FormData): Promise<LoginState> {
  const email = String(fd.get("email") ?? "").trim();
  const academy = String(fd.get("academy") ?? "").trim().toLowerCase() || null;
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return { sent: false, devLinks: [], error: "Enter your email address." };
  const { devLinks } = await requestLoginLink(getDb(), academy, email);
  return { sent: true, devLinks };
}

export async function verifyLogin(fd: FormData): Promise<void> {
  const token = String(fd.get("token") ?? "");
  const db = getDb();
  const result = await consumeLoginLink(db, token);
  if (!result) redirect("/login?error=That sign-in link has expired or was already used. Ask for a new one.");
  const proto = (await headers()).get("x-forwarded-proto");
  (await cookies()).set(SESSION_COOKIE, result.sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || proto === "https",
    path: "/",
    maxAge: 30 * 86_400,
  });
  const actor = await getActor(db, result.sessionToken);
  redirect(actor ? homeFor(actor) : "/login");
}

export async function signOut(): Promise<void> {
  const store = await cookies();
  const sid = store.get(SESSION_COOKIE)?.value;
  if (sid) await endSession(getDb(), sid);
  store.delete(SESSION_COOKIE);
  redirect("/login");
}
