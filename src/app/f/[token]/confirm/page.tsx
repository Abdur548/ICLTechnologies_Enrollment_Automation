import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { Notice, type SearchParams } from "@/components/Notice";
import { formatDate, formatMoney } from "@/domain/format";
import { generateInstalments } from "@/domain/instalments";
import { todayIn } from "@/domain/people";
import { getForm } from "@/services/leads";
import { confirmAction } from "../../actions";

export default async function ConfirmPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: SearchParams }) {
  const { token } = await params;
  const form = await getForm(getDb(), token);
  if (!form) notFound();
  if (form.state !== "details_submitted") redirect(`/f/${token}`);
  const { academy, student } = form;
  const course = form.courses.find((c) => c.id === form.courseId);
  if (!course || !student) redirect(`/f/${token}`);
  const plan = generateInstalments(course.paymentPlan, course.priceMinor, todayIn(academy.timeZone, new Date()));
  return (
    <main className="narrow">
      <h1>Check and confirm</h1>
      <Notice error={(await searchParams).error} />
      <div className="card">
        <p><strong>{student.name}</strong> · born {formatDate(student.dateOfBirth!)}</p>
        <p>{course.name}, {formatDate(course.startDate)} to {formatDate(course.endDate)}</p>
        <p>Parents/guardians: {form.guardians.map((g) => `${g.name} (${g.email})`).join(", ") || "none"}</p>
        <p><a href={`/f/${token}`}>Change these details</a></p>
      </div>
      <div className="card">
        <strong>Payments</strong>
        <table>
          <thead><tr><th>#</th><th>Amount</th><th>Due</th></tr></thead>
          <tbody>{plan.map((i) => <tr key={i.number}><td>{i.number}</td><td>{formatMoney(i.amountMinor, academy.currency)}</td><td>{formatDate(i.dueDate)}</td></tr>)}</tbody>
        </table>
        <p className="muted">You pay {academy.name} directly. Payment details are sent after you confirm.</p>
      </div>
      <form action={confirmAction.bind(null, token)} className="stack card">
        <label className="check">
          <input type="checkbox" name="agree" required />
          <span>
            I agree to {academy.name}&apos;s {academy.termsUrl ? <a href={academy.termsUrl} target="_blank" rel="noreferrer">terms and privacy notice</a> : "terms"}, and
            to these details being stored and used to send enrollment, payment and class messages.
          </span>
        </label>
        <div className="row">
          <label>Your full name<input name="agreedByName" required /></label>
          <label>You are
            <select name="agreedByRole" defaultValue="guardian">
              <option value="guardian">The parent or guardian</option>
              <option value="student">The student (18 or over)</option>
            </select>
          </label>
        </div>
        <button>Confirm enrollment</button>
      </form>
    </main>
  );
}
