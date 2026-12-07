"use client";

import { useActionState } from "react";
import type { SignUpState } from "@/app/login/actions";

export function JoinForm({ action, minPassword }: {
  action: (state: SignUpState, fd: FormData) => Promise<SignUpState>;
  minPassword: number;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="stack card">
      {state.error && <p className="notice error" role="alert">{state.error}</p>}
      <label>
        Full name
        <input name="name" required autoComplete="name" defaultValue={state.values?.name} />
      </label>
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" defaultValue={state.values?.email} />
      </label>
      <label>
        WhatsApp number
        <input name="phone" type="tel" required autoComplete="tel" defaultValue={state.values?.phone} />
      </label>
      <label>
        Password
        <input name="password" type="password" required minLength={minPassword} autoComplete="new-password" />
      </label>
      <p className="muted">At least {minPassword} characters.</p>
      <button disabled={pending}>{pending ? "Creating your account…" : "Create account"}</button>
    </form>
  );
}
