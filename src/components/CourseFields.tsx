import type { CourseRow } from "@/services/courses";

type Staff = { id: string; name: string; role: string };

/** Fields shared by "new course" and the owner's course editor. Amounts are typed in major units. */
export function CourseFields({ course, staff, currency }: { course?: CourseRow; staff: Staff[]; currency: string }) {
  const plan = course?.paymentPlan ?? { kind: "equal" as const, count: 3 };
  const major = (minor?: number) => (minor === undefined ? "" : (minor / 100).toFixed(2));
  return (
    <>
      <label>Course name<input name="name" required defaultValue={course?.name} /></label>
      <div className="row">
        <label>Total price ({currency})<input name="price" required inputMode="decimal" defaultValue={major(course?.priceMinor)} /></label>
        <label>Starts<input name="startDate" type="date" required defaultValue={course?.startDate} /></label>
        <label>Ends<input name="endDate" type="date" required defaultValue={course?.endDate} /></label>
        <label>Seat limit (optional)<input name="seatLimit" type="number" min={1} defaultValue={course?.seatLimit ?? ""} /></label>
      </div>
      <fieldset>
        <legend>Instalments</legend>
        <div className="row">
          <label>Plan
            <select name="planKind" defaultValue={plan.kind}>
              <option value="equal">Equal monthly payments</option>
              <option value="deposit_monthly">Deposit, then monthly payments</option>
            </select>
          </label>
          <label>Number of monthly payments
            <input name="count" type="number" min={1} max={24} required defaultValue={plan.kind === "equal" ? plan.count : plan.monthlyCount} />
          </label>
          <label>Deposit ({currency}, deposit plan only)
            <input name="deposit" inputMode="decimal" defaultValue={plan.kind === "deposit_monthly" ? major(plan.depositMinor) : ""} />
          </label>
        </div>
        <p className="muted">The first payment is due when the student confirms; the rest follow monthly.</p>
      </fieldset>
      <fieldset>
        <legend>Teachers</legend>
        {staff.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" name="teacherIds" value={t.id} defaultChecked={course?.teacherIds.includes(t.id)} />
            {t.name} <span className="muted">({t.role})</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}
