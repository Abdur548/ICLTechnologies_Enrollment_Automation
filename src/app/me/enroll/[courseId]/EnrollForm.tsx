"use client";

import { useActionState } from "react";
import type { EnrollState } from "@/app/me/actions";

type Details = { name: string; dateOfBirth: string; phone: string };

export function EnrollForm({ action, defaults, academyName, termsUrl, autopayText, submitLabel, note }: {
  action: (state: EnrollState, fd: FormData) => Promise<EnrollState>;
  defaults: Details;
  academyName: string;
  termsUrl: string | null;
  /** What will be charged automatically, which the student agrees to. Null when nothing will be. */
  autopayText: string | null;
  submitLabel: string;
  note: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const v = state.values ?? defaults;
  return (
    <form action={formAction} className="stack card">
      {state.error && <p className="notice error" role="alert">{state.error}</p>}
      <label>
        Full name
        <input name="name" required autoComplete="name" defaultValue={v.name} />
      </label>
      <label>
        Date of birth
        <input name="dateOfBirth" type="date" required defaultValue={v.dateOfBirth} />
      </label>
      <label>
        WhatsApp number
        <input name="phone" type="tel" required autoComplete="tel" defaultValue={v.phone} />
      </label>
      <label className="check">
        <input type="checkbox" name="terms" required />
        <span>
          I agree to {academyName}&apos;s{" "}
          {termsUrl ? <a href={termsUrl} target="_blank" rel="noreferrer">terms</a> : "terms"}
        </span>
      </label>
      <label className="check">
        <input type="checkbox" name="messages" required />
        <span>I agree to my details being used to send me class and payment messages</span>
      </label>
      {autopayText && (
        <label className="check">
          <input type="checkbox" name="autopay" required />
          <input type="hidden" name="autopayText" value={autopayText} />
          <span>I agree to pay {autopayText}</span>
        </label>
      )}
      <p className="muted">{note}</p>
      <button disabled={pending}>{pending ? "One moment…" : submitLabel}</button>
    </form>
  );
}
