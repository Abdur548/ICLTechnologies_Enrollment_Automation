import { getDb } from "@/db/client";
import { formatDateTime } from "@/domain/format";
import { requireActor } from "@/lib/actor";
import { signOut } from "@/app/login/actions";
import { getStudentDashboard } from "@/services/student-view";

export default async function StudentHomePage() {
  const actor = await requireActor("student");
  const home = await getStudentDashboard(getDb(), actor);
  const tz = home.academy.timeZone;
  return (
    <>
      <header className="top">
        <span className="brand">{home.academy.name}</span>
        <form action={signOut} className="inline"><button className="secondary small">Sign out</button></form>
      </header>
      <main>
        <h1>Hello, {home.student.name.split(" ")[0]}</h1>
        <p className="muted">Times are shown in {tz}.</p>
        <section className="card">
          <h2 style={{ marginTop: 0 }}>This week</h2>
          <ul>
            {home.week.map((c) => (
              <li key={c.courseName + c.startsAt.toISOString()}>
                {c.courseName}: {formatDateTime(c.startsAt, tz)} ({c.durationMinutes} min){" "}
                {c.joinUrl && <a href={c.joinUrl}>Join</a>}
              </li>
            ))}
            {home.week.length === 0 && <li className="muted">No classes in the next 7 days.</li>}
          </ul>
          <h2>Due dates</h2>
          <ul>
            {home.dueDates.map((a) => (
              <li key={a.title + a.dueAt.toISOString()}>
                {a.courseName}: {a.title}, due {formatDateTime(a.dueAt, tz)} {a.submitUrl && <a href={a.submitUrl}>Hand in here</a>}
              </li>
            ))}
            {home.dueDates.length === 0 && <li className="muted">Nothing due in the next 30 days.</li>}
          </ul>
        </section>
      </main>
    </>
  );
}
