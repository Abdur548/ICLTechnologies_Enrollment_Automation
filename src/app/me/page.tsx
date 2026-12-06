import { getDb } from "@/db/client";
import { formatDateTime } from "@/domain/format";
import { requireActor } from "@/lib/actor";
import { signOut } from "@/app/login/actions";
import { loadAcademy } from "@/services/access";
import { getStudentHome } from "@/services/student-view";

export default async function StudentHomePage() {
  const actor = await requireActor("student");
  const db = getDb();
  const [home, academy] = await Promise.all([getStudentHome(db, actor), loadAcademy(db, actor.academyId!)]);
  const tz = academy.timeZone;
  return (
    <>
      <header className="top">
        <span className="brand">{academy.name}</span>
        <form action={signOut} className="inline"><button className="secondary small">Sign out</button></form>
      </header>
      <main>
        <h1>Hello, {home.studentName.split(" ")[0]}</h1>
        <p className="muted">Your next two weeks. Times are shown in {tz}.</p>
        {home.courses.length === 0 && <p className="card">You have no active courses yet.</p>}
        {home.courses.map((c) => (
          <section key={c.courseName} className="card">
            <h2 style={{ marginTop: 0 }}>{c.courseName}</h2>
            {c.paused && <p className="notice error">Paused. Please contact {academy.name}.</p>}
            <strong>Classes</strong>
            <ul>
              {c.sessions.map((x) => (
                <li key={x.startsAt.toISOString()}>
                  {formatDateTime(x.startsAt, tz)} ({x.durationMinutes} min){" "}
                  {x.joinUrl && <a href={x.joinUrl}>Join</a>}
                </li>
              ))}
              {c.sessions.length === 0 && <li className="muted">No classes in the next two weeks.</li>}
            </ul>
            <strong>Due dates</strong>
            <ul>
              {c.assignments.map((a) => (
                <li key={a.title + a.dueAt.toISOString()}>
                  {a.title}: due {formatDateTime(a.dueAt, tz)} {a.submitUrl && <a href={a.submitUrl}>Hand in here</a>}
                </li>
              ))}
              {c.assignments.length === 0 && <li className="muted">Nothing due in the next two weeks.</li>}
            </ul>
          </section>
        ))}
      </main>
    </>
  );
}
