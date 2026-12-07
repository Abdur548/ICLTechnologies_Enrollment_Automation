"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { clientIp, requireActor } from "@/lib/actor";
import { act, messageFor, optStr, str, withParam } from "@/lib/actions";
import { resendVerification } from "@/services/auth";
import { demoPaymentsEnabled, enrollStudent } from "@/services/enrollment";
import { updateMyDetails } from "@/services/student-view";

export type EnrollState = { error?: string; values?: { name: string; dateOfBirth: string; phone: string } };

/** Enroll the signed-in student. With demo payments switched on, the first instalment is paid at once. */
export async function enrollAction(courseId: string, _prev: EnrollState, fd: FormData): Promise<EnrollState> {
  const actor = await requireActor("student");
  const values = { name: str(fd, "name"), dateOfBirth: str(fd, "dateOfBirth"), phone: str(fd, "phone") };
  if (fd.get("terms") !== "on" || fd.get("messages") !== "on") return { error: "Tick both boxes to enroll", values };
  let done: string;
  try {
    const paymentMode = demoPaymentsEnabled() ? "demo" : "manual";
    const r = await enrollStudent(getDb(), actor, courseId, values, { ip: await clientIp(), paymentMode });
    done = r.enrolled ? `You're enrolled in ${r.courseName}` : `Your place is reserved. ${r.academyName} will confirm your payment.`;
  } catch (e) {
    const error = messageFor(e);
    if (error === null) throw e;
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
