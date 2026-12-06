"use client";

import { useActionState } from "react";
import { sendLoginLink, type LoginState } from "./actions";

export function LoginForm({ academy }: { academy: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendLoginLink, { sent: false, devLinks: [] });
  if (state.sent) {
    return (
      <div className="card">
        <p>If that email belongs to an account, a sign-in link is on its way. It works once, for 15 minutes.</p>
        {state.devLinks.length > 0 && (
          <div>
            <p className="muted">Development only: links shown here because email isn&apos;t connected yet.</p>
            <ul>{state.devLinks.map((l) => <li key={l}><a href={l}>Sign-in link</a></li>)}</ul>
          </div>
        )}
      </div>
    );
  }
  return (
    <form action={action} className="stack card">
      {state.error && <p className="notice error">{state.error}</p>}
      <label>
        Academy code
        <input name="academy" defaultValue={academy} placeholder="e.g. bright" />
        <span className="muted">Leave empty if you are ICL staff.</span>
      </label>
      <label>
        Email
        <input name="email" type="email" required autoComplete="email" />
      </label>
      <p className="muted">Students: use your own email, or your parent&apos;s email if you don&apos;t have one.</p>
      <button disabled={pending}>{pending ? "Sending…" : "Email me a sign-in link"}</button>
    </form>
  );
}
