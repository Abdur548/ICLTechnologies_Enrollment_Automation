import Link from "next/link";
import { Countdown } from "@/components/Countdown";
import { Notice, one, type SearchParams } from "@/components/Notice";
import { StudentHeader } from "@/components/StudentHeader";
import { getDb } from "@/db/client";
import { describePlan, formatDate, formatDateTime, formatMoney } from "@/domain/format";
import type { InstalmentState } from "@/domain/instalments";
import type { EnrollmentState } from "@/domain/lifecycle";
import { requireActor } from "@/lib/actor";
import { checkMyPayments } from "@/services/safepay/sync";
import { getStudentDashboard, type StudentDashboard } from "@/services/student-view";
import { appUrl } from "@/services/tokens";
import { resendVerificationAction, saveDetailsAction } from "./actions";

const COURSE_STATE: Partial<Record<EnrollmentState, { text: string; tone: string }>> = {
  confirmed: { text: "Awaiting payment", tone: "warn" },
  paid: { text: "Paid", tone: "ok" },
  enrolled: { text: "Enrolled", tone: "ok" },
};

const INSTALMENT_TONE: Record<InstalmentState, string> = { paid: "ok", overdue: "bad", due: "", waived: "" };

function instalmentText(state: InstalmentState, dueDate: string): string {
  if (state === "paid") return "Paid";
  if (state === "overdue") return "Overdue";
  if (state === "waived") return "Waived";
  return `Due ${formatDate(dueDate)}`;
}

/** The next thing to do about paying by card, if any, and how automatic payments stand. */
function CardPayments({ enrollment, money }: { enrollment: StudentDashboard["enrollments"][number]; money: (minor: number) => string }) {
  const { enrollmentId, courseName, state, payment } = enrollment;
  if (!payment) return null;
  const { step, autopay } = payment;
  const action = step?.kind === "approve" || state === "confirmed" ? "Finish payment setup" : "Pay now";
  return (
    <>
      {autopay && (
        <p>
          <span className={`badge ${autopay.tone}`}>{autopay.text}</span>
          {autopay.next && ` Next: ${money(autopay.next.amountMinor)} on ${formatDate(autopay.next.on)}.`}
          {autopay.tone === "bad" && !step && " Safepay will try again in a day or two. Check that your card works and has enough money on it."}
        </p>
      )}
      {step && <Link className="button" href={`/me/pay/${enrollmentId}`} aria-label={`${action} for ${courseName}`}>{action}</Link>}
    </>
  );
}

/** Outside production no email is sent, so the confirm link arrives in ?dev=. Only a link to our own confirm page is shown. */
function devVerifyLink(value: string): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return value.startsWith(appUrl("/verify-email?token=")) ? value : null;
}

