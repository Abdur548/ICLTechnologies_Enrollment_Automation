import Link from "next/link";
import { signOut } from "@/app/login/actions";

export function StudentHeader({ academyName }: { academyName: string }) {
  return (
    <header className="top">
      <Link href="/me" className="brand">{academyName}</Link>
      <form action={signOut} className="inline">
        <button className="secondary small">Sign out</button>
      </form>
    </header>
  );
}
