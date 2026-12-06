import { redirect } from "next/navigation";
import { Notice, type SearchParams } from "@/components/Notice";
import { requireStaff } from "@/lib/staff";
import { saveSettingsAction } from "../actions";

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy } = await requireStaff();
  if (actor.role !== "owner") redirect("/app");
  const sp = await searchParams;
  return (
    <>
      <h1>Settings</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <form action={saveSettingsAction} className="stack card">
        <p>
          WhatsApp class reminders: <strong>{academy.whatsappEnabled ? "on" : "off"}</strong>.{" "}
          <span className="muted">A paid add-on that ICL sets up with your WhatsApp Business number. Contact ICL to change it.</span>
        </p>
        <label>Class and due-date reminders go to
          <select name="classRemindersTo" defaultValue={academy.classRemindersTo}>
            <option value="student_and_guardians">The student, with a copy to parents</option>
            <option value="guardians_only">Parents only</option>
          </select>
        </label>
        <label>Link to your terms and privacy notice (shown when families confirm)
          <input type="url" name="termsUrl" defaultValue={academy.termsUrl ?? ""} />
        </label>
        <p className="muted">Public sign-up link: <code>/join/{academy.slug}</code></p>
        <button>Save settings</button>
      </form>
    </>
  );
}
