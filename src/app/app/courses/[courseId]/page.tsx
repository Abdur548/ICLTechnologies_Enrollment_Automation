import { CourseFields } from "@/components/CourseFields";
import { Notice, type SearchParams } from "@/components/Notice";
import { formatDateTime, formatMoney, utcToLocalInput } from "@/domain/format";
import { DEFAULT_REMINDERS } from "@/domain/settings";
import { orNotFound } from "@/lib/actor";
import { requireStaff } from "@/lib/staff";
import { getCourse, listStaff } from "@/services/courses";
import { listSchedule } from "@/services/schedule";
import { courseRoster } from "@/services/students";
import {
  addAssignmentAction, addSeriesAction, addSessionAction, cancelSessionAction, moveSessionAction, updateCourseAction, updateReminderSettingsAction,
} from "../../actions";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default async function CoursePage({ params, searchParams }: { params: Promise<{ courseId: string }>; searchParams: SearchParams }) {
  const { courseId } = await params;
  const sp = await searchParams;
  const { actor, academy, db } = await requireStaff();
  const course = await orNotFound(getCourse(db, actor, courseId));
  const [{ sessions, assignments }, staff] = await Promise.all([orNotFound(listSchedule(db, actor, courseId)), listStaff(db, actor)]);
  const isOwner = actor.role === "owner";
  const canEdit = isOwner || course.teaches;
  const roster = canEdit ? await courseRoster(db, actor, courseId) : null;
  const tz = academy.timeZone;
  const now = new Date();
  const reminders = course.reminderSettings ?? DEFAULT_REMINDERS;
  const upcoming = sessions.filter((s) => s.startsAt >= new Date(now.getTime() - 86_400_000));

  return (
    <>
      <h1>{course.name}</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <p className="muted">
        Times are in the academy&apos;s time zone ({tz}).
        {isOwner && ` Price ${formatMoney(course.priceMinor, academy.currency)}.`}
        {" "}Teachers: {staff.filter((s) => course.teacherIds.includes(s.id)).map((s) => s.name).join(", ") || "none yet"}.
      </p>

      <h2>Classes</h2>
      <table>
        <thead><tr><th>When</th><th>Link</th><th>Status</th>{canEdit && <th>Change</th>}</tr></thead>
        <tbody>
          {upcoming.map((s) => (
            <tr key={s.id}>
              <td>{formatDateTime(s.startsAt, tz)} <span className="muted">({s.durationMinutes} min)</span></td>
              <td><a href={s.joinUrl}>Join link</a></td>
              <td>{s.cancelled ? <span className="badge bad">Cancelled</span> : <span className="badge ok">On</span>}</td>
              {canEdit && (
                <td>
                  {!s.cancelled && (
                    <>
                      <form action={moveSessionAction.bind(null, courseId, s.id, tz)} className="inline">
                        <input type="datetime-local" name="startsAt" defaultValue={utcToLocalInput(s.startsAt, tz)} required />
                        <button className="secondary small">Move</button>
                      </form>{" "}
                      <form action={cancelSessionAction.bind(null, courseId, s.id)} className="inline">
                        <button className="secondary small">Cancel</button>
                      </form>
                    </>
                  )}
                </td>
              )}
            </tr>
          ))}
          {upcoming.length === 0 && <tr><td colSpan={4} className="muted">No upcoming classes.</td></tr>}
        </tbody>
      </table>

      {canEdit && (
        <div className="row" style={{ alignItems: "start", marginTop: 16 }}>
          <form action={addSeriesAction.bind(null, courseId)} className="stack card">
            <strong>Add repeating classes</strong>
            <div>{WEEKDAYS.map((d, i) => (
              <label key={d} className="check" style={{ display: "inline-flex", marginRight: 10 }}>
                <input type="checkbox" name="weekdays" value={i + 1} />{d}
              </label>
            ))}</div>
            <div className="row">
              <label>Time<input type="time" name="localTime" required /></label>
              <label>Minutes<input type="number" name="durationMinutes" defaultValue={60} min={5} /></label>
            </div>
            <div className="row">
              <label>From<input type="date" name="fromDate" required defaultValue={course.startDate} /></label>
              <label>To<input type="date" name="toDate" required defaultValue={course.endDate} /></label>
            </div>
            <label>Joining link (Zoom, Meet…)<input type="url" name="joinUrl" required /></label>
            <button>Add classes</button>
          </form>
          <form action={addSessionAction.bind(null, courseId, tz)} className="stack card">
            <strong>Add a single class</strong>
            <label>When<input type="datetime-local" name="startsAt" required /></label>
            <label>Minutes<input type="number" name="durationMinutes" defaultValue={60} min={5} /></label>
            <label>Joining link<input type="url" name="joinUrl" required /></label>
            <button>Add class</button>
          </form>
        </div>
      )}

      {roster && (
        <>
          <h2>Students</h2>
          <table>
            <thead><tr><th>Name</th><th>Age</th><th>Email</th><th>WhatsApp</th><th>Enrolled</th></tr></thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.studentName + r.enrolledAt.toISOString()}>
                  <td>{r.studentName}{r.paused && <> <span className="badge bad">Paused</span></>}</td>
                  <td>{r.age ?? <span className="muted">Not given</span>}</td>
                  <td>{r.email ?? <span className="muted">Not given</span>}</td>
                  <td>{r.phone ?? <span className="muted">Not given</span>}</td>
                  <td>{formatDateTime(r.enrolledAt, tz)}</td>
                </tr>
              ))}
              {roster.length === 0 && <tr><td colSpan={5} className="muted">No students enrolled yet.</td></tr>}
            </tbody>
          </table>
        </>
      )}

      <h2>Assignment due dates</h2>
      <table>
        <thead><tr><th>Title</th><th>Due</th><th>Where to hand in</th></tr></thead>
        <tbody>
          {assignments.map((a) => (
            <tr key={a.id}>
              <td>{a.title}</td>
              <td>{formatDateTime(a.dueAt, tz)}</td>
              <td>{a.submitUrl ? <a href={a.submitUrl}>Link</a> : <span className="muted">Not given</span>}</td>
            </tr>
          ))}
          {assignments.length === 0 && <tr><td colSpan={3} className="muted">No due dates yet.</td></tr>}
        </tbody>
      </table>
      {canEdit && (
        <form action={addAssignmentAction.bind(null, courseId, tz)} className="stack card" style={{ marginTop: 16 }}>
          <strong>Add a due date</strong>
          <div className="row">
            <label>Title<input name="title" required /></label>
            <label>Due<input type="datetime-local" name="dueAt" required /></label>
          </div>
          <label>Where students hand it in (optional link)<input type="url" name="submitUrl" /></label>
          <button>Add due date</button>
        </form>
      )}

      {canEdit && (
        <>
          <h2>Course details</h2>
          <form action={updateCourseAction.bind(null, courseId, isOwner)} className="stack card">
            {isOwner ? (
              <>
                <CourseFields course={course} staff={staff} currency={academy.currency} />
                <label className="check"><input type="checkbox" name="active" defaultChecked={course.active} /> Open for new sign-ups</label>
              </>
            ) : (
              <label>Course name<input name="name" required defaultValue={course.name} /></label>
            )}
            <button>Save</button>
          </form>

          <h2>Reminder timing</h2>
          <form action={updateReminderSettingsAction.bind(null, courseId)} className="stack card">
            <p className="muted">Minutes before, separated by commas. 1440 is a day, 60 is an hour. Leave blank for none.</p>
            <div className="row">
              <label>Class reminders (minutes before)
                <input name="classMinutesBefore" defaultValue={reminders.classMinutesBefore.join(", ")} />
              </label>
              <label>Due-date reminders (minutes before)
                <input name="assignmentMinutesBefore" defaultValue={reminders.assignmentMinutesBefore.join(", ")} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="assignmentMorningOf" defaultChecked={reminders.assignmentMorningOf} /> Also remind on the morning work is due
            </label>
            <button>Save reminder timing</button>
          </form>
        </>
      )}
    </>
  );
}
