import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { InvalidPlanError } from "@/domain/instalments";
import { InvalidTransitionError } from "@/domain/lifecycle";
import { InvalidRecurrenceError } from "@/domain/recurrence";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/errors";
import { SafepayError } from "@/services/safepay/client";

/** Words a person can act on, for the errors services raise on purpose. Anything else is a bug and is rethrown. */
export function messageFor(e: unknown): string | null {
  if (e instanceof ValidationError) return e.message === e.code ? e.code.replace(/_/g, " ") : e.message;
  if (e instanceof InvalidPlanError || e instanceof InvalidRecurrenceError) return e.message;
  if (e instanceof InvalidTransitionError) return "That step has already been done.";
  if (e instanceof NotFoundError) return "Not found.";
  if (e instanceof ForbiddenError) return "You are not allowed to do that.";
  if (e instanceof SafepayError) {
    console.error(e); // these words don't say what went wrong, so leave that where we can find it
    if (e.keysRejected) {
      return "Card payments aren't working at this academy right now, because Safepay no longer accepts its keys. The owner can enter them again in Settings.";
    }
    return e.refused
      ? "Safepay didn't accept that, and trying again won't help. The academy can ask ICL to look into it."
      : "Safepay isn't answering right now. Try again in a few minutes.";
  }
  if (e instanceof Error && /unique|duplicate/i.test(e.message)) return "That already exists.";
  return null;
}

export const withParam = (path: string, key: string, value: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;

/**
 * Run a form's work. On a known error, go back to `path` with ?error=…; otherwise refresh `path`
 * and go to `next` (default: back to `path`), which may be built from the work's result.
 */
export async function act<T>(path: string, work: () => Promise<T>, next?: string | ((result: T) => string)): Promise<never> {
  let error: string | null = null;
  let result: T | undefined;
  try {
    result = await work();
  } catch (e) {
    error = messageFor(e);
    if (error === null) throw e;
  }
  if (error) redirect(withParam(path, "error", error));
  revalidatePath(path);
  redirect(typeof next === "function" ? next(result as T) : (next ?? path));
}

/** Outside production no email is sent, so a success message also shows the link that would have been emailed. */
export const devLink = (label: string, url: string) => (process.env.NODE_ENV === "production" ? "" : ` ${label}: ${url}`);

export const str = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
export const optStr = (fd: FormData, name: string) => str(fd, name) || null;
