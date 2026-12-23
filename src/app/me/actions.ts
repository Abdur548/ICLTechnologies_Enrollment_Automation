"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { clientIp, requireActor } from "@/lib/actor";
import { act, messageFor, optStr, str, withParam } from "@/lib/actions";
import { resendVerification } from "@/services/auth";
import { enrollStudent } from "@/services/enrollment";
import { updateMyDetails } from "@/services/student-view";

export type EnrollState = { error?: string; values?: { name: string; dateOfBirth: string; phone: string } };

/** Reserve the signed-in student's place. They are enrolled once the first payment is made. */
export async function enrollAction(courseId: string, _prev: EnrollState, fd: FormData): Promise<EnrollState> {
  const actor = await requireActor("student");
  const values = { name: str(fd, "name"), dateOfBirth: str(fd, "dateOfBirth"), phone: str(fd, "phone") };
  if (fd.get("terms") !== "on" || fd.get("messages") !== "on") return { error: "Tick every box to enroll", values };
  let done: string;
  try {
    const autopayText = fd.get("autopay") === "on" ? optStr(fd, "autopayText") : null;
    const r = await enrollStudent(getDb(), actor, courseId, values, { ip: await clientIp(), autopayText });
    done = r.payOnline ? "Your place is reserved." : `Your place is reserved. ${r.academyName} will confirm your payment.`;
  } catch (e) {
    const error = messageFor(e);
    if (error === null) throw e;
    revalidatePath(`/me/enroll/${courseId}`); // the page may be out of date: show the price as it is now
    return { error, values };
  }
  revalidatePath("/me");
  redirect(withParam("/me", "ok", done));
}

/** Send a fresh confirm-email link. Outside production the link is also shown on the dashboard. */
export async function resendVerificationAction(): Promise<void> {
  const actor = await requireActor("student");
  const { devLinks } = await resendVerification(getDb(), actor);
  const back = withParam("/me", "ok", "We've emailed you a new link");
  redirect(devLinks[0] ? withParam(back, "dev", devLinks[0]) : back);
}

export async function saveDetailsAction(fd: FormData): Promise<void> {
  const actor = await requireActor("student");
  const input = { name: str(fd, "name"), phone: str(fd, "phone"), dateOfBirth: optStr(fd, "dateOfBirth") };
  await act("/me", () => updateMyDetails(getDb(), actor, input), withParam("/me", "ok", "Details saved"));
}
