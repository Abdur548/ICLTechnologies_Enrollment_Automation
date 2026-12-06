import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { Notice, type SearchParams } from "@/components/Notice";
import { formatDate, formatMoney } from "@/domain/format";
import { getForm } from "@/services/leads";
import { submitDetailsAction } from "../actions";

export default async function DetailsForm({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: SearchParams }) {
  const { token } = await params;
  const form = await getForm(getDb(), token);
  if (!form) notFound();
  const sp = await searchParams;
  const { academy, student } = form;
  const done = form.state === "confirmed" || form.state === "paid" || form.state === "enrolled";

  if (done) {
    return (
      <main className="narrow">
        <h1>{academy.name}</h1>
        <div className="card">
          {form.state === "enrolled"
            ? <p><strong>{student?.name} is enrolled.</strong> Class reminders will arrive before each class.</p>
            : <p><strong>Thank you, {student?.name}&apos;s place is confirmed.</strong> Payment details are on their way.</p>}
          <table>
            <thead><tr><th>Payment</th><th>Amount</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>{form.instalments.map((i) => (
              <tr key={i.number}><td>#{i.number}</td><td>{formatMoney(i.amountMinor, academy.currency)}</td><td>{formatDate(i.dueDate)}</td><td>{i.status}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </main>
    );
  }

  const g = form.guardians;
  const lead = form.lead;
  return (
    <main className="narrow">
      <h1>{academy.name}: student details</h1>
      <Notice error={sp.error} />
      <form action={submitDetailsAction.bind(null, token)} className="stack card">
        <fieldset>
          <legend>Who is filling this in?</legend>
          <label className="check"><input type="radio" name="filledBy" value="guardian" defaultChecked /> A parent or guardian</label>
          <label className="check"><input type="radio" name="filledBy" value="student" /> The student (18 or over)</label>
        </fieldset>
        <label>Course
          <select name="courseId" required defaultValue={form.courseId ?? ""}>
            <option value="" disabled>Choose a course</option>
            {form.courses.map((c) => (
              <option key={c.id} value={c.id}>{c.name}: {formatMoney(c.priceMinor, academy.currency)}, starts {formatDate(c.startDate)}</option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>Student</legend>
          <label>Full name<input name="studentName" required defaultValue={student?.name ?? ""} /></label>
          <label>Date of birth<input name="dateOfBirth" type="date" required defaultValue={student?.dateOfBirth ?? ""} /></label>
          <div className="row">
            <label>Student&apos;s email (optional)<input name="studentEmail" type="email" defaultValue={student?.email ?? ""} /></label>
            <label>Student&apos;s phone (optional)<input name="studentPhone" type="tel" defaultValue={student?.phone ?? ""} /></label>
          </div>
        </fieldset>
        {[1, 2].map((n) => {
          const existing = g[n - 1];
          const fallback = n === 1 && !existing ? { name: lead.name, email: lead.email ?? "", phone: lead.phone ?? "" } : null;
          return (
            <fieldset key={n}>
              <legend>{n === 1 ? "Parent or guardian (required if the student is under 18)" : "Second parent or guardian (optional)"}</legend>
              <div className="row">
                <label>Name<input name={`g${n}Name`} defaultValue={existing?.name ?? fallback?.name ?? ""} /></label>
                <label>Relationship<input name={`g${n}Relationship`} placeholder="mother, father, guardian…" defaultValue={existing?.relationship ?? ""} /></label>
              </div>
              <div className="row">
                <label>Email<input name={`g${n}Email`} type="email" defaultValue={existing?.email ?? fallback?.email ?? ""} /></label>
                <label>Phone<input name={`g${n}Phone`} type="tel" defaultValue={existing?.phone ?? fallback?.phone ?? ""} /></label>
              </div>
            </fieldset>
          );
        })}
        <button>Continue</button>
      </form>
    </main>
  );
}
