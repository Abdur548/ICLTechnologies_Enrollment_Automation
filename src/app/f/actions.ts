"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { act, messageFor, optStr, str, withParam } from "@/lib/actions";
import { getAcademyBySlug } from "@/services/academies";
import { confirmEnrollment, createLead, submitDetails } from "@/services/leads";
import { NotFoundError, ValidationError } from "@/services/errors";

function guardian(fd: FormData, n: number) {
  const g = { name: str(fd, `g${n}Name`), email: str(fd, `g${n}Email`), phone: optStr(fd, `g${n}Phone`), relationship: str(fd, `g${n}Relationship`) || "parent" };
  return g.name || g.email ? [g] : [];
}

export async function submitDetailsAction(token: string, fd: FormData) {
  const path = `/f/${token}`;
  await act(path, () =>
    submitDetails(getDb(), token, {
      courseId: str(fd, "courseId"),
      filledBy: str(fd, "filledBy") === "student" ? "student" : "guardian",
      student: {
        name: str(fd, "studentName"), dateOfBirth: str(fd, "dateOfBirth"),
        email: optStr(fd, "studentEmail"), phone: optStr(fd, "studentPhone"),
      },
      guardians: [...guardian(fd, 1), ...guardian(fd, 2)],
    }), `${path}/confirm`);
}

export async function confirmAction(token: string, fd: FormData) {
  const path = `/f/${token}/confirm`;
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
  await act(path, async () => {
    if (fd.get("agree") !== "on") throw new ValidationError("consent_required", "Please tick the box to agree before confirming.");
    await confirmEnrollment(getDb(), token, {
      agreedByName: str(fd, "agreedByName"),
      agreedByRole: str(fd, "agreedByRole") === "student" ? "student" : "guardian",
      ip,
    });
  }, `/f/${token}`);
}

export async function joinAction(slug: string, fd: FormData) {
  const path = `/join/${slug}`;
  const db = getDb();
  let formUrl = "";
  try {
    const academy = await getAcademyBySlug(db, slug);
    if (!academy || !academy.active) throw new NotFoundError();
    formUrl = (await createLead(db, null, academy.id, { name: str(fd, "name"), email: optStr(fd, "email"), phone: optStr(fd, "phone") }, "public_link")).formUrl;
  } catch (e) {
    const message = messageFor(e);
    if (message === null) throw e;
    redirect(withParam(path, "error", message));
  }
  redirect(new URL(formUrl).pathname);
}
