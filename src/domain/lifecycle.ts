/** confirmed: terms agreed, first payment not made yet; paid: first payment in; enrolled: on the course. */
export type EnrollmentState = "confirmed" | "paid" | "enrolled";

export type LifecycleEvent = "first_payment" | "enroll";

export class InvalidTransitionError extends Error {
  constructor(from: EnrollmentState, event: LifecycleEvent) {
    super(`Cannot ${event} from ${from}`);
    this.name = "InvalidTransitionError";
  }
}

const transitions: Record<string, EnrollmentState> = {
  "confirmed:first_payment": "paid",
  "paid:enroll": "enrolled",
};

/** True once instalment 1 is paid or waived. Until then the later instalments have no real date. */
export function firstPaymentMade(state: EnrollmentState): boolean {
  return state === "paid" || state === "enrolled";
}

export function nextState(state: EnrollmentState, event: LifecycleEvent): EnrollmentState {
  const to = transitions[`${state}:${event}`];
  if (!to) throw new InvalidTransitionError(state, event);
  return to;
}