export default async function StudentHomePage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireActor("student");
  await checkMyPayments(getDb(), actor);
  const [home, sp] = await Promise.all([getStudentDashboard(getDb(), actor), searchParams]);
  const tz = home.academy.timeZone;
  const money = (minor: number) => formatMoney(minor, home.academy.currency);
  const next = home.nextClass;
  const nextDue = home.dueDates[0];
  const verifyLink = devVerifyLink(one(sp.dev));
  return (
    <>
      <StudentHeader academyName={home.academy.name} />
      <main className="student">
        <Notice error={sp.error} ok={sp.ok} />
        {!home.emailVerified && (
          <div className="notice warn" role="status">
            <p><strong>Confirm your email to enroll</strong></p>
            <p>We sent a link to {home.student.email}. Open it to confirm your email.</p>
            <form action={resendVerificationAction} className="inline">
              <button className="secondary small">Resend email</button>
              {verifyLink && <a href={verifyLink}>Confirm email (dev link)</a>}
            </form>
          </div>
        )}

        <section className="hero">
          <h1>Hello, {home.student.name.trim().split(/\s+/)[0]}</h1>
          <h2>Coming up</h2>
          {next ? (
            <div className="next-class">
              <div>
                <p className="next-course">{next.courseName}</p>
                <p>{formatDateTime(next.startsAt, tz)}, {next.durationMinutes} minutes</p>
              </div>
              <Countdown startsAt={next.startsAt.toISOString()} />
              {next.joinUrl ? (
                <a className="join" href={next.joinUrl} target="_blank" rel="noreferrer">Join</a>
              ) : (
                <p>The join link isn&apos;t up yet.</p>
              )}
            </div>
          ) : home.enrollments.some((e) => e.state === "enrolled") ? (
            <p>No classes coming up. When your teacher adds one, it shows here with its join link.</p>
          ) : (
            <p>No classes yet. Once you&apos;re enrolled, your next class shows here with its join link.</p>
          )}
          {nextDue && (
            <p className="next-due">
              Due next: {nextDue.title} for {nextDue.courseName}, {formatDateTime(nextDue.dueAt, tz)}
            </p>
          )}
          <p className="zone">Times are in the {tz} time zone.</p>
        </section>

        <div className="two-up">
          <section>
            <h2>This week</h2>
            {home.week.length ? (
              <ul className="plain">
                {home.week.map((c) => (
                  <li key={`${c.courseName}-${c.startsAt.toISOString()}`}>
                    <strong>{formatDateTime(c.startsAt, tz)}</strong>
                    <span>{c.courseName}, {c.durationMinutes} minutes</span>
                    {c.joinUrl && <a href={c.joinUrl} target="_blank" rel="noreferrer">Join</a>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No classes in the next 7 days.</p>
            )}
          </section>
          <section>
            <h2>Due dates</h2>
            {home.dueDates.length ? (
              <ul className="plain">
                {home.dueDates.map((a) => (
                  <li key={`${a.courseName}-${a.title}-${a.dueAt.toISOString()}`}>
                    <strong>{a.title}</strong>
                    <span>{a.courseName}, due {formatDateTime(a.dueAt, tz)}</span>
                    {a.submitUrl && <a href={a.submitUrl} target="_blank" rel="noreferrer">Hand in here</a>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing due in the next 30 days.</p>
            )}
          </section>
        </div>

        <section>
          <h2>Payments</h2>
          {home.enrollments.length ? (
            home.enrollments.map((e) => {
              const badge = COURSE_STATE[e.state];
              return (
                <div className="card payments" key={e.enrollmentId}>
                  <h3>
                    {e.courseName}
                    {badge && <span className={`badge ${badge.tone}`}>{badge.text}</span>}
                    {e.paused && <span className="badge warn">Paused</span>}
                  </h3>
                  <ul className="instalments">
                    {e.instalments.map((i) => (
                      <li key={i.number}>
                        <span>{money(i.amountMinor)}</span>
                        <span className={`badge ${INSTALMENT_TONE[i.state]}`}>{instalmentText(i.state, i.dueDate)}</span>
                      </li>
                    ))}
                  </ul>
                  <CardPayments enrollment={e} money={money} />
                </div>
              );
            })
          ) : (
            <p className="muted">Nothing to pay yet.</p>
          )}
        </section>

        <section>
          <h2>Courses you can join</h2>
          {home.openCourses.length ? (
            <div className="course-grid">
              {home.openCourses.map((c) => (
                <article className="course-card" key={c.courseId}>
                  <h3>{c.name}</h3>
                  <p className="muted">{formatDate(c.startDate)} to {formatDate(c.endDate)}</p>
                  {c.schedule && <p>{c.schedule}</p>}
                  <p className="price">{money(c.priceMinor)}</p>
                  <p className="muted">{describePlan(c.plan, home.academy.currency)}</p>
                  {c.full ? (
                    <span className="badge">Full</span>
                  ) : (
                    <Link className="button" href={`/me/enroll/${c.courseId}`} aria-label={`Enroll in ${c.name}`}>Enroll</Link>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <p className="muted">No other courses are open right now.</p>
          )}
        </section>

        <section>
          <h2>My details</h2>
          <form action={saveDetailsAction} className="stack card details">
            <label>
              Full name
              <input name="name" required autoComplete="name" defaultValue={home.student.name} />
            </label>
            <label>
              WhatsApp number
              <input name="phone" type="tel" required autoComplete="tel" defaultValue={home.student.phone ?? ""} />
            </label>
            <label>
              Date of birth
              <input name="dateOfBirth" type="date" defaultValue={home.student.dateOfBirth ?? ""} />
            </label>
            <p className="muted">Email: {home.student.email}</p>
            <button>Save details</button>
          </form>
        </section>
      </main>
    </>
  );
}
