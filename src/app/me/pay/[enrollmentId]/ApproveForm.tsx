import { payAction } from "@/app/me/actions";
import { SubmitButton } from "@/components/SubmitButton";
import type { PaymentStep } from "@/domain/autopay";
import { APPROVAL_PAGE, describeApproval } from "@/domain/format";
import type { PaymentView } from "@/services/safepay/checkout";

/** What the student is about to approve on Safepay's page, and the button that takes them there. */
export function ApproveForm({ view, step }: { view: PaymentView; step: Extract<PaymentStep, { kind: "approve" }> }) {
  return (
    <form action={payAction.bind(null, view.enrollmentId)} className="stack">
      <p className="terms">{describeApproval(step, view.today, view.currency)}</p>
      {view.testMinutes && (
        <p className="notice warn">
          Test payments: Safepay charges the first one straight away, then the others {view.testMinutes} minutes apart.
        </p>
      )}
      <p className="muted">{APPROVAL_PAGE}</p>
      <SubmitButton>Continue to Safepay</SubmitButton>
    </form>
  );
}
