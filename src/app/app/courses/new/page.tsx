import { redirect } from "next/navigation";
import { CourseFields } from "@/components/CourseFields";
import { Notice, type SearchParams } from "@/components/Notice";
import { requireStaff } from "@/lib/staff";
import { listStaff } from "@/services/courses";
import { createCourseAction } from "../../actions";

export default async function NewCourse({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  if (actor.role !== "owner") redirect("/app");
  const staff = await listStaff(db, actor);
  return (
    <>
      <h1>New course</h1>
      <Notice error={(await searchParams).error} />
      <form action={createCourseAction} className="stack card">
        <CourseFields staff={staff} currency={academy.currency} />
        <button>Create course</button>
      </form>
    </>
  );
}
