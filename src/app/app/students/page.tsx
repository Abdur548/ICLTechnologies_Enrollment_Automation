import { Notice, one, type SearchParams } from "@/components/Notice";
import { formatDate, formatMoney } from "@/domain/format";
import type { EnrollmentState } from "@/domain/lifecycle";
import { todayIn } from "@/domain/people";
import { requireStaff } from "@/lib/staff";
import { listCourses } from "@/services/courses";
import { listStudents, type StudentRow } from "@/services/students";
import { markPaidAction, pauseAction, stopAutopayAction, waiveAction } from "../actions";

const STATE: Record<EnrollmentState, string> = {
  confirmed: "Confirmed, awaiting payment", paid: "Paid", enrolled: "Enrolled",
};

const PAID_BY = { safepay: "Paid through Safepay", hand: "Paid, marked by hand" };

/** One student's payments, for the owner. */
function Payments({ row, currency, timeZone }: { row: StudentRow; currency: string; timeZone: string }) {
  const { enrollmentId, autopay } = row;
  const money = (minor: number) => formatMoney(minor, currency);
  return (
    <>
      {autopay && (
        <div className="payment-line">
          <span className={`badge ${autopay.tone}`}>{autopay.text}</span>
          {autopay.reason && <span>Safepay&apos;s answer for their card: “{autopay.reason}”</span>}
          {autopay.next && ` Next: ${money(autopay.next.amountMinor)} on ${formatDate(autopay.next.on)}.`}
          {autopay.canStop && (
            <form action={stopAutopayAction.bind(null, enrollmentId)} className="inline"><button className="secondary small">Stop automatic payments</button></form>
          )}
        </div>
      )}
      {autopay?.paused && (
        <p className="muted">
          Don&apos;t resume them in Safepay once a payment&apos;s day has passed: it would take two payments at once. Stop them here
          instead, and the student pays the rest one by one.
        </p>
      )}
      {row.instalments?.map((i) => (
        <div key={i.number} className="payment-line">
          #{i.number} {money(i.amountMinor)} · due {formatDate(i.dueDate)}{" "}
          {i.state === "paid" && <span className="badge ok">{i.paidBy ? PAID_BY[i.paidBy] : "Paid"}</span>}
          {i.state === "waived" && <span className="badge">Waived</span>}
          {i.state === "overdue" && <span className="badge bad">{i.daysOverdue} days overdue</span>}
          {(i.state === "due" || i.state === "overdue") && !i.covered && (
            <>
              <form action={markPaidAction.bind(null, enrollmentId, i.number)} className="inline"><button className="small">Mark as paid</button></form>
              <form action={waiveAction.bind(null, enrollmentId, i.number)} className="inline"><button className="secondary small">Waive</button></form>
            </>
          )}
        </div>
      ))}
      {row.extraPayments?.map((x) => (
        <p key={x.ref} className="notice warn">
          Extra payment of {money(x.amountMinor)} on {formatDate(todayIn(timeZone, x.paidAt))} ({x.ref}). Refund it in Safepay if you haven&apos;t.
        </p>
      ))}
    </>
  );
}

export default async function StudentsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  const sp = await searchParams;
  const courseId = one(sp.course) || undefined;
  const onlyAttention = one(sp.attention) === "1";
  const [courses, all] = await Promise.all([listCourses(db, actor), listStudents(db, actor, { courseId })]);
  const rows = all.filter((r) => !onlyAttention || r.needsAttention);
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
              {isOwner && <td><Payments row={r} currency={academy.currency} timeZone={academy.timeZone} /></td>}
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
          {rows.length === 0 && <tr><td colSpan={5} className="muted">No students here yet. Students appear here once they enroll from their account.</td></tr>}
        </tbody>
      </table>
      {isOwner && <p className="muted">Pausing hides class links and stops class reminders until you resume. Payment reminders and automatic payments continue.</p>}
    </>
  );
}
