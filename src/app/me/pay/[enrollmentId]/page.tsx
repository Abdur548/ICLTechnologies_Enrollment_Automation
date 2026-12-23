import Link from "next/link";
import { payAction } from "@/app/me/actions";
import { Notice, type SearchParams } from "@/components/Notice";
import { StudentHeader } from "@/components/StudentHeader";
import { SubmitButton } from "@/components/SubmitButton";
import { getDb } from "@/db/client";
import { formatMoney } from "@/domain/format";
import { orNotFound, requireActor } from "@/lib/actor";
import { getPaymentView } from "@/services/safepay/checkout";
import { ApproveForm } from "./ApproveForm";

export default async function PayPage({ params, searchParams }: { params: Promise<{ enrollmentId: string }>; searchParams: SearchParams }) {
  const actor = await requireActor("student");
  const [{ enrollmentId }, sp] = await Promise.all([params, searchParams]);
  const view = await orNotFound(getPaymentView(getDb(), actor, enrollmentId));
  const { step, confirming, courseName, instalmentCount } = view;
  return (
    <>
      <StudentHeader academyName={view.academyName} />
      <main className="narrow student">
        <p><Link href="/me">Back to your dashboard</Link></p>
        {step?.kind === "approve" && <h1>Set up your payments for {courseName}</h1>}
        {step?.kind === "pay" && <h1>{instalmentCount === 1 ? `Pay for ${courseName}` : `Pay instalment ${step.number} of ${instalmentCount} for ${courseName}`}</h1>}
        {!step && <h1>{confirming ? "Confirming your payment…" : `Payments for ${courseName}`}</h1>}
        <Notice error={sp.error} />
        <section className="card">
          {step?.kind === "approve" && <ApproveForm view={view} step={step} />}
          {step?.kind === "pay" && (
            <form action={payAction.bind(null, enrollmentId)} className="stack">
              <p className="muted">You&apos;ll pay by card on Safepay&apos;s page.</p>
              <SubmitButton>Pay {formatMoney(step.amountMinor, view.currency)}</SubmitButton>
            </form>
          )}
          {!step && (
            <p>
              {confirming
                ? `Safepay is still taking your payment for ${courseName}. Your dashboard updates as soon as it's through.`
                : "There's nothing to pay right now."}
            </p>
          )}
        </section>
      </main>
    </>
  );
}
