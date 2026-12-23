import Link from "next/link";
import { redirect } from "next/navigation";
import { KeepChecking } from "@/components/KeepChecking";
import { StudentHeader } from "@/components/StudentHeader";
import { getDb } from "@/db/client";
import { afterSafepay } from "@/domain/autopay";
import { firstPaymentMade } from "@/domain/lifecycle";
import { withParam } from "@/lib/actions";
import { orNotFound, requireActor } from "@/lib/actor";
import { getPaymentView } from "@/services/safepay/checkout";
import { SafepayError } from "@/services/safepay/client";
import { checkPayments } from "@/services/safepay/sync";
import { waitAtMost } from "@/services/wait";
import { ApproveForm } from "../ApproveForm";

/** Where Safepay sends a student back to. Coming back proves nothing: only Safepay's own answer counts. */
export default async function AfterPaymentPage({ params }: { params: Promise<{ enrollmentId: string }> }) {
  const actor = await requireActor("student");
  const { enrollmentId } = await params;
  const db = getDb();
  await orNotFound(getPaymentView(db, actor, enrollmentId)); // only their own
  const check = await waitAtMost(10_000, checkPayments(db, enrollmentId)).catch((e: unknown) => {
    if (!(e instanceof SafepayError)) throw e;
    console.error(e);
    return null;
  });
  const view = await getPaymentView(db, actor, enrollmentId);
  const outcome = afterSafepay({
    declined: check?.declined ?? false, pending: check?.pending ?? view.attemptOpen, firstPaymentMade: firstPaymentMade(view.state), step: view.step,
  });
  if (outcome === "unpaid") redirect(`/me/pay/${enrollmentId}`);
  if (outcome === "paid") {
    redirect(withParam("/me", "ok", view.autopayOn
      ? `You're enrolled in ${view.courseName}. Automatic payments are on.`
      : `Payment received for ${view.courseName}.`));
  }
  return (
    <>
      <StudentHeader academyName={view.academyName} />
      <main className="narrow student">
        {outcome === "declined" && (
          <>
            <h1>Safepay couldn&apos;t take that payment</h1>
            <section className="card">
              <p>Try again with the same card, or use another one.</p>
              <Link className="button" href={`/me/pay/${enrollmentId}`}>Try again</Link>
            </section>
          </>
        )}
        {outcome === "confirming" && (
          <>
            <h1>Confirming your payment…</h1>
            <section className="card"><KeepChecking /></section>
          </>
        )}
        {outcome === "approve" && view.step?.kind === "approve" && (
          <>
            <h1>Payment received. You&apos;re enrolled in {view.courseName}.</h1>
            <section className="card">
              <p>One more step: approve automatic payments for the rest.</p>
              <ApproveForm view={view} step={view.step} />
            </section>
          </>
        )}
      </main>
    </>
  );
}
