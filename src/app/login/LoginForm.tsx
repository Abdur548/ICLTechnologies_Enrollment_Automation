"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signInAction, type LoginState } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(signInAction, {});
  return (
    <form action={action} className="stack card">
      {state.error && <p className="notice error" role="alert">{state.error}</p>}
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" defaultValue={state.email} />
      </label>
      <label>
        Password
        <input name="password" type="password" required autoComplete="current-password" />
      </label>
      <button disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
      <p className="muted">
        <Link href="/forgot-password">Forgot password?</Link>
      </p>
      <p className="muted">New student? Find your academy&apos;s sign-up link.</p>
    </form>
  );
}
