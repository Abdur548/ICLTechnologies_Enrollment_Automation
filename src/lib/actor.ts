import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db/client";
import type { Actor, Role } from "@/domain/permissions";
import { getActor } from "@/services/auth";
import { ForbiddenError, NotFoundError } from "@/services/errors";

export const SESSION_COOKIE = "sid";

/** Store a new session in the browser: http-only, 30 days, secure over HTTPS. */
export async function setSessionCookie(sessionToken: string): Promise<void> {
  const proto = (await headers()).get("x-forwarded-proto");
  (await cookies()).set(SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" || proto === "https",
    path: "/",
    maxAge: 30 * 86_400,
  });
}

/** The caller's IP address as the proxy reports it, for consent records. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown";
}

export async function currentActor(): Promise<Actor | null> {
  const sid = (await cookies()).get(SESSION_COOKIE)?.value;
  return sid ? getActor(getDb(), sid) : null;
}

/** The signed-in actor, or a redirect to sign-in. Pass roles to restrict the page. */
export async function requireActor(...roles: Role[]): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect("/login");
  if (roles.length && !roles.includes(actor.role)) redirect(homeFor(actor));
  return actor;
}

export function homeFor(actor: Actor): string {
  if (actor.role === "admin") return "/admin";
  if (actor.role === "student") return "/me";
  return "/app";
}

/** Run a page's service call; a service NotFoundError becomes the 404 page. */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) notFound();
    throw e;
  }
}
