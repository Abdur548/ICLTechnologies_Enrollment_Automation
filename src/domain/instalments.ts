export type PaymentPlan =
  | { kind: "equal"; count: number }
  | { kind: "deposit_monthly"; depositMinor: number; monthlyCount: number };
