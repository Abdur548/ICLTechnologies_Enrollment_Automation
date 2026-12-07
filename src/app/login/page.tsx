import { Notice, type SearchParams } from "@/components/Notice";
import { LoginForm } from "./LoginForm";

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  return (
    <main className="narrow">
      <h1>Sign in</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <LoginForm />
    </main>
  );
}
