import Link from "next/link";
import type { Actor } from "@/domain/permissions";
import { signOut } from "@/app/login/actions";

export function StaffHeader({ actor, academyName }: { actor: Actor; academyName: string }) {
  return (
    <header className="top">
      <span className="brand">{academyName}</span>
      <nav>
        <Link href="/app">Courses</Link>
        <Link href="/app/students">Students</Link>
        {actor.role === "owner" && <Link href="/app/signups">Sign-ups</Link>}
        {actor.role === "owner" && <Link href="/app/teachers">Teachers</Link>}
        {actor.role === "owner" && <Link href="/app/settings">Settings</Link>}
      </nav>
      <form action={signOut} className="inline">
        <button className="secondary small">Sign out</button>
      </form>
    </header>
  );
}
