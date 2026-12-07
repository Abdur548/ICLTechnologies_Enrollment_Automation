import Link from "next/link";
import { resetPasswordAction } from "@/app/login/actions";
import { Notice, one, type SearchParams } from "@/components/Notice";
import { MIN_PASSWORD } from "@/services/passwords";

/** Where reset and invite links land: choose a password, then go home signed in. */
export default async function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = one(sp.token);
  return (
    <main className="narrow">
      <h1>Set your password</h1>
      <Notice error={sp.error} />
      {token ? (
        <form action={resetPasswordAction} className="stack card">
          <input type="hidden" name="token" value={token} />
          <label>
            New password
            <input name="password" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" />
          </label>
          <p className="muted">At least {MIN_PASSWORD} characters.</p>
          <button>Set password</button>
        </form>
      ) : (
        <p>
          This link is missing its code. <Link href="/forgot-password">Ask for a new link</Link>
        </p>
      )}
    </main>
  );
}
