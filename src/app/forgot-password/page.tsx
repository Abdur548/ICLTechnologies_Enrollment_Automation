import Link from "next/link";
import { requestResetAction } from "@/app/login/actions";
import { Notice, type SearchParams } from "@/components/Notice";

export default async function ForgotPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <main className="narrow">
      <h1>Reset your password</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <form action={requestResetAction} className="stack card">
        <label>
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <button>Email me a reset link</button>
      </form>
      <p className="muted">
        <Link href="/login">Back to sign in</Link>
      </p>
    </main>
  );
}
