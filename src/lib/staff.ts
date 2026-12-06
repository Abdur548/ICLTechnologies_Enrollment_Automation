import { getDb } from "@/db/client";
import { requireActor } from "@/lib/actor";
import { academyOf, loadAcademy } from "@/services/access";

/** The signed-in owner or teacher, with their academy. */
export async function requireStaff() {
  const actor = await requireActor("owner", "teacher");
  const academy = await loadAcademy(getDb(), academyOf(actor));
  return { actor, academy, db: getDb() };
}
