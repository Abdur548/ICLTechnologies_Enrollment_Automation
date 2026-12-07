import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { academies, users } from "@/db/schema";
import { can, type Actor } from "@/domain/permissions";
import { issueLink, normalEmail } from "./auth";
import { ForbiddenError, ValidationError } from "./errors";

export type NewAcademy = {
  name: string;
  slug: string;
  timeZone: string;
  currency: "GBP" | "PKR" | "AED";
  country: "GB" | "PK" | "AE";
  ownerName: string;
  ownerEmail: string;
};

function requireAdmin(actor: Actor) {
  if (actor.role !== "admin") throw new ForbiddenError();
}

/** Create an academy and its owner, and email the owner a link to set their password. */
export async function createAcademy(
  db: Db, actor: Actor, input: NewAcademy, now: Date = new Date(),
): Promise<{ academyId: string; ownerUserId: string; setPasswordUrl: string }> {
  requireAdmin(actor);
  const { ownerName, ownerEmail, ...academy } = input;
  const email = normalEmail(ownerEmail);
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (taken) throw new ValidationError("email_taken", "That email already has an account");
  return db.transaction(async (tx) => {
    const [a] = await tx.insert(academies).values({ ...academy, slug: academy.slug.toLowerCase() }).returning({ id: academies.id });
    const [u] = await tx.insert(users).values({ academyId: a.id, role: "owner", name: ownerName.trim(), email }).returning({ id: users.id });
    return { academyId: a.id, ownerUserId: u.id, setPasswordUrl: await issueLink(tx, u.id, "set_password", now) };
  });
}

export async function setAcademyActive(db: Db, actor: Actor, academyId: string, active: boolean): Promise<void> {
  requireAdmin(actor);
  await db.update(academies).set({ active }).where(eq(academies.id, academyId));
}

export type AcademySettingsPatch = {
  whatsappEnabled?: boolean;
  classRemindersTo?: "student_and_guardians" | "guardians_only";
  termsUrl?: string | null;
};

export async function updateAcademySettings(db: Db, actor: Actor, academyId: string, patch: AcademySettingsPatch): Promise<void> {
  if (!can(actor, "academy.settings", { academyId })) throw new ForbiddenError();
  // WhatsApp is a paid add-on that ICL sets up (the academy's Business number and templates in n8n).
  if (patch.whatsappEnabled !== undefined && actor.role !== "admin") throw new ForbiddenError("ICL switches WhatsApp on for you");
  await db.update(academies).set(patch).where(eq(academies.id, academyId));
}

export async function listAcademies(db: Db, actor: Actor) {
  requireAdmin(actor);
  return db.select().from(academies).orderBy(academies.name);
}

export async function getAcademyBySlug(db: Db, slug: string) {
  const [a] = await db.select().from(academies).where(eq(academies.slug, slug.toLowerCase()));
  return a ?? null;
}
