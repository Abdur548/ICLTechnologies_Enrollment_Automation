import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { InvalidPlanError } from "@/domain/instalments";
import { InvalidTransitionError } from "@/domain/lifecycle";
import { InvalidRecurrenceError } from "@/domain/recurrence";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/errors";

/** Words a person can act on, for the errors services raise on purpose. Anything else is a bug and is rethrown. */
export function messageFor(e: unknown): string | null {
  if (e instanceof ValidationError) return e.message === e.code ? e.code.replace(/_/g, " ") : e.message;
  if (e instanceof InvalidPlanError || e instanceof InvalidRecurrenceError) return e.message;
  if (e instanceof InvalidTransitionError) return "That step has already been done.";
  if (e instanceof NotFoundError) return "Not found.";
  if (e instanceof ForbiddenError) return "You are not allowed to do that.";
  if (e instanceof Error && /unique|duplicate/i.test(e.message)) return "That already exists.";
  return null;
}

export const withParam = (path: string, key: string, value: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;

/**
 * Run a form's work. On a known error, go back to `path` with ?error=…; otherwise refresh `path`
 * and go to `next` (default: back to `path`).
 */
export async function act(path: string, work: () => Promise<unknown>, next?: string): Promise<never> {
  let error: string | null = null;
  try {
    await work();
  } catch (e) {
    error = messageFor(e);
    if (error === null) throw e;
  }
  if (error) redirect(withParam(path, "error", error));
  revalidatePath(path);
  redirect(next ?? path);
}

export const str = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
export const optStr = (fd: FormData, name: string) => str(fd, name) || null;
