import { redirect } from "next/navigation";
import { formatDateTime } from "@/domain/format";
import { requireStaff } from "@/lib/staff";
import { listSignups } from "@/services/students";

const STATUS = { not_started: "Not enrolled yet", awaiting_payment: "Awaiting payment" } as const;

export default async function SignupsPage() {
  const { actor, academy, db } = await requireStaff();
  if (actor.role !== "owner") redirect("/app");
  const rows = await listSignups(db, actor);
  return (
    <>
      <h1>Sign-ups</h1>
      <p className="muted">
        Students who have an account but have not paid for a course yet. They are reminded by email 2 and 5 days after signing up.
        Your sign-up link: <code>/join/{academy.slug}</code>
      </p>
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>WhatsApp</th><th>Email confirmed</th><th>Signed up</th><th>Status</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.userId}>
              <td>{r.name}</td>
              <td>{r.email}</td>
              <td>{r.phone ?? <span className="muted">Not given</span>}</td>
              <td>{r.emailVerified ? <span className="badge ok">Yes</span> : <span className="badge warn">Not yet</span>}</td>
              <td>{formatDateTime(r.signedUpAt, academy.timeZone)}</td>
              <td>{STATUS[r.status]}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={6} className="muted">Nobody is waiting. New sign-ups appear here until they pay.</td></tr>}
        </tbody>
      </table>
    </>
  );
}
