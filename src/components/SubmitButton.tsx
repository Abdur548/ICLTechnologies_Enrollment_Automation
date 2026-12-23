"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** A form's button. It can't be pressed again while the form is on its way. */
export function SubmitButton({ children }: { children: ReactNode }) {
  const { pending } = useFormStatus();
  return <button disabled={pending}>{pending ? "One moment…" : children}</button>;
}
