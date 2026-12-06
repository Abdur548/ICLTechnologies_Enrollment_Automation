import Link from "next/link";
import { Notice, type SearchParams } from "@/components/Notice";
import { formatDate, formatMoney } from "@/domain/format";
import { requireStaff } from "@/lib/staff";
import { listCourses } from "@/services/courses";
import { listStudents } from "@/services/students";

export default async function Dashboard({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  const sp = await searchParams;
  const [courses, students] = await Promise.all([listCourses(db, actor), listStudents(db, actor, {})]);
  const attention = students.filter((s) => s.needsAttention).length;
  const isOwner = actor.role === "owner";
  return (
    <>
      <h1>Courses</h1>
      <Notice error={sp.error} ok={sp.ok} />
      {attention > 0 && (
        <p className="notice error"><Link href="/app/students?attention=1">{attention} student{attention === 1 ? "" : "s"} need attention</Link></p>
      )}
      <table>
        <thead><tr><th>Course</th><th>Dates</th>{isOwner && <th>Price</th>}<th>Enrolled</th><th /></tr></thead>
        <tbody>
          {courses.map((c) => (
            <tr key={c.id}>
              <td>{c.name} {!c.active && <span className="badge">Closed</span>} {c.teaches && <span className="badge ok">You teach</span>}</td>
              <td>{formatDate(c.startDate)} – {formatDate(c.endDate)}</td>
              {isOwner && <td>{formatMoney(c.priceMinor, academy.currency)}</td>}
              <td>{students.filter((s) => s.courseId === c.id && s.state === "enrolled").length}{c.seatLimit ? ` / ${c.seatLimit}` : ""}</td>
              <td><Link href={`/app/courses/${c.id}`}>Open</Link></td>
            </tr>
          ))}
          {courses.length === 0 && <tr><td colSpan={5} className="muted">No courses yet.</td></tr>}
        </tbody>
      </table>
      {isOwner && <p><Link href="/app/courses/new">+ New course</Link></p>}
    </>
  );
}
