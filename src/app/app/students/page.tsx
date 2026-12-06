import Link from "next/link";
import { Notice, one, type SearchParams } from "@/components/Notice";
import { formatDate, formatMoney } from "@/domain/format";
import { requireStaff } from "@/lib/staff";
import { listCourses } from "@/services/courses";
import { listStudents } from "@/services/students";
import { markPaidAction, pauseAction, waiveAction } from "../actions";

const STATE: Record<string, string> = {
  lead: "Lead", details_submitted: "Details in", confirmed: "Confirmed, awaiting payment", paid: "Paid", enrolled: "Enrolled",
};

export default async function StudentsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  const sp = await searchParams;
  const courseId = one(sp.course) || undefined;
  const onlyAttention = one(sp.attention) === "1";
  const [courses, all] = await Promise.all([listCourses(db, actor), listStudents(db, actor, { courseId })]);
  const rows = all.filter((r) => r.state !== "lead" && (!onlyAttention || r.needsAttention));
  const isOwner = actor.role === "owner";
  return (
    <>
      <h1>Students</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <form className="inline" style={{ marginBottom: 12 }}>
        <select name="course" defaultValue={courseId ?? ""}>
          <option value="">All courses</option>
          {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="check"><input type="checkbox" name="attention" value="1" defaultChecked={onlyAttention} /> Needs attention only</label>
        <button className="secondary small">Filter</button>
      </form>
      <table>
        <thead><tr><th>Student</th><th>Course</th><th>Status</th>{isOwner && <th>Instalments</th>}{isOwner && <th />}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.enrollmentId}>
              <td>{r.studentName}{r.needsAttention && <> <span className="badge warn">Needs attention</span></>}</td>
              <td>{r.courseName ?? <span className="muted">Not chosen</span>}</td>
              <td>{STATE[r.state]}{r.paused && <> <span className="badge bad">Paused</span></>}</td>
              {isOwner && (
                <td>
                  {r.instalments?.map((i) => (
                    <div key={i.number} style={{ marginBottom: 4 }}>
                      #{i.number} {formatMoney(i.amountMinor, academy.currency)} · due {formatDate(i.dueDate)}{" "}
                      {i.state === "paid" && <span className="badge ok">Paid</span>}
                      {i.state === "waived" && <span className="badge">Waived</span>}
                      {i.state === "overdue" && <span className="badge bad">{i.daysOverdue} days overdue</span>}
                      {(i.state === "due" || i.state === "overdue") && (
                        <>
                          {" "}
                          <form action={markPaidAction.bind(null, r.enrollmentId, i.number)} className="inline"><button className="small">Mark as paid</button></form>{" "}
                          <form action={waiveAction.bind(null, r.enrollmentId, i.number)} className="inline"><button className="secondary small">Waive</button></form>
                        </>
                      )}
                    </div>
                  ))}
                </td>
              )}
              {isOwner && (
                <td>
                  {r.state === "enrolled" && (
                    <form action={pauseAction.bind(null, r.enrollmentId, !r.paused)} className="inline">
                      <button className="secondary small">{r.paused ? "Resume" : "Pause"}</button>
                    </form>
                  )}
                </td>
              )}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={5} className="muted">No students here yet. New sign-ups start on the <Link href="/app/leads">Leads</Link> page.</td></tr>}
        </tbody>
      </table>
      {isOwner && <p className="muted">Pausing hides class links and stops class reminders until you resume. Payment reminders continue.</p>}
    </>
  );
}
