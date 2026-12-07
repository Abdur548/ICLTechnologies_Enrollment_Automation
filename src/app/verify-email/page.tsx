import Link from "next/link";
import { confirmEmailAction } from "@/app/login/actions";
import { Notice, one, type SearchParams } from "@/components/Notice";

/** Where the emailed confirm link lands. Confirming takes a button press, so mail scanners can't use the link up. */
export default async function VerifyEmailPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const token = one(sp.token);
  return (
    <main className="narrow">
      <h1>Confirm your email</h1>
      <Notice error={sp.error} />
      {token ? (
        <form action={confirmEmailAction} className="stack card">
          <input type="hidden" name="token" value={token} />
          <p>Press the button to confirm this is your email address.</p>
          <button>Confirm my email</button>
        </form>
      ) : (
        <p>
          {sp.error ? null : "This link is missing its code. Open the link from your email again. "}
          <Link href="/login">Sign in</Link>
        </p>
      )}
    </main>
  );
}
