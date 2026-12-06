import { Notice, type SearchParams } from "@/components/Notice";
import { requireStaff } from "@/lib/staff";
import { listStudents } from "@/services/students";
import { appUrl } from "@/services/tokens";
import { addLeadAction } from "../actions";
import { FormLinkButton, ImportForm } from "./LeadTools";

export default async function LeadsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  const sp = await searchParams;
  const leads = (await listStudents(db, actor, {})).filter((r) => r.state === "lead" || r.state === "details_submitted");
  return (
    <>
      <h1>Leads</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <p>Public sign-up link to share: <code className="link">{appUrl(`/join/${academy.slug}`)}</code></p>
      <table>
        <thead><tr><th>Name</th><th>Contact</th><th>Status</th><th>Details-form link</th></tr></thead>
        <tbody>
          {leads.map((l) => (
            <tr key={l.enrollmentId}>
              <td>{l.studentName}{l.needsAttention && <> <span className="badge warn">No reply in 7 days</span></>}</td>
              <td>{[l.contact.email, l.contact.phone].filter(Boolean).join(" · ")}</td>
              <td>{l.state === "lead" ? "Waiting for details" : `Details in${l.courseName ? `: ${l.courseName}` : ""}, not confirmed`}</td>
              <td><FormLinkButton enrollmentId={l.enrollmentId} /></td>
            </tr>
          ))}
          {leads.length === 0 && <tr><td colSpan={4} className="muted">No open leads.</td></tr>}
        </tbody>
      </table>
      <p className="muted">Getting a new link retires the one sent earlier.</p>
      <div className="row" style={{ alignItems: "start", marginTop: 16 }}>
        <form action={addLeadAction} className="stack card">
          <strong>Add one lead</strong>
          <label>Name<input name="name" required /></label>
          <label>Email<input name="email" type="email" /></label>
          <label>Phone<input name="phone" type="tel" /></label>
          <button>Add lead</button>
        </form>
        <ImportForm />
      </div>
    </>
  );
}
