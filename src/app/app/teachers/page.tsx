import { redirect } from "next/navigation";
import { Notice, type SearchParams } from "@/components/Notice";
import { requireStaff } from "@/lib/staff";
import { listStaff } from "@/services/courses";
import { inviteTeacherAction } from "../actions";

export default async function TeachersPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, db } = await requireStaff();
  if (actor.role !== "owner") redirect("/app");
  const sp = await searchParams;
  const staff = await listStaff(db, actor);
  return (
    <>
      <h1>Teachers</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
        <tbody>{staff.map((s) => <tr key={s.id}><td>{s.name}</td><td>{s.email}</td><td>{s.role}</td></tr>)}</tbody>
      </table>
      <h2>Invite a teacher</h2>
      <form action={inviteTeacherAction} className="stack card">
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>Email<input name="email" type="email" required /></label>
        </div>
        <p className="muted">They get an email with a link to set their password. Teachers see and edit only the courses you assign them, and never see payments.</p>
        <button>Send invitation</button>
      </form>
    </>
  );
}
