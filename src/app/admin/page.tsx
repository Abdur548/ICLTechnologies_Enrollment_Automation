import { getDb } from "@/db/client";
import { Notice, type SearchParams } from "@/components/Notice";
import { requireActor } from "@/lib/actor";
import { signOut } from "@/app/login/actions";
import { listAcademies } from "@/services/academies";
import { createAcademyAction, setActiveAction, setWhatsAppAction } from "./actions";

export default async function AdminPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireActor("admin");
  const sp = await searchParams;
  const academies = await listAcademies(getDb(), actor);
  return (
    <>
      <header className="top">
        <span className="brand">ICL Enroll · Admin</span>
        <form action={signOut} className="inline"><button className="secondary small">Sign out</button></form>
      </header>
      <main>
        <h1>Academies</h1>
        <Notice error={sp.error} ok={sp.ok} />
        <table>
          <thead><tr><th>Name</th><th>Code</th><th>Country</th><th>Sign-ups</th><th>Enrolled</th><th>Courses</th><th>Status</th><th>WhatsApp</th><th /></tr></thead>
          <tbody>
            {academies.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td><code>{a.slug}</code></td>
                <td>{a.country} · {a.currency} · {a.timeZone}</td>
                <td>{a.signups}</td>
                <td>{a.enrolled}</td>
                <td>{a.activeCourses}</td>
                <td>{a.active ? <span className="badge ok">On</span> : <span className="badge bad">Off</span>}</td>
                <td>
                  <form action={setWhatsAppAction.bind(null, a.id, !a.whatsappEnabled)} className="inline">
                    {a.whatsappEnabled ? "On " : "Off "}
                    <button className="secondary small">{a.whatsappEnabled ? "Turn off" : "Turn on"}</button>
                  </form>
                </td>
                <td>
                  <form action={setActiveAction.bind(null, a.id, !a.active)} className="inline">
                    <button className="secondary small">{a.active ? "Switch off" : "Switch on"}</button>
                  </form>
                </td>
              </tr>
            ))}
            {academies.length === 0 && <tr><td colSpan={9} className="muted">No academies yet.</td></tr>}
          </tbody>
        </table>

        <h2>Add an academy</h2>
        <form action={createAcademyAction} className="stack card">
          <div className="row">
            <label>Academy name<input name="name" required /></label>
            <label>Code (used in links)<input name="slug" required pattern="[a-z0-9-]+" placeholder="bright-tutors" /></label>
          </div>
          <div className="row">
            <label>Country
              <select name="country" defaultValue="GB">
                <option value="GB">United Kingdom (GBP)</option>
                <option value="PK">Pakistan (PKR)</option>
                <option value="AE">United Arab Emirates (AED)</option>
              </select>
            </label>
            <label>Time zone (optional)<input name="timeZone" placeholder="Defaults to the country's" /></label>
          </div>
          <div className="row">
            <label>Owner name<input name="ownerName" required /></label>
            <label>Owner email<input name="ownerEmail" type="email" required /></label>
          </div>
          <button>Create academy</button>
        </form>
      </main>
    </>
  );
}
