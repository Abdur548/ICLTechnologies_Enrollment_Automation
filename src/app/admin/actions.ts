"use server";

import { getDb } from "@/db/client";
import { act, str } from "@/lib/actions";
import { requireActor } from "@/lib/actor";
import { createAcademy, setAcademyActive, updateAcademySettings } from "@/services/academies";

const CURRENCY = { GB: "GBP", PK: "PKR", AE: "AED" } as const;
const ZONE = { GB: "Europe/London", PK: "Asia/Karachi", AE: "Asia/Dubai" } as const;

export async function createAcademyAction(fd: FormData) {
  const actor = await requireActor("admin");
  const country = str(fd, "country") as keyof typeof CURRENCY;
  await act("/admin", async () => {
    if (!(country in CURRENCY)) throw new Error("Unknown country");
    await createAcademy(getDb(), actor, {
      name: str(fd, "name"),
      slug: str(fd, "slug"),
      country,
      currency: CURRENCY[country],
      timeZone: str(fd, "timeZone") || ZONE[country],
      ownerName: str(fd, "ownerName"),
      ownerEmail: str(fd, "ownerEmail"),
    });
  }, "/admin?ok=Academy created. The owner can now sign in with their email.");
}

export async function setActiveAction(academyId: string, active: boolean) {
  const actor = await requireActor("admin");
  await act("/admin", () => setAcademyActive(getDb(), actor, academyId, active));
}

export async function setWhatsAppAction(academyId: string, whatsappEnabled: boolean) {
  const actor = await requireActor("admin");
  await act("/admin", () => updateAcademySettings(getDb(), actor, academyId, { whatsappEnabled }));
}
