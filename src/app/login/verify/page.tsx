import { one, type SearchParams } from "@/components/Notice";
import { verifyLogin } from "../actions";

/** A button rather than an automatic sign-in, so email link scanners can't use up the link. */
export default async function VerifyPage({ searchParams }: { searchParams: SearchParams }) {
  const token = one((await searchParams).token);
  return (
    <main className="narrow">
      <h1>Sign in</h1>
      <form action={verifyLogin} className="card stack">
        <input type="hidden" name="token" value={token} />
        <button>Continue to your account</button>
      </form>
    </main>
  );
}
