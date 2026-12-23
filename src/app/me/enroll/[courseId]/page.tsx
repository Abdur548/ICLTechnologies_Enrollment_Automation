import Link from "next/link";
import { enrollAction } from "@/app/me/actions";
import { StudentHeader } from "@/components/StudentHeader";
import { getDb } from "@/db/client";
import { describePlan, formatDate, formatMoney } from "@/domain/format";
import { orNotFound, requireActor } from "@/lib/actor";

import { getCourseForEnrollment } from "@/services/student-view";
import { EnrollForm } from "./EnrollForm";

export default async function EnrollPage({ params }: { params: Promise<{ courseId: string }> }) {
  const actor = await requireActor("student");
  const { courseId } = await params;
  const { academy, course, student, emailVerified, payOnline, autopayText } = await orNotFound(getCourseForEnrollment(getDb(), actor, courseId));
  const money = (minor: number) => formatMoney(minor, academy.currency);
  const first = money(course.plan[0].amountMinor);
  const next = autopayText
    ? "Next, Safepay takes your card on its own page. You'll sign in to Safepay or create a free account there, and your bank may ask you to confirm."
    : payOnline
      ? `Next, you'll pay ${first} by card on Safepay's page.`
      : `${academy.name} will tell you how to pay ${first}, then confirm your place once it's paid.`;
  return (
    <>
      <StudentHeader academyName={academy.name} />
      <main className="narrow student">
        <p>
          <Link href="/me">Back to your dashboard</Link>
        </p>
        <h1>Enroll in {course.name}</h1>
        <section className="card course-summary">
          <p>
            {formatDate(course.startDate)} to {formatDate(course.endDate)}
            {course.schedule && `, ${course.schedule}`}
          </p>
          <p className="price">{money(course.priceMinor)}</p>
          <p>{describePlan(course.plan, academy.currency)}</p>
        </section>
        {course.full ? (
          <p className="notice error">This course is full.</p>
        ) : !emailVerified ? (
          <p className="notice warn">
            Confirm your email to enroll. <Link href="/me">Go to your dashboard</Link> to get a new link.
          </p>
        ) : (
          <EnrollForm
            action={enrollAction.bind(null, course.courseId)}
            defaults={{ name: student.name, dateOfBirth: student.dateOfBirth ?? "", phone: student.phone ?? "" }}
            academyName={academy.name}
            termsUrl={academy.termsUrl}
            autopayText={autopayText}
            submitLabel={payOnline ? "Continue to payment" : "Confirm enrollment"}
            note={next}
          />
        )}
      </main>
    </>
  );
}
